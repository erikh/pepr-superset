// Per-plugin settings persistence.
//
// Each plugin gets one JSON file under
// `{pluginsDir}/settings/{sanitized-pkg}.json` with the shape:
//
//   {
//     "values":           { key: primitive, ... },
//     "secrets":          { key: base64 ciphertext, ... },   // safeStorage-encrypted
//     "insecureSecrets":  { key: plaintext, ... }             // fallback, only when safeStorage is unavailable
//   }
//
// The store is consulted at plugin load time (loader.ts) and written
// to by the plugin-config tRPC router (routers/plugin-config/). It
// is NOT passed into the plugin's own `register()` — plugins only see
// the merged effective values via `api.pluginConfig.get()`, so they
// don't need to understand the on-disk layout or the encryption
// strategy.
//
// Secret handling:
//   - Prefer Electron's safeStorage (keychain / libsecret / DPAPI).
//   - Fall back to plaintext in `insecureSecrets` when safeStorage
//     reports `isEncryptionAvailable() === false` (headless Linux,
//     some CI runners). A one-time warning is logged so the situation
//     is visible to operators.
//   - Never round-trip plaintext back to the renderer; the
//     plugin-config router returns a boolean "isSet" flag instead.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	PluginConfigField,
	PluginConfigSchema,
	PluginConfigValue,
	PluginConfigValues,
} from "@pepr-ai/superset-plugin-api";

// Electron's `safeStorage` is only resolvable at runtime when the
// process is launched under electron-helper. In bun unit tests the
// import crashes the loader, so we resolve it lazily via require().
interface SafeStorageLike {
	isEncryptionAvailable(): boolean;
	encryptString(plaintext: string): Buffer;
	decryptString(ciphertext: Buffer): string;
}
function getSafeStorage(): SafeStorageLike | null {
	try {
		// Using require so the import only happens on first access —
		// avoids the bun-test crash and keeps this module portable.
		const electron = require("electron") as {
			safeStorage?: SafeStorageLike;
		};
		return electron.safeStorage ?? null;
	} catch {
		return null;
	}
}

interface PersistedShape {
	values?: Record<string, PluginConfigValue>;
	secrets?: Record<string, string>;
	insecureSecrets?: Record<string, string>;
}

export interface EffectiveConfig {
	/** Effective values with defaults merged in. Secret fields include
	 *  the plaintext so main-process plugin code can use them. */
	values: Record<string, PluginConfigValue>;
	/** Which secret keys currently have a value set. Safe to expose
	 *  to the renderer. */
	secretsSet: Record<string, boolean>;
}

/**
 * Picks a filesystem-safe segment for a package name. Scoped packages
 * like `@pepr-ai/foo` would produce `@pepr-ai/foo.json`, which works
 * on macOS/Linux but creates an unwanted `@pepr-ai` directory. Flatten
 * slashes so everything lives directly under `settings/`.
 */
function sanitizePkg(pkg: string): string {
	return pkg.replace(/[\/]/g, "__");
}

function hasEncryption(): boolean {
	const s = getSafeStorage();
	if (s === null) return false;
	try {
		return s.isEncryptionAvailable();
	} catch {
		return false;
	}
}

function coerceValue(
	field: PluginConfigField,
	raw: unknown,
): PluginConfigValue | undefined {
	if (raw === null || raw === undefined) return null;
	switch (field.type) {
		case "string":
		case "secret":
			if (typeof raw === "string") return raw;
			return undefined;
		case "number":
			if (typeof raw === "number" && Number.isFinite(raw)) return raw;
			if (typeof raw === "string" && raw.trim().length > 0) {
				const n = Number(raw);
				return Number.isFinite(n) ? n : undefined;
			}
			return undefined;
		case "boolean":
			if (typeof raw === "boolean") return raw;
			if (raw === "true") return true;
			if (raw === "false") return false;
			return undefined;
	}
}

export class PluginConfigStore {
	private readonly root: string;
	private warnedInsecure = false;

	constructor(pluginsDir: string) {
		this.root = join(pluginsDir, "settings");
	}

	private pathFor(pkg: string): string {
		return join(this.root, `${sanitizePkg(pkg)}.json`);
	}

	private read(pkg: string): PersistedShape {
		const path = this.pathFor(pkg);
		if (!existsSync(path)) return {};
		try {
			const raw = readFileSync(path, "utf8");
			const parsed = JSON.parse(raw) as unknown;
			if (typeof parsed !== "object" || parsed === null) return {};
			return parsed as PersistedShape;
		} catch (error) {
			console.warn(
				`[plugin-config] failed to read ${path}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
			return {};
		}
	}

	private write(pkg: string, shape: PersistedShape): void {
		const path = this.pathFor(pkg);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `${JSON.stringify(shape, null, 2)}\n`);
	}

	private decryptSecret(b64: string): string | null {
		const s = getSafeStorage();
		if (s === null) return null;
		try {
			return s.decryptString(Buffer.from(b64, "base64"));
		} catch (error) {
			console.warn(
				`[plugin-config] failed to decrypt secret: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
			return null;
		}
	}

	/**
	 * Compute the effective config for a plugin at load time. Merges:
	 *   defaults → persisted plaintext values → decrypted secrets
	 * Unknown persisted keys are retained on disk but not surfaced.
	 */
	readEffective(pkg: string, schema: PluginConfigSchema): EffectiveConfig {
		const persisted = this.read(pkg);
		const values: Record<string, PluginConfigValue> = {};
		const secretsSet: Record<string, boolean> = {};

		for (const field of schema) {
			// Step 1: default
			values[field.key] = field.default ?? null;

			// Step 2: persisted plaintext
			if (persisted.values && field.key in persisted.values) {
				const coerced = coerceValue(field, persisted.values[field.key]);
				if (coerced !== undefined) values[field.key] = coerced;
			}

			// Step 3: secret (only for type: "secret")
			if (field.type === "secret") {
				const encrypted = persisted.secrets?.[field.key];
				const insecure = persisted.insecureSecrets?.[field.key];
				if (typeof encrypted === "string" && encrypted.length > 0) {
					const decrypted = this.decryptSecret(encrypted);
					if (decrypted !== null) {
						values[field.key] = decrypted;
						secretsSet[field.key] = true;
					}
				} else if (typeof insecure === "string" && insecure.length > 0) {
					values[field.key] = insecure;
					secretsSet[field.key] = true;
				}
				if (secretsSet[field.key] === undefined) {
					secretsSet[field.key] = false;
				}
			}
		}

		return { values, secretsSet };
	}

	/**
	 * Persist a single field. Secret fields are routed through
	 * safeStorage when available; otherwise they land in the
	 * insecureSecrets bucket with a one-time warning.
	 *
	 * Passing `value === null` clears the field (and erases both
	 * secret buckets for that key).
	 */
	saveField(
		pkg: string,
		field: PluginConfigField,
		value: PluginConfigValue,
	): void {
		const persisted = this.read(pkg);
		const next: PersistedShape = {
			values: { ...(persisted.values ?? {}) },
			secrets: { ...(persisted.secrets ?? {}) },
			insecureSecrets: { ...(persisted.insecureSecrets ?? {}) },
		};

		if (field.type === "secret") {
			// Clear both buckets first so state never drifts.
			delete next.secrets?.[field.key];
			delete next.insecureSecrets?.[field.key];
			delete next.values?.[field.key];

			if (value === null) {
				// cleared — leave deleted state
			} else if (typeof value !== "string") {
				throw new Error(
					`plugin-config: secret field ${field.key} must be a string`,
				);
			} else if (hasEncryption()) {
				const s = getSafeStorage();
				if (s === null) {
					throw new Error("safeStorage unavailable during encryptString");
				}
				const ciphertext = s.encryptString(value).toString("base64");
				next.secrets ??= {};
				next.secrets[field.key] = ciphertext;
			} else {
				if (!this.warnedInsecure) {
					console.warn(
						"[plugin-config] safeStorage unavailable; secrets will be stored in plaintext. Install a secret service (libsecret/kwallet) or run with a desktop session to enable encryption.",
					);
					this.warnedInsecure = true;
				}
				next.insecureSecrets ??= {};
				next.insecureSecrets[field.key] = value;
			}
		} else {
			next.values ??= {};
			if (value === null) {
				delete next.values[field.key];
			} else {
				const coerced = coerceValue(field, value);
				if (coerced === undefined || coerced === null) {
					delete next.values[field.key];
				} else {
					next.values[field.key] = coerced;
				}
			}
		}

		this.write(pkg, next);
	}

	/** Host-side introspection. Not exposed to plugins. */
	encryptionAvailable(): boolean {
		return hasEncryption();
	}
}

/**
 * Build the plugin-facing config API from an already-computed effective
 * snapshot. The snapshot is captured once at load time and is read-only
 * for the lifetime of the process — live reloads are deferred to V2.
 */
export function buildPluginConfigAPI(
	values: PluginConfigValues,
): {
	get: (key: string) => PluginConfigValue;
	getAll: () => PluginConfigValues;
} {
	return {
		get(key: string): PluginConfigValue {
			return key in values ? values[key] : null;
		},
		getAll(): PluginConfigValues {
			return values;
		},
	};
}

export function sanitizePkgForTest(pkg: string): string {
	return sanitizePkg(pkg);
}

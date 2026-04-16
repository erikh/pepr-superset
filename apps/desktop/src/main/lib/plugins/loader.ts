// Plugin loader: discovers npm packages installed into ~/.superset/plugins/
// and invokes their default export's register() method with a PluginAPI.
//
// Plugins live as regular npm packages inside the plugins directory, which
// is itself a package with its own package.json listing dependencies. The
// loader reads that package.json, resolves each dependency via
// require.resolve() against the plugins dir, and imports it dynamically.
//
// A plugin's default export must satisfy `SupersetPlugin`:
//   {
//     name: string,
//     version: string,
//     register(api: PluginAPI): void | Promise<void>
//   }

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
	PluginConfigSchema,
	PluginContext,
	PluginTransport,
	ProjectScheme,
	SupersetPlugin,
} from "@pepr-ai/superset-plugin-api";
import { buildPluginConfigAPI, type PluginConfigStore } from "./config-store";
import { registerProjectScheme } from "./project-scheme-registry";
import type { HookRegistry } from "./registry";

export interface LoadedPlugin {
	name: string;
	version: string;
	pluginDir: string;
	/** The plugin's declared schema, if any. Null means the plugin did
	 *  not declare a `configSchema` and thus should not appear in the
	 *  Settings UI's plugin-config section. */
	configSchema: PluginConfigSchema | null;
	/** Secret keys currently set. Safe to expose over tRPC — plaintext
	 *  is deliberately omitted. */
	secretsSet: Record<string, boolean>;
	/** Non-secret effective values, for the Settings form to render. */
	nonSecretValues: Record<string, string | number | boolean | null>;
	/** Transport declaration, if any. Plugins that set this surface as
	 *  a selectable option in the New Workspace modal. */
	transport: PluginTransport | null;
	/** Project scheme declaration, if any. Plugins that set this own
	 *  a URL scheme that appears in the renderer's "Remote URL"
	 *  new-project tab and makes the host treat matching
	 *  `mainRepoPath` values as remote URLs. */
	projectScheme: ProjectScheme | null;
}

export interface FailedPlugin {
	name: string;
	error: string;
}

export interface LoadPluginsResult {
	loaded: LoadedPlugin[];
	failed: FailedPlugin[];
}

export function getPluginsDir(): string {
	const override = process.env.SUPERSET_PLUGINS_DIR;
	if (override && override.length > 0) {
		return resolve(override);
	}
	return join(homedir(), ".superset", "plugins");
}

interface PackageJsonShape {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
}

function readPackageJson(path: string): PackageJsonShape | null {
	try {
		const raw = readFileSync(path, "utf8");
		return JSON.parse(raw) as PackageJsonShape;
	} catch {
		return null;
	}
}

function isSupersetPlugin(value: unknown): value is SupersetPlugin {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.name === "string" &&
		typeof v.version === "string" &&
		typeof v.register === "function"
	);
}

function extractPlugin(moduleExports: unknown): SupersetPlugin | null {
	// Accept either:
	//   export default { name, version, register }   → mod.default
	//   export = { ... }                               → mod itself
	//   module.exports = { ... }                       → mod itself
	if (isSupersetPlugin(moduleExports)) return moduleExports;
	if (typeof moduleExports === "object" && moduleExports !== null) {
		const asObj = moduleExports as Record<string, unknown>;
		if (isSupersetPlugin(asObj.default)) return asObj.default;
	}
	return null;
}

/**
 * Loads every plugin listed as a dependency in `{pluginsDir}/package.json`.
 * Each plugin's default export is imported, validated, and its register()
 * method is called with a PluginAPI scoped to that plugin.
 *
 * Does not throw on individual plugin failures — failed plugins are
 * returned in `result.failed` with their error message.
 */
export async function loadPluginsFromDir(
	pluginsDir: string,
	registry: HookRegistry,
	configStore?: PluginConfigStore,
): Promise<LoadPluginsResult> {
	const result: LoadPluginsResult = { loaded: [], failed: [] };

	if (!existsSync(pluginsDir)) {
		return result;
	}

	const manifestPath = join(pluginsDir, "package.json");
	const manifest = readPackageJson(manifestPath);
	if (manifest === null) {
		return result;
	}

	const deps = manifest.dependencies ?? {};
	const names = Object.keys(deps);
	if (names.length === 0) {
		return result;
	}

	// Use Node's createRequire so require.resolve() searches the plugins dir
	// (specifically, ${pluginsDir}/node_modules/...) for the declared deps.
	const require = createRequire(join(pluginsDir, "package.json"));

	for (const pluginName of names) {
		try {
			const resolvedPath = require.resolve(pluginName);
			// Dynamic import works with both CJS and ESM.
			const moduleExports = await import(resolvedPath);
			const plugin = extractPlugin(moduleExports);
			if (plugin === null) {
				result.failed.push({
					name: pluginName,
					error:
						"package default export is not a valid SupersetPlugin (missing name/version/register)",
				});
				continue;
			}

			const pluginPkgJson = readPackageJson(
				join(pluginsDir, "node_modules", pluginName, "package.json"),
			);
			const context: PluginContext = {
				pluginName: plugin.name,
				pluginVersion: plugin.version,
				pluginDir:
					pluginPkgJson !== null
						? join(pluginsDir, "node_modules", pluginName)
						: pluginsDir,
			};

			// If the plugin declared a schema, hydrate values from the
			// store and hand them to the plugin via api.pluginConfig.
			// The configStore is optional — tests pass undefined, in
			// which case we fall back to the declared defaults.
			const schema = plugin.configSchema ?? null;
			let secretsSet: Record<string, boolean> = {};
			const nonSecretValues: Record<string, string | number | boolean | null> =
				{};
			const apiExtras: Parameters<typeof registry.apiFor>[1] = {};
			if (schema !== null) {
				const effective =
					configStore !== undefined
						? configStore.readEffective(pluginName, schema)
						: {
								values: Object.fromEntries(
									schema.map((f) => [f.key, f.default ?? null]),
								),
								secretsSet: Object.fromEntries(
									schema
										.filter((f) => f.type === "secret")
										.map((f) => [f.key, false]),
								),
							};
				apiExtras.pluginConfig = buildPluginConfigAPI(effective.values);
				secretsSet = effective.secretsSet;
				// For the Settings UI we need a redacted projection: drop
				// plaintext for secrets so the renderer never sees them.
				for (const field of schema) {
					if (field.type === "secret") continue;
					nonSecretValues[field.key] = effective.values[field.key];
				}
			}

			await plugin.register(registry.apiFor(context, apiExtras));

			if (plugin.projectScheme) {
				registerProjectScheme(plugin.projectScheme);
			}

			result.loaded.push({
				name: plugin.name,
				version: plugin.version,
				pluginDir: context.pluginDir,
				configSchema: schema,
				secretsSet,
				nonSecretValues,
				transport: plugin.transport ?? null,
				projectScheme: plugin.projectScheme ?? null,
			});
		} catch (error) {
			result.failed.push({
				name: pluginName,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return result;
}

import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { getPluginsDir } from "main/lib/plugins/loader";
import { getLoadResult } from "main/lib/plugins/init";
import { publicProcedure, router } from "../..";

interface PluginsManifest {
	name: string;
	version: string;
	private: boolean;
	dependencies: Record<string, string>;
}

function ensurePluginsDir(): string {
	const dir = getPluginsDir();
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
	const manifestPath = join(dir, "package.json");
	if (!existsSync(manifestPath)) {
		const manifest: PluginsManifest = {
			name: "superset-plugins",
			version: "0.0.0",
			private: true,
			dependencies: {},
		};
		writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	}
	return dir;
}

function readManifest(dir: string): PluginsManifest {
	const manifestPath = join(dir, "package.json");
	const raw = readFileSync(manifestPath, "utf8");
	const parsed = JSON.parse(raw) as Partial<PluginsManifest>;
	return {
		name: parsed.name ?? "superset-plugins",
		version: parsed.version ?? "0.0.0",
		private: parsed.private ?? true,
		dependencies: parsed.dependencies ?? {},
	};
}

/**
 * Resolve a GitHub token from the local environment so the plugin
 * installer can reach private org repos (e.g. pepr-ai/* over git).
 *
 * Precedence (same as `gh` CLI):
 *   1. $GH_TOKEN
 *   2. $GITHUB_TOKEN
 *   3. `gh auth token` (the user's locally-stored gh CLI auth)
 *
 * Returns null if none of the above yield a token. Callers should
 * treat that as "no auth available" and proceed anyway — public
 * installs still work.
 */
function resolveGithubToken(): string | null {
	const envToken = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
	if (typeof envToken === "string" && envToken.length > 0) {
		return envToken;
	}
	try {
		const result = spawnSync("gh", ["auth", "token"], {
			encoding: "utf8",
			timeout: 3000,
		});
		if (result.status === 0) {
			const stdout = result.stdout.trim();
			if (stdout.length > 0) return stdout;
		}
	} catch {
		// gh not installed, or any other error
	}
	return null;
}

/**
 * Create a one-shot GIT_ASKPASS script that echoes the username
 * `x-access-token` and the resolved token as password. Git calls the
 * script with the prompt text as its only argument; we pattern-match
 * on the prompt to decide which field to return.
 *
 * Returns the directory containing the script (caller deletes on
 * completion) and the absolute path to the script file.
 */
function createGitAskpassScript(token: string): {
	dir: string;
	scriptPath: string;
} {
	const dir = mkdtempSync(join(tmpdir(), "superset-plugin-auth-"));
	const scriptPath = join(dir, "askpass.sh");
	const script =
		"#!/bin/sh\n" +
		'case "$1" in\n' +
		'  Username*) printf "x-access-token\\n" ;;\n' +
		'  Password*) printf "%s\\n" "$SUPERSET_PLUGIN_GIT_TOKEN" ;;\n' +
		"  *) exit 1 ;;\n" +
		"esac\n";
	writeFileSync(scriptPath, script);
	chmodSync(scriptPath, 0o700);
	return { dir, scriptPath };
}

function runPackageManager(
	args: string[],
	cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const token = resolveGithubToken();
		let askpassDir: string | null = null;
		const env: NodeJS.ProcessEnv = { ...process.env };

		if (token !== null) {
			const { dir, scriptPath } = createGitAskpassScript(token);
			askpassDir = dir;
			env.GIT_ASKPASS = scriptPath;
			env.GIT_TERMINAL_PROMPT = "0";
			env.SUPERSET_PLUGIN_GIT_TOKEN = token;
		}

		const cleanup = () => {
			if (askpassDir !== null) {
				try {
					rmSync(askpassDir, { recursive: true, force: true });
				} catch {
					// best-effort cleanup
				}
				askpassDir = null;
			}
		};

		// Prefer `bun` if available; fall back to `npm` (not yet wired).
		const child = spawn("bun", args, {
			cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			cleanup();
			resolve({ code: -1, stdout, stderr: `${stderr}${error.message}` });
		});
		child.on("exit", (code) => {
			cleanup();
			resolve({ code: code ?? -1, stdout, stderr });
		});
	});
}

export const createPluginsRouter = () => {
	return router({
		list: publicProcedure.query(async () => {
			const dir = ensurePluginsDir();
			const manifest = readManifest(dir);
			const loadResult = getLoadResult();

			const declared = Object.entries(manifest.dependencies).map(
				([name, version]) => ({
					name,
					declaredVersion: version,
				}),
			);

			const loadedByName = new Map(
				(loadResult?.loaded ?? []).map((entry) => [entry.name, entry]),
			);
			const failedByName = new Map(
				(loadResult?.failed ?? []).map((entry) => [entry.name, entry]),
			);

			return {
				pluginsDir: dir,
				githubAuthAvailable: resolveGithubToken() !== null,
				plugins: declared.map((entry) => {
					const loaded = loadedByName.get(entry.name);
					const failed = failedByName.get(entry.name);
					return {
						name: entry.name,
						declaredVersion: entry.declaredVersion,
						status: loaded ? "loaded" : failed ? "failed" : "unknown",
						installedVersion: loaded?.version ?? null,
						error: failed?.error ?? null,
					};
				}),
			};
		}),

		install: publicProcedure
			.input(
				z.object({
					name: z.string().min(1),
					version: z.string().optional(),
				}),
			)
			.mutation(async ({ input }) => {
				const dir = ensurePluginsDir();
				const spec =
					input.version && input.version.length > 0
						? `${input.name}@${input.version}`
						: input.name;
				const result = await runPackageManager(["add", spec], dir);
				if (result.code !== 0) {
					return {
						success: false,
						restartRequired: false,
						error: result.stderr || result.stdout || `exit ${result.code}`,
					};
				}
				return {
					success: true,
					restartRequired: true,
					error: null,
				};
			}),

		uninstall: publicProcedure
			.input(z.object({ name: z.string().min(1) }))
			.mutation(async ({ input }) => {
				const dir = ensurePluginsDir();
				const result = await runPackageManager(["remove", input.name], dir);
				if (result.code !== 0) {
					return {
						success: false,
						restartRequired: false,
						error: result.stderr || result.stdout || `exit ${result.code}`,
					};
				}
				return {
					success: true,
					restartRequired: true,
					error: null,
				};
			}),
	});
};

export type PluginsRouter = ReturnType<typeof createPluginsRouter>;

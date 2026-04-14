import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getLoadResult } from "main/lib/plugins/init";
import { getPluginsDir } from "main/lib/plugins/loader";
import { z } from "zod";
import { publicProcedure, router } from "../..";
import { getProcessEnvWithShellPath } from "../workspaces/utils/shell-env";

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

function writeManifest(dir: string, manifest: PluginsManifest): void {
	const manifestPath = join(dir, "package.json");
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

interface ParsedGithubSpec {
	owner: string;
	repo: string;
	ref: string | null;
}

/**
 * Parse a `github:owner/repo[#ref]` (or bare `owner/repo[#ref]`) spec.
 * Returns null for npm names, scoped packages, file: paths, etc., so
 * those fall through to the normal `bun add` path.
 */
function parseGithubSpec(spec: string): ParsedGithubSpec | null {
	const stripped = spec.startsWith("github:")
		? spec.slice("github:".length)
		: spec;
	const match =
		/^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+?)(?:#(.+))?$/.exec(
			stripped,
		);
	if (match === null) return null;
	const [, owner, repo, ref] = match;
	return { owner, repo, ref: ref ?? null };
}

function formatGithubSpec(spec: ParsedGithubSpec): string {
	const base = `github:${spec.owner}/${spec.repo}`;
	return spec.ref !== null ? `${base}#${spec.ref}` : base;
}

/**
 * Resolve a GitHub token from the user's interactive shell environment.
 * GUI launches (Finder/Dock on macOS, .desktop launcher on Linux) get a
 * minimal env that excludes shell exports, so we go through
 * getProcessEnvWithShellPath() which merges the captured shell snapshot
 * with process.env. GITHUB_TOKEN wins over GH_TOKEN.
 */
async function resolveGithubToken(
	env?: Record<string, string>,
): Promise<string | null> {
	const resolved = env ?? (await getProcessEnvWithShellPath());
	const token = resolved.GITHUB_TOKEN ?? resolved.GH_TOKEN;
	return typeof token === "string" && token.length > 0 ? token : null;
}

/**
 * Download the source tarball for a github spec via the GitHub REST
 * API. Authenticated when a token is available so private org repos
 * resolve. Returns the tarball path inside a fresh temp directory; the
 * caller deletes that directory.
 */
async function downloadGithubTarball(
	spec: ParsedGithubSpec,
	token: string | null,
): Promise<{ tempDir: string; tarballPath: string }> {
	// GitHub's tarball endpoint serves the default branch when no ref
	// path segment is provided. It does NOT recognize the literal
	// "HEAD", so omit the segment entirely instead of substituting one.
	const base = `https://api.github.com/repos/${encodeURIComponent(spec.owner)}/${encodeURIComponent(spec.repo)}/tarball`;
	const url =
		spec.ref !== null ? `${base}/${encodeURIComponent(spec.ref)}` : base;
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		"User-Agent": "superset-plugin-installer",
		"X-GitHub-Api-Version": "2022-11-28",
	};
	if (token !== null) {
		headers.Authorization = `Bearer ${token}`;
	}

	const response = await fetch(url, { headers, redirect: "follow" });
	if (!response.ok) {
		throw new Error(
			`GitHub tarball download failed for ${formatGithubSpec(spec)}: ${response.status} ${response.statusText}`,
		);
	}

	const buffer = Buffer.from(await response.arrayBuffer());
	const tempDir = mkdtempSync(join(tmpdir(), "superset-plugin-tarball-"));
	const tarballPath = join(tempDir, `${spec.owner}-${spec.repo}.tar.gz`);
	writeFileSync(tarballPath, buffer);
	return { tempDir, tarballPath };
}

async function runPackageManager(
	args: string[],
	cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	const env = await getProcessEnvWithShellPath();
	return new Promise((resolve) => {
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
			resolve({ code: -1, stdout, stderr: `${stderr}${error.message}` });
		});
		child.on("exit", (code) => {
			resolve({ code: code ?? -1, stdout, stderr });
		});
	});
}

/**
 * After `bun add <tarballPath>` we want package.json to record the
 * github source rather than the temp `file:/tmp/...` path bun writes,
 * so the manifest survives tarball cleanup and the UI shows something
 * meaningful. The loader uses require.resolve() against node_modules
 * and never re-resolves the spec, so this rewrite is safe.
 */
function detectAddedPackage(
	beforeDeps: Record<string, string>,
	afterDeps: Record<string, string>,
): string | null {
	for (const name of Object.keys(afterDeps)) {
		if (!(name in beforeDeps)) return name;
	}
	for (const name of Object.keys(afterDeps)) {
		if (afterDeps[name] !== beforeDeps[name]) return name;
	}
	return null;
}

async function installFromGithub(
	dir: string,
	spec: ParsedGithubSpec,
): Promise<{
	success: boolean;
	restartRequired: boolean;
	error: string | null;
}> {
	const env = await getProcessEnvWithShellPath();
	const token = await resolveGithubToken(env);

	let tempDir: string | null = null;
	try {
		const downloaded = await downloadGithubTarball(spec, token);
		tempDir = downloaded.tempDir;

		const beforeDeps = readManifest(dir).dependencies;
		const result = await runPackageManager(
			["add", downloaded.tarballPath],
			dir,
		);
		if (result.code !== 0) {
			return {
				success: false,
				restartRequired: false,
				error: result.stderr || result.stdout || `exit ${result.code}`,
			};
		}

		const manifest = readManifest(dir);
		const addedName = detectAddedPackage(beforeDeps, manifest.dependencies);
		if (addedName !== null) {
			manifest.dependencies[addedName] = formatGithubSpec(spec);
			writeManifest(dir, manifest);
		}

		return { success: true, restartRequired: true, error: null };
	} catch (error) {
		return {
			success: false,
			restartRequired: false,
			error: error instanceof Error ? error.message : String(error),
		};
	} finally {
		if (tempDir !== null) {
			try {
				rmSync(tempDir, { recursive: true, force: true });
			} catch {
				// best-effort cleanup
			}
		}
	}
}

export const createPluginsRouter = () => {
	return router({
		list: publicProcedure.query(async () => {
			const dir = ensurePluginsDir();
			const manifest = readManifest(dir);
			const loadResult = getLoadResult();
			const githubAuthAvailable = (await resolveGithubToken()) !== null;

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
				githubAuthAvailable,
				plugins: declared.map((entry) => {
					const loaded = loadedByName.get(entry.name);
					const failed = failedByName.get(entry.name);
					return {
						name: entry.name,
						declaredVersion: entry.declaredVersion,
						status: loaded ? "loaded" : failed ? "failed" : "unknown",
						installedVersion: loaded?.version ?? null,
						error: failed?.error ?? null,
						transport: loaded?.transport ?? null,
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

				const githubSpec = parseGithubSpec(input.name);
				if (githubSpec !== null) {
					return installFromGithub(dir, githubSpec);
				}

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

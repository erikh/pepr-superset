import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

function runPackageManager(
	args: string[],
	cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		// Prefer `bun` if available; fall back to `npm`.
		const candidates = [
			{ cmd: "bun", args },
			{ cmd: "npm", args },
		];
		const choice = candidates[0];
		const child = spawn(choice.cmd, choice.args, {
			cwd,
			env: { ...process.env },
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

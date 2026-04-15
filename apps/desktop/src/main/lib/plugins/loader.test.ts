import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceContext } from "@pepr-ai/superset-plugin-api";
import { getPluginsDir, loadPluginsFromDir } from "./loader";
import { HookRegistry } from "./registry";

const TEST_WS: WorkspaceContext = {
	id: "test-workspace",
	worktreeId: null,
	transport: "local",
	transportHost: null,
};

const FIXTURES_DIR = join(__dirname, "__fixtures__");

function makeTmpDir(name: string): string {
	const dir = join(tmpdir(), `superset-plugins-test-${name}-${Date.now()}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function installFixture(
	pluginsDir: string,
	fixtureName: string,
	pkgName: string,
): void {
	const nmDir = join(pluginsDir, "node_modules");
	mkdirSync(nmDir, { recursive: true });
	// For scoped packages we need the scope subdir.
	const [scope, bare] = pkgName.startsWith("@")
		? pkgName.split("/")
		: [null, pkgName];
	const targetDir = scope ? join(nmDir, scope) : nmDir;
	mkdirSync(targetDir, { recursive: true });
	const linkPath = scope ? join(targetDir, bare) : join(nmDir, pkgName);
	symlinkSync(join(FIXTURES_DIR, fixtureName), linkPath, "dir");
}

function writeManifest(pluginsDir: string, deps: Record<string, string>): void {
	writeFileSync(
		join(pluginsDir, "package.json"),
		JSON.stringify({
			name: "superset-plugins",
			version: "0.0.0",
			private: true,
			dependencies: deps,
		}),
	);
}

describe("plugin loader", () => {
	let pluginsDir: string;
	let registry: HookRegistry;

	beforeEach(() => {
		pluginsDir = makeTmpDir("loader");
		registry = new HookRegistry();
	});

	afterEach(() => {
		rmSync(pluginsDir, { recursive: true, force: true });
	});

	test("returns empty when plugins dir does not exist", async () => {
		const missing = join(tmpdir(), `does-not-exist-${Date.now()}`);
		const result = await loadPluginsFromDir(missing, registry);
		expect(result.loaded).toEqual([]);
		expect(result.failed).toEqual([]);
	});

	test("returns empty when plugins package.json is missing", async () => {
		const result = await loadPluginsFromDir(pluginsDir, registry);
		expect(result.loaded).toEqual([]);
		expect(result.failed).toEqual([]);
	});

	test("returns empty when dependencies object is empty", async () => {
		writeManifest(pluginsDir, {});
		const result = await loadPluginsFromDir(pluginsDir, registry);
		expect(result.loaded).toEqual([]);
		expect(result.failed).toEqual([]);
	});

	test("loads a good plugin and calls its register()", async () => {
		installFixture(pluginsDir, "good-plugin", "@pepr-ai/sample-good-plugin");
		writeManifest(pluginsDir, {
			"@pepr-ai/sample-good-plugin": "*",
		});

		const result = await loadPluginsFromDir(pluginsDir, registry);

		expect(result.failed).toEqual([]);
		expect(result.loaded).toHaveLength(1);
		expect(result.loaded[0].name).toBe("sample-good-plugin");
		expect(result.loaded[0].version).toBe("0.0.1");
		expect(registry.chainLength("config:get")).toBe(1);
		expect(registry.chainLength("worktree:list")).toBe(1);
		expect(registry.describeChain("config:get")).toEqual([
			"sample-good-plugin",
		]);
	});

	test("good plugin's registered hook is dispatchable and short-circuits", async () => {
		installFixture(pluginsDir, "good-plugin", "@pepr-ai/sample-good-plugin");
		writeManifest(pluginsDir, {
			"@pepr-ai/sample-good-plugin": "*",
		});

		registry.setDefault("config:get", async () => "default-token");
		await loadPluginsFromDir(pluginsDir, registry);

		const token = await registry.dispatch("config:get", {
			workspace: TEST_WS,
			repoPath: "/r",
			key: "k",
		});
		expect(token).toBe("token-from-plugin");
	});

	test("good plugin's chained hook can mutate result from default", async () => {
		installFixture(pluginsDir, "good-plugin", "@pepr-ai/sample-good-plugin");
		writeManifest(pluginsDir, {
			"@pepr-ai/sample-good-plugin": "*",
		});

		registry.setDefault("worktree:list", async () => [
			{ path: "/repo/wt-a", branch: "main", isDetached: false, isBare: false },
			{ path: "/repo/wt-b", branch: null, isDetached: true, isBare: false },
		]);
		await loadPluginsFromDir(pluginsDir, registry);

		const list = await registry.dispatch("worktree:list", {
			workspace: TEST_WS,
			mainRepoPath: "/repo",
		});
		expect(list).toEqual([
			{
				path: "/repo/wt-a",
				branch: "plugin:main",
				isDetached: false,
				isBare: false,
			},
			{ path: "/repo/wt-b", branch: null, isDetached: true, isBare: false },
		]);
	});

	test("bad plugin is recorded in failed list without throwing", async () => {
		installFixture(pluginsDir, "bad-plugin", "@pepr-ai/sample-bad-plugin");
		writeManifest(pluginsDir, {
			"@pepr-ai/sample-bad-plugin": "*",
		});

		const result = await loadPluginsFromDir(pluginsDir, registry);

		expect(result.loaded).toEqual([]);
		expect(result.failed).toHaveLength(1);
		expect(result.failed[0].name).toBe("@pepr-ai/sample-bad-plugin");
		expect(result.failed[0].error).toContain("not a valid SupersetPlugin");
	});

	test("mixed good + bad: one succeeds, one fails", async () => {
		installFixture(pluginsDir, "good-plugin", "@pepr-ai/sample-good-plugin");
		installFixture(pluginsDir, "bad-plugin", "@pepr-ai/sample-bad-plugin");
		writeManifest(pluginsDir, {
			"@pepr-ai/sample-good-plugin": "*",
			"@pepr-ai/sample-bad-plugin": "*",
		});

		const result = await loadPluginsFromDir(pluginsDir, registry);

		expect(result.loaded).toHaveLength(1);
		expect(result.failed).toHaveLength(1);
	});

	test("getPluginsDir honors SUPERSET_PLUGINS_DIR override", () => {
		const previous = process.env.SUPERSET_PLUGINS_DIR;
		process.env.SUPERSET_PLUGINS_DIR = "/custom/plugins";
		expect(getPluginsDir()).toBe("/custom/plugins");
		if (previous === undefined) {
			delete process.env.SUPERSET_PLUGINS_DIR;
		} else {
			process.env.SUPERSET_PLUGINS_DIR = previous;
		}
	});

	test("getPluginsDir falls back to ~/.superset/plugins", () => {
		const previous = process.env.SUPERSET_PLUGINS_DIR;
		delete process.env.SUPERSET_PLUGINS_DIR;
		const dir = getPluginsDir();
		expect(dir.endsWith("/.superset/plugins")).toBe(true);
		if (previous !== undefined) {
			process.env.SUPERSET_PLUGINS_DIR = previous;
		}
	});
});

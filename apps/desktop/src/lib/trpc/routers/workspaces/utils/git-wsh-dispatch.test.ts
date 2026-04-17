// Regression tests for plugin dispatch on wsh:// workspaces.
//
// The create-workspace flow must not invoke git locally when the
// workspace's `transport` is "wsh" — the wsh plugin (or any other
// remote transport plugin) is responsible for routing those
// operations to its backend. Before the fix that restored the
// plugin handler chain, `createWorktree` with a `wsh://` mainRepoPath
// still fell through to `createWorktreeLocal`, which shells out to
// `git worktree add` and fails on the URL ("Cannot use simple-git
// on a directory that does not exist" / "No such file or directory").
//
// These tests install a stub that mimics the wsh plugin's self-
// selection logic (from @pepr-ai/superset-plugin-wsh src/hooks.ts:
// claim only when `args.workspace.transport === "wsh"`, otherwise
// `next(args)`). They then assert:
//
//   1. For a wsh workspace, the plugin handler runs and the default
//      (the ONLY path that shells out to git) is never called.
//   2. For a local workspace, the plugin declines and the default
//      DOES run — confirming the fork-through behaviour the registry
//      promises.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { WorkspaceContext } from "@pepr-ai/superset-plugin-api";
import { getRegistry, resetRegistryForTest } from "main/lib/plugins/registry";
import {
	createWorktree,
	createWorktreeFromExistingBranch,
	removeWorktree,
} from "./git";

const WSH_URL = "wsh://wsh@127.0.0.1:44287/myrepo";
const WSH_WORKTREE_URL = "wsh://wsh@127.0.0.1:44287/worktrees/myrepo/feat-x";

const WSH_WS: WorkspaceContext = {
	id: "ws-wsh",
	worktreeId: "wt-1",
	transport: "wsh",
	transportHost: "wsh://wsh@127.0.0.1:44287",
};

const LOCAL_WS: WorkspaceContext = {
	id: "ws-local",
	worktreeId: "wt-local",
	transport: "local",
	transportHost: null,
};

describe("createWorktree routes wsh:// workspaces through the plugin registry", () => {
	beforeEach(() => {
		resetRegistryForTest();
	});

	afterEach(() => {
		resetRegistryForTest();
	});

	test("worktree:create with transport='wsh' reaches the plugin handler and skips the local-git default", async () => {
		const reg = getRegistry();

		// The real default (`createWorktreeLocal`) is the only code path
		// from this wrapper to `git worktree add`. Replace it with a
		// tripwire so the test fails loudly if dispatch ever falls
		// through to local git for a wsh workspace.
		let defaultRan = false;
		reg.setDefault("worktree:create", async () => {
			defaultRan = true;
			throw new Error(
				"worktree:create default ran for a wsh workspace — local git would have been invoked against a wsh:// URL",
			);
		});

		const seen: unknown[] = [];
		reg.register("stub-wsh-plugin", "worktree:create", async (args, next) => {
			if (args.workspace.transport !== "wsh") return next(args);
			seen.push(args);
		});

		await createWorktree(
			WSH_URL,
			"feat/x",
			WSH_WORKTREE_URL,
			"origin/main",
			WSH_WS,
		);

		expect(defaultRan).toBe(false);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toEqual({
			workspace: WSH_WS,
			mainRepoPath: WSH_URL,
			branch: "feat/x",
			worktreePath: WSH_WORKTREE_URL,
			startPoint: "origin/main",
		});
	});

	test("worktree:createFromBranch with transport='wsh' reaches the plugin handler and skips local git", async () => {
		const reg = getRegistry();

		let defaultRan = false;
		reg.setDefault("worktree:createFromBranch", async () => {
			defaultRan = true;
			throw new Error(
				"worktree:createFromBranch default ran for a wsh workspace",
			);
		});

		const seen: unknown[] = [];
		reg.register(
			"stub-wsh-plugin",
			"worktree:createFromBranch",
			async (args, next) => {
				if (args.workspace.transport !== "wsh") return next(args);
				seen.push(args);
			},
		);

		await createWorktreeFromExistingBranch({
			mainRepoPath: WSH_URL,
			branch: "feat/x",
			worktreePath: WSH_WORKTREE_URL,
			workspace: WSH_WS,
		});

		expect(defaultRan).toBe(false);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toEqual({
			workspace: WSH_WS,
			mainRepoPath: WSH_URL,
			branch: "feat/x",
			worktreePath: WSH_WORKTREE_URL,
		});
	});

	test("worktree:remove with transport='wsh' reaches the plugin handler and skips local git", async () => {
		const reg = getRegistry();

		let defaultRan = false;
		reg.setDefault("worktree:remove", async () => {
			defaultRan = true;
			throw new Error("worktree:remove default ran for a wsh workspace");
		});

		const seen: unknown[] = [];
		reg.register("stub-wsh-plugin", "worktree:remove", async (args, next) => {
			if (args.workspace.transport !== "wsh") return next(args);
			seen.push(args);
		});

		await removeWorktree(WSH_URL, WSH_WORKTREE_URL, WSH_WS);

		expect(defaultRan).toBe(false);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({
			workspace: WSH_WS,
			mainRepoPath: WSH_URL,
			worktreePath: WSH_WORKTREE_URL,
		});
	});

	test("transport='local' falls through when the wsh plugin declines (sanity — the default still runs for local workspaces)", async () => {
		const reg = getRegistry();

		let defaultRan = false;
		reg.setDefault("worktree:create", async () => {
			defaultRan = true;
		});

		reg.register("stub-wsh-plugin", "worktree:create", async (args, next) => {
			if (args.workspace.transport !== "wsh") return next(args);
			// Would handle wsh here; for local, the line above already
			// delegated to the default via `next`.
		});

		await createWorktree(
			"/tmp/local-repo",
			"feat/y",
			"/tmp/local-repo/wt-feat-y",
			"origin/main",
			LOCAL_WS,
		);

		expect(defaultRan).toBe(true);
	});
});

// Regression tests: git.ts helpers that take a mainRepoPath or a
// worktreePath must NOT shell out to `git -C <url>` when the path
// is a plugin-registered remote URL (e.g. wsh://). The bug the user
// saw was "git -C wsh://... failed" because several helpers
// (`worktreeExists`, `listBranches`, etc.) passed the URL straight
// to simple-git without a guard.
//
// The guard is: consult `matchProjectScheme(path)` before running
// git; if a plugin claims the URL, short-circuit to a safe default.
// The plugin's hooks (`worktree:*`, etc.) own the real remote
// semantics — these local helpers just need to not crash and not
// spawn git on a URL.
//
// Strategy: register a dummy project scheme that claims any
// `wsh://...` string. Then call each helper with a wsh URL and
// assert it returns the safe default without touching child_process.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ProjectScheme } from "@pepr-ai/superset-plugin-api";
import {
	clearProjectSchemeRegistryForTest,
	registerProjectScheme,
} from "main/lib/plugins/project-scheme-registry";
import {
	hasUncommittedChanges,
	hasUnpushedCommits,
	listBranches,
	worktreeExists,
} from "./git";

const WSH_URL = "wsh://wsh@127.0.0.1:44287/myrepo";
const WSH_WORKTREE_URL = "wsh://wsh@127.0.0.1:44287/worktrees/myrepo/feat-x";

// Minimal project scheme that claims any `wsh://` string. Mirrors
// the shape of the real scheme from superset-plugin-wsh but without
// pulling in its deps.
const wshScheme: ProjectScheme = {
	name: "wsh",
	label: "wsh",
	description: "Remote wsh backend",
	urlPlaceholder: "wsh://user@host:port/repo",
	matches: (path: string) => path.startsWith("wsh://"),
	validate: () => ({ ok: true }),
	deriveProjectName: () => "myrepo",
	deriveWorkspaceContext: () => ({
		transport: "wsh",
		transportHost: "wsh://wsh@127.0.0.1:44287",
	}),
	resolveWorktreePath: () => WSH_WORKTREE_URL,
};

describe("git.ts helpers never shell out to git -C <wsh-url>", () => {
	beforeEach(() => {
		clearProjectSchemeRegistryForTest();
		registerProjectScheme(wshScheme);
	});

	afterEach(() => {
		clearProjectSchemeRegistryForTest();
	});

	test("worktreeExists returns true for a wsh:// mainRepoPath (delegates existence to plugin)", async () => {
		// If this runs git locally with the URL, simple-git throws
		// "Cannot use simple-git on a directory that does not exist"
		// synchronously and the test fails. A proper guard returns
		// true so canDelete doesn't block delete flows on remote.
		await expect(
			worktreeExists(WSH_URL, WSH_WORKTREE_URL),
		).resolves.toBe(true);
	});

	test("listBranches returns empty lists for a wsh:// repo path", async () => {
		const result = await listBranches(WSH_URL);
		expect(result).toEqual({ local: [], remote: [] });
	});

	test("hasUncommittedChanges returns false for a wsh:// worktree path", async () => {
		await expect(hasUncommittedChanges(WSH_WORKTREE_URL)).resolves.toBe(false);
	});

	test("hasUnpushedCommits returns false for a wsh:// worktree path", async () => {
		await expect(hasUnpushedCommits(WSH_WORKTREE_URL)).resolves.toBe(false);
	});
});

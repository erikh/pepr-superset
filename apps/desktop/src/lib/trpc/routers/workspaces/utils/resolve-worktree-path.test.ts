// Covers the wsh:// branch added for remote-backed projects. The
// local-path branch uses `localDb.select(...)` which pulls in
// drizzle + better-sqlite3; those sites are exercised by the
// broader end-to-end flows. Here we stub the db so the wsh path —
// which never touches localDb — can be tested in isolation.

import { describe, expect, mock, test } from "bun:test";

mock.module("main/lib/local-db", () => ({
	localDb: {
		select: () => ({
			from: () => ({
				get: () => undefined,
			}),
		}),
	},
}));

mock.module("@superset/local-db", () => ({
	settings: {},
}));

const { resolveWorktreePath } = await import("./resolve-worktree-path");

describe("resolveWorktreePath", () => {
	test("returns a wsh:// URL on the same host for wsh:// projects", () => {
		const got = resolveWorktreePath(
			{
				name: "myrepo",
				mainRepoPath: "wsh://wsh@127.0.0.1:40039/myrepo",
				worktreeBaseDir: null,
			},
			"feature/x",
		);
		expect(got).toBe("wsh://wsh@127.0.0.1:40039/worktrees/myrepo/feature/x");
	});

	test("preserves the user segment from the project URL", () => {
		const got = resolveWorktreePath(
			{
				name: "demo",
				mainRepoPath: "wsh://alice@host.example.com:2222/demo",
				worktreeBaseDir: null,
			},
			"main",
		);
		expect(got).toBe("wsh://alice@host.example.com:2222/worktrees/demo/main");
	});

	test("falls back to local paths when the project's mainRepoPath is local", () => {
		const got = resolveWorktreePath(
			{
				name: "proj",
				mainRepoPath: "/home/erikh/src/proj",
				worktreeBaseDir: "/tmp/wt-base",
			},
			"feat-1",
		);
		expect(got).toBe("/tmp/wt-base/proj/feat-1");
	});

	test("malformed wsh URL falls through to local resolver", () => {
		// Missing port — parseWshUrl throws and we fall back to the
		// local branch. With worktreeBaseDir set we get a deterministic
		// local path.
		const got = resolveWorktreePath(
			{
				name: "proj",
				mainRepoPath: "wsh://badhost",
				worktreeBaseDir: "/tmp/wt",
			},
			"main",
		);
		expect(got).toBe("/tmp/wt/proj/main");
	});
});

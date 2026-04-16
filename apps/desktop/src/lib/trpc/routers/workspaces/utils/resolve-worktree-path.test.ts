// Covers the two branches `resolveWorktreePath` picks between:
//   - a plugin-registered project scheme (its `resolveWorktreePath`
//     is delegated to)
//   - the local filesystem fallback
//
// The local-filesystem branch uses `localDb.select(...)` which pulls
// in drizzle + better-sqlite3; those sites are exercised by the
// broader end-to-end flows. Here we stub the db so the plugin-scheme
// branch — which never touches localDb — can be tested in isolation.

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ProjectScheme } from "@pepr-ai/superset-plugin-api";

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

const { clearProjectSchemeRegistryForTest, registerProjectScheme } =
	await import("main/lib/plugins/project-scheme-registry");
const { resolveWorktreePath } = await import("./resolve-worktree-path");

const fakeScheme: ProjectScheme = {
	name: "fake",
	label: "Fake",
	description: "Fake scheme for tests",
	urlPlaceholder: "fake://host/path",
	matches: (path) => path.startsWith("fake://"),
	validate: () => ({ ok: true }),
	deriveProjectName: (path) => path,
	deriveWorkspaceContext: () => ({
		transport: "fake",
		transportHost: "ssh://fake",
	}),
	resolveWorktreePath: ({ projectName, branch }) =>
		`fake://host/worktrees/${projectName}/${branch}`,
};

describe("resolveWorktreePath", () => {
	beforeEach(() => {
		clearProjectSchemeRegistryForTest();
	});
	afterEach(() => {
		clearProjectSchemeRegistryForTest();
	});

	test("delegates to the scheme handler for URLs it claims", () => {
		registerProjectScheme(fakeScheme);
		const got = resolveWorktreePath(
			{
				name: "myrepo",
				mainRepoPath: "fake://host/myrepo",
				worktreeBaseDir: null,
			},
			"feature/x",
		);
		expect(got).toBe("fake://host/worktrees/myrepo/feature/x");
	});

	test("falls back to local paths when no scheme claims the URL", () => {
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

	test("falls back to local paths when scheme handler throws", () => {
		registerProjectScheme({
			...fakeScheme,
			resolveWorktreePath: () => {
				throw new Error("boom");
			},
		});
		const got = resolveWorktreePath(
			{
				name: "proj",
				mainRepoPath: "fake://host/proj",
				worktreeBaseDir: "/tmp/wt",
			},
			"main",
		);
		expect(got).toBe("/tmp/wt/proj/main");
	});

	test("URLs are treated as local when their scheme is not registered", () => {
		// No plugin loaded → registry empty → the URL looks like a
		// local path to the host. This is what prevents a host that
		// has a plugin uninstalled from still trying to dispatch
		// through the plugin (it would fail, since simple-git throws).
		const got = resolveWorktreePath(
			{
				name: "proj",
				mainRepoPath: "fake://host/proj",
				worktreeBaseDir: "/tmp/wt",
			},
			"main",
		);
		expect(got).toBe("/tmp/wt/proj/main");
	});
});

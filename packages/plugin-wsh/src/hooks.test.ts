// Hook tests use a fake WshTransport that records outgoing commands and
// lets the test control the reply for each. This lets us verify the
// command mapping without standing up a real wsh backend.

import { beforeEach, describe, expect, test } from "bun:test";
import type { WshTransport } from "./client";
import { buildHooks } from "./hooks";
import type { RespReply } from "./resp2";

type ReplyHandler = (args: (string | Buffer)[]) => RespReply | Promise<RespReply>;

class FakeTransport implements WshTransport {
	public commands: (string | Buffer)[][] = [];
	private handler: ReplyHandler;

	constructor(handler: ReplyHandler) {
		this.handler = handler;
	}

	async command(args: (string | Buffer)[]): Promise<RespReply> {
		this.commands.push(args);
		return await this.handler(args);
	}

	async close(): Promise<void> {
		// no-op
	}

	setHandler(handler: ReplyHandler): void {
		this.handler = handler;
	}
}

function argStrings(argsList: (string | Buffer)[][]): string[][] {
	return argsList.map((args) =>
		args.map((a) => (Buffer.isBuffer(a) ? a.toString("utf8") : a)),
	);
}

const unreachableNext = async (): Promise<never> => {
	throw new Error("next() should not be called");
};

describe("wsh plugin hooks", () => {
	let transport: FakeTransport;

	beforeEach(() => {
		transport = new FakeTransport(() => ({ kind: "simple", value: "OK" }));
	});

	test("worktree:create maps to WORKTREE CREATE <repo> <branch> <name>", async () => {
		const hooks = buildHooks(transport);
		await hooks["worktree:create"](
			{
				mainRepoPath: "/home/e/src/myrepo",
				branch: "feature/x",
				worktreePath: "/home/e/src/myrepo-worktrees/wt1",
			},
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["WORKTREE", "CREATE", "myrepo", "feature/x", "wt1"],
		]);
	});

	test("worktree:createFromBranch maps to WORKTREE CREATE", async () => {
		const hooks = buildHooks(transport);
		await hooks["worktree:createFromBranch"](
			{
				mainRepoPath: "/home/e/src/myrepo",
				branch: "main",
				worktreePath: "/home/e/src/myrepo-worktrees/m2",
			},
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["WORKTREE", "CREATE", "myrepo", "main", "m2"],
		]);
	});

	test("worktree:remove maps to WORKTREE RM <repo> <name>", async () => {
		const hooks = buildHooks(transport);
		await hooks["worktree:remove"](
			{
				mainRepoPath: "/home/e/src/myrepo",
				worktreePath: "/home/e/src/myrepo-worktrees/wt1",
			},
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["WORKTREE", "RM", "myrepo", "wt1"],
		]);
	});

	test("worktree:list parses tab-separated entries into WorktreeInfo[]", async () => {
		transport.setHandler(() => ({
			kind: "array",
			value: [
				{ kind: "bulk", value: "wt1\tmain\t/home/e/src/myrepo-worktrees/wt1" },
				{ kind: "bulk", value: "wt2\t\t/home/e/src/myrepo-worktrees/wt2" },
			],
		}));
		const hooks = buildHooks(transport);
		const result = await hooks["worktree:list"](
			{ mainRepoPath: "/home/e/src/myrepo" },
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["WORKTREE", "LIST", "myrepo"],
		]);
		expect(result).toEqual([
			{
				path: "/home/e/src/myrepo-worktrees/wt1",
				branch: "main",
				isDetached: false,
				isBare: false,
			},
			{
				path: "/home/e/src/myrepo-worktrees/wt2",
				branch: null,
				isDetached: false,
				isBare: false,
			},
		]);
	});

	test("repo:clone derives name from URL", async () => {
		const hooks = buildHooks(transport);
		await hooks["repo:clone"](
			{
				url: "https://github.com/pepr-ai/superset.git",
				targetPath: "/tmp/superset",
			},
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["CLONE", "https://github.com/pepr-ai/superset.git", "superset"],
		]);
	});

	test("repo:clone derives name from URL without .git suffix", async () => {
		const hooks = buildHooks(transport);
		await hooks["repo:clone"](
			{
				url: "git@github.com:owner/repo",
				targetPath: "/tmp/repo",
			},
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["CLONE", "git@github.com:owner/repo", "repo"],
		]);
	});

	test("auth:signIn returns the bulk reply as url", async () => {
		transport.setHandler(() => ({
			kind: "bulk",
			value: "https://claude.ai/login/abc123",
		}));
		const hooks = buildHooks(transport);
		const result = await hooks["auth:signIn"]({ provider: "claude" }, unreachableNext);
		expect(result).toEqual({ url: "https://claude.ai/login/abc123" });
		expect(argStrings(transport.commands)).toEqual([["CLAUDE", "LOGIN"]]);
	});

	test("auth:getToken returns sentinel on logged-in, null otherwise", async () => {
		transport.setHandler(() => ({ kind: "bulk", value: "logged-in as user@example.com" }));
		let hooks = buildHooks(transport);
		expect(await hooks["auth:getToken"]({}, unreachableNext)).toBe(
			"wsh:claude:logged-in",
		);

		transport.setHandler(() => ({ kind: "bulk", value: "logged-out" }));
		hooks = buildHooks(transport);
		expect(await hooks["auth:getToken"]({}, unreachableNext)).toBeNull();

		transport.setHandler(() => ({ kind: "error", value: "ERR not ready" }));
		hooks = buildHooks(transport);
		expect(await hooks["auth:getToken"]({}, unreachableNext)).toBeNull();
	});

	test("config:get maps to ENV GET and returns bulk value", async () => {
		transport.setHandler(() => ({ kind: "bulk", value: "value-from-env" }));
		const hooks = buildHooks(transport);
		const result = await hooks["config:get"](
			{ repoPath: "/repo", key: "MY_KEY" },
			unreachableNext,
		);
		expect(result).toBe("value-from-env");
		expect(argStrings(transport.commands)).toEqual([["ENV", "GET", "MY_KEY"]]);
	});

	test("config:get returns null for nil bulk", async () => {
		transport.setHandler(() => ({ kind: "bulk", value: null }));
		const hooks = buildHooks(transport);
		const result = await hooks["config:get"](
			{ repoPath: "/repo", key: "UNSET" },
			unreachableNext,
		);
		expect(result).toBeNull();
	});

	test("config:set maps to ENV SET with string value", async () => {
		const hooks = buildHooks(transport);
		await hooks["config:set"](
			{ repoPath: "/repo", key: "FOO", value: "bar" },
			unreachableNext,
		);
		expect(argStrings(transport.commands)).toEqual([
			["ENV", "SET", "FOO", "bar"],
		]);
	});

	test("config:set rejects non-string values", async () => {
		const hooks = buildHooks(transport);
		await expect(
			hooks["config:set"](
				{ repoPath: "/repo", key: "N", value: 42 },
				unreachableNext,
			),
		).rejects.toThrow(/only supports string values/);
	});

	test("hook propagates error reply as thrown Error", async () => {
		transport.setHandler(() => ({ kind: "error", value: "ERR repo not found" }));
		const hooks = buildHooks(transport);
		await expect(
			hooks["worktree:create"](
				{
					mainRepoPath: "/x/y",
					branch: "b",
					worktreePath: "/x/y-wt/a",
				},
				unreachableNext,
			),
		).rejects.toThrow(/ERR repo not found/);
	});

	test("pty:spawn is not yet implemented and throws", async () => {
		const hooks = buildHooks(transport);
		await expect(
			hooks["pty:spawn"](
				{
					command: "bash",
					commandArgs: [],
					options: { cols: 80, rows: 24 },
				},
				unreachableNext,
			),
		).rejects.toThrow(/not yet implemented/);
	});
});

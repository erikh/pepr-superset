// Hook implementations that translate Superset plugin hook args into
// RESP2 commands on a wsh connection.
//
// Mapping summary:
//
//   worktree:create          → WORKTREE CREATE <repo> <branch> <name>
//   worktree:createFromBranch → WORKTREE CREATE <repo> <branch> <name>
//   worktree:remove          → WORKTREE RM <repo> <name>
//   worktree:list            → WORKTREE LIST <repo>
//   repo:clone               → CLONE <url> <name>
//   config:get               → ENV GET <key>
//   config:set               → ENV SET <key> <value>
//   pty:spawn                → not yet supported (throws)
//
// NOTE: wsh exposes CLAUDE LOGIN / CLAUDE STATUS for driving the remote
// `claude` CLI device-code flow, but Superset's platform auth layer
// (auth:signIn / auth:getToken) is deliberately NOT plugin-replaceable
// per PEPR.md. Those hooks don't exist in the plugin API, so this plugin
// does not (and cannot) claim them.

import { basename } from "node:path";
import type {
	HookHandler,
	WorktreeInfo,
} from "@pepr-ai/superset-plugin-api";
import type { WshTransport } from "./client";
import { type RespReply, replyToString, replyToStringArray } from "./resp2";

function repoNameFromPath(mainRepoPath: string): string {
	const base = basename(mainRepoPath);
	return base.length > 0 ? base : "superset";
}

function worktreeNameFromPath(worktreePath: string): string {
	const base = basename(worktreePath);
	return base.length > 0 ? base : "worktree";
}

function ensureSimpleOk(reply: RespReply, command: string): void {
	if (reply.kind === "error") {
		throw new Error(`${command} failed: ${reply.value}`);
	}
	if (reply.kind !== "simple" && reply.kind !== "integer") {
		throw new Error(
			`${command} returned unexpected reply kind: ${reply.kind}`,
		);
	}
}

export function buildHooks(transport: WshTransport) {
	return {
		"worktree:create": (async (args, _next) => {
			const repo = repoNameFromPath(args.mainRepoPath);
			const name = worktreeNameFromPath(args.worktreePath);
			const reply = await transport.command([
				"WORKTREE",
				"CREATE",
				repo,
				args.branch,
				name,
			]);
			ensureSimpleOk(reply, "WORKTREE CREATE");
		}) satisfies HookHandler<"worktree:create">,

		"worktree:createFromBranch": (async (args, _next) => {
			const repo = repoNameFromPath(args.mainRepoPath);
			const name = worktreeNameFromPath(args.worktreePath);
			const reply = await transport.command([
				"WORKTREE",
				"CREATE",
				repo,
				args.branch,
				name,
			]);
			ensureSimpleOk(reply, "WORKTREE CREATE");
		}) satisfies HookHandler<"worktree:createFromBranch">,

		"worktree:remove": (async (args, _next) => {
			const repo = repoNameFromPath(args.mainRepoPath);
			const name = worktreeNameFromPath(args.worktreePath);
			const reply = await transport.command([
				"WORKTREE",
				"RM",
				repo,
				name,
			]);
			ensureSimpleOk(reply, "WORKTREE RM");
		}) satisfies HookHandler<"worktree:remove">,

		"worktree:list": (async (args, _next): Promise<WorktreeInfo[]> => {
			const repo = repoNameFromPath(args.mainRepoPath);
			const reply = await transport.command(["WORKTREE", "LIST", repo]);
			if (reply.kind === "error") {
				throw new Error(`WORKTREE LIST failed: ${reply.value}`);
			}
			if (reply.kind !== "array") {
				throw new Error(
					`WORKTREE LIST expected array reply, got ${reply.kind}`,
				);
			}
			// wsh returns an array of "name\tbranch\tpath" bulk strings (see
			// wsh's cmds.go:listWorktrees). Parse each into WorktreeInfo.
			return replyToStringArray(reply).map((line) => {
				const [, branch, path] = line.split("\t");
				return {
					path: path ?? "",
					branch: branch && branch.length > 0 ? branch : null,
					isDetached: false,
					isBare: false,
				};
			});
		}) satisfies HookHandler<"worktree:list">,

		"repo:clone": (async (args, _next) => {
			// wsh CLONE takes <url> [name]. Derive name from the URL's final
			// segment (drop .git suffix) if we can; otherwise let wsh pick.
			const url = args.url;
			const match = url.match(/\/([^/]+?)(?:\.git)?$/);
			const name = match !== null ? match[1] : basename(args.targetPath);
			const reply = await transport.command(["CLONE", url, name]);
			ensureSimpleOk(reply, "CLONE");
		}) satisfies HookHandler<"repo:clone">,

		"config:get": (async (args, _next) => {
			const reply = await transport.command(["ENV", "GET", args.key]);
			if (reply.kind === "error") {
				throw new Error(`ENV GET failed: ${reply.value}`);
			}
			const value = replyToString(reply);
			return value;
		}) satisfies HookHandler<"config:get">,

		"config:set": (async (args, _next) => {
			if (typeof args.value !== "string") {
				throw new Error(
					"wsh ENV SET only supports string values; config:set was called with a non-string value",
				);
			}
			const reply = await transport.command([
				"ENV",
				"SET",
				args.key,
				args.value,
			]);
			ensureSimpleOk(reply, "ENV SET");
		}) satisfies HookHandler<"config:set">,

		"pty:spawn": (async (_args, _next) => {
			throw new Error(
				"pty:spawn via wsh is not yet implemented in @pepr-ai/superset-plugin-wsh",
			);
		}) satisfies HookHandler<"pty:spawn">,
	};
}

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
//   auth:signIn              → CLAUDE LOGIN
//   auth:getToken            → CLAUDE STATUS
//   config:get               → ENV GET <key>
//   config:set               → ENV SET <key> <value>
//   pty:spawn                → not yet supported (throws)

import { basename } from "node:path";
import type {
	HookHandler,
	WorktreeInfo,
} from "@pepr-ai/superset-plugin-api";
import type { WshTransport } from "./client";
import {
	type RespReply,
	replyToString,
	replyToStringArray,
} from "./resp2";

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

		"auth:signIn": (async (_args, _next) => {
			const reply = await transport.command(["CLAUDE", "LOGIN"]);
			if (reply.kind === "error") {
				throw new Error(`CLAUDE LOGIN failed: ${reply.value}`);
			}
			// CLAUDE LOGIN streams a device-code URL as a bulk string reply.
			const url = replyToString(reply);
			return { url: url ?? "" };
		}) satisfies HookHandler<"auth:signIn">,

		"auth:getToken": (async (_args, _next) => {
			const reply = await transport.command(["CLAUDE", "STATUS"]);
			if (reply.kind === "error") {
				return null;
			}
			// STATUS returns a bulk string ("logged-in" / "logged-out") or similar.
			// We treat anything that starts with "logged-in" as a valid session.
			const s = replyToString(reply);
			if (s === null) return null;
			if (s.toLowerCase().startsWith("logged-in")) {
				// Return a sentinel; Superset currently uses the presence of the
				// token, not its value, as the auth signal.
				return "wsh:claude:logged-in";
			}
			return null;
		}) satisfies HookHandler<"auth:getToken">,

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

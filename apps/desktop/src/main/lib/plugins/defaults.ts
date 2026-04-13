// Registers Superset's built-in implementations as the default for each
// hook. Called once at startup from init.ts. Plugins registered later are
// pushed onto the chain and may intercept these defaults.

import {
	createWorktreeFromExistingBranchLocal,
	createWorktreeLocal,
	listExternalWorktreesLocal,
	removeWorktreeLocal,
} from "../../../lib/trpc/routers/workspaces/utils/git";
import { getSimpleGitWithShellPath } from "../../../lib/trpc/routers/workspaces/utils/git-client";
import type { HookRegistry } from "./registry";

export function registerBuiltInDefaults(registry: HookRegistry): void {
	// Worktrees (4 hooks) — backed by simple-git / git CLI
	registry.setDefault("worktree:create", async (args) =>
		createWorktreeLocal(args),
	);
	registry.setDefault("worktree:createFromBranch", async (args) =>
		createWorktreeFromExistingBranchLocal(args),
	);
	registry.setDefault("worktree:remove", async (args) =>
		removeWorktreeLocal(args),
	);
	registry.setDefault("worktree:list", async ({ mainRepoPath }) => {
		const rows = await listExternalWorktreesLocal({ mainRepoPath });
		// ExternalWorktree and WorktreeInfo are structurally identical.
		return rows.map((row) => ({
			path: row.path,
			branch: row.branch,
			isDetached: row.isDetached,
			isBare: row.isBare,
		}));
	});

	// Repo clone — backed by simple-git
	registry.setDefault("repo:clone", async ({ url, targetPath }) => {
		const g = await getSimpleGitWithShellPath();
		await g.clone(url, targetPath);
	});

	// Auth: sign-in has no local default (plugin required); getToken returns
	// null by default so callers fall back to their own stored-token path.
	registry.setDefault("auth:signIn", async () => {
		throw new Error(
			"auth:signIn has no default implementation; a plugin must handle it.",
		);
	});
	registry.setDefault("auth:getToken", async () => null);

	// PTY: structural support only. Plugins that want to intercept PTY must
	// fully implement pty:spawn and return a handle that satisfies PtyHandle.
	registry.setDefault("pty:spawn", async () => {
		throw new Error(
			"pty:spawn has no default implementation; a plugin must handle it.",
		);
	});

	// Config KV: default is "not found"; plugins may redirect to a remote store.
	registry.setDefault("config:get", async () => undefined);
	registry.setDefault("config:set", async () => {
		/* no-op default; plugins take over if interested */
	});
}

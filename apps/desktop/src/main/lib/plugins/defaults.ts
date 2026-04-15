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
import { spawnLocalPtyViaTerminalHost } from "../terminal-host/spawn-local";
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

	// NOTE: Superset's platform auth layer is not exposed to plugins. See
	// PEPR.md for the rationale. Do not register `auth:*` defaults here.

	// PTY: the built-in default drives Superset's local terminal-host
	// daemon. Plugins that back a non-local transport override this by
	// self-selecting on `args.workspace.transport` and returning their
	// own PtyHandle; plugins that just want to observe local PTY
	// activity can call `next(args)` to get the default handle and
	// compose on top of it.
	registry.setDefault("pty:spawn", spawnLocalPtyViaTerminalHost);

	// Config KV: default is "not found"; plugins may redirect to a remote store.
	registry.setDefault("config:get", async () => undefined);
	registry.setDefault("config:set", async () => {
		/* no-op default; plugins take over if interested */
	});
}

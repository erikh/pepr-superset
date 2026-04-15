import { homedir } from "node:os";
import { join } from "node:path";
import {
	formatWshUrl,
	isWshUrl,
	parseWshUrl,
} from "@pepr-ai/superset-plugin-api";
import { type SelectProject, settings } from "@superset/local-db";
import { localDb } from "main/lib/local-db";
import { SUPERSET_DIR_NAME, WORKTREES_DIR_NAME } from "shared/constants";

/**
 * Resolves the worktree path for a new workspace. For local projects
 * this is a filesystem path under the project's worktree base dir.
 * For wsh:// projects it's a wsh:// URL under the same host, rooted
 * at `/worktrees/<project>/<branch>` so the plugin's worktree:create
 * handler derives the right `name` via `basename`.
 */
export function resolveWorktreePath(
	project: Pick<SelectProject, "name" | "mainRepoPath" | "worktreeBaseDir">,
	branch: string,
): string {
	if (isWshUrl(project.mainRepoPath)) {
		// Project lives on a wsh server — derive the worktree path on
		// the same server. The plugin's ensureRepoAndWorktree parses
		// the repo name from `mainRepoPath` and the worktree name from
		// the `worktreePath` basename, so we keep those segments
		// stable across reconnects.
		try {
			const parsed = parseWshUrl(project.mainRepoPath);
			return formatWshUrl({
				user: parsed.user,
				host: parsed.host,
				port: parsed.port,
				path: `/worktrees/${project.name}/${branch}`,
			});
		} catch {
			// Fall through to local resolution if the URL fails to
			// parse — should not happen for a persisted project, but
			// defensive.
		}
	}

	if (project.worktreeBaseDir) {
		return join(project.worktreeBaseDir, project.name, branch);
	}

	const row = localDb.select().from(settings).get();
	const baseDir =
		row?.worktreeBaseDir ??
		join(homedir(), SUPERSET_DIR_NAME, WORKTREES_DIR_NAME);

	return join(baseDir, project.name, branch);
}

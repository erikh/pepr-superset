import { homedir } from "node:os";
import { join } from "node:path";
import { type SelectProject, settings } from "@superset/local-db";
import { localDb } from "main/lib/local-db";
import { matchProjectScheme } from "main/lib/plugins/project-scheme-registry";
import { SUPERSET_DIR_NAME, WORKTREES_DIR_NAME } from "shared/constants";

/**
 * Resolves the worktree path for a new workspace. For local projects
 * this is a filesystem path under the project's worktree base dir.
 * For projects whose `mainRepoPath` is claimed by a plugin-registered
 * project scheme, the scheme handler produces the worktree path
 * (typically another URL of the same scheme on the same server).
 */
export function resolveWorktreePath(
	project: Pick<SelectProject, "name" | "mainRepoPath" | "worktreeBaseDir">,
	branch: string,
): string {
	const scheme = matchProjectScheme(project.mainRepoPath);
	if (scheme) {
		try {
			return scheme.resolveWorktreePath({
				projectName: project.name,
				mainRepoPath: project.mainRepoPath,
				branch,
			});
		} catch {
			// Fall through to local resolution if the scheme handler
			// fails — should not happen for a persisted project with a
			// still-installed plugin, but defensive.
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

import { basename } from "node:path";
import { isWshUrl, parseWshUrl } from "@pepr-ai/superset-plugin-api";

/**
 * Derive a display name from a `mainRepoPath`. For local filesystem
 * paths this is `basename(...)`; for wsh:// URLs it's the last path
 * segment of the URL (e.g. `wsh://h:22/myrepo` → `myrepo`). When a
 * wsh:// URL has no explicit path, the canonical host key is used.
 *
 * Pure function — kept in its own file so projects.ts's heavy
 * transitive imports don't bleed into unit tests.
 */
export function deriveProjectName(mainRepoPath: string): string {
	if (isWshUrl(mainRepoPath)) {
		try {
			const parsed = parseWshUrl(mainRepoPath);
			const segs = parsed.path.split("/").filter((s) => s.length > 0);
			const last = segs[segs.length - 1];
			if (typeof last === "string" && last.length > 0) return last;
			return parsed.canonicalHostKey;
		} catch {
			// fall through
		}
	}
	return basename(mainRepoPath);
}

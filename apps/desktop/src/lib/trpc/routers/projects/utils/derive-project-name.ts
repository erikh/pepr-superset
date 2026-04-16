import { basename } from "node:path";
import { matchProjectScheme } from "main/lib/plugins/project-scheme-registry";

/**
 * Derive a display name from a `mainRepoPath`. For local filesystem
 * paths this is `basename(...)`. For paths claimed by a plugin-
 * registered project scheme, the scheme handler produces the name.
 *
 * Kept in its own file so projects.ts's heavy transitive imports
 * don't bleed into unit tests.
 */
export function deriveProjectName(mainRepoPath: string): string {
	const scheme = matchProjectScheme(mainRepoPath);
	if (scheme) {
		try {
			const derived = scheme.deriveProjectName(mainRepoPath);
			if (derived.length > 0) return derived;
		} catch {
			// Malformed URL or buggy plugin — fall through to basename.
		}
	}
	return basename(mainRepoPath);
}

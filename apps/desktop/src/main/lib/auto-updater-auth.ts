// Token resolution for electron-updater's request headers.
//
// Kept in its own file so the pure resolver can be unit-tested
// without mocking electron / electron-updater. The caller wires the
// resolved token onto `autoUpdater.requestHeaders` via
// `applyAuthHeader`.

/** Anything we can read env vars from. Shell-env helpers satisfy
 *  this by returning a plain Record<string, string>. */
export type EnvResolver = () => Promise<Record<string, string>>;

/**
 * Resolves a GitHub token for the auto-update feed from a
 * pre-supplied environment. `GITHUB_TOKEN` wins over `GH_TOKEN`.
 * Returns null when neither is set or both are empty.
 *
 * Isolated so the caller can inject a `getProcessEnvWithShellPath`-
 * style resolver that merges the shell snapshot with `process.env`,
 * which matters for GUI launches that would otherwise see only the
 * minimal env the window manager provides.
 */
export async function resolveGithubFeedToken(
	resolveEnv: EnvResolver,
): Promise<string | null> {
	let env: Record<string, string>;
	try {
		env = await resolveEnv();
	} catch (error) {
		console.warn(
			"[auto-updater-auth] Failed to resolve env for GitHub token:",
			error,
		);
		return null;
	}
	const token = env.GITHUB_TOKEN ?? env.GH_TOKEN;
	if (typeof token !== "string" || token.length === 0) return null;
	return token;
}

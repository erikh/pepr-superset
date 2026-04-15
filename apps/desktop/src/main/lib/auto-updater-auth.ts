// Token resolution for electron-updater's request headers.
//
// Kept in its own file so the pure resolver can be unit-tested
// without mocking electron / electron-updater. The caller wires the
// resolved token onto `autoUpdater.requestHeaders` via
// `applyAuthHeader`.

import type { OutgoingHttpHeaders } from "node:http";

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

/**
 * Produce a new OutgoingHttpHeaders object with an Authorization
 * entry matching `token`, or with the Authorization entry stripped
 * when `token` is null. Preserves any other headers the caller had
 * already set on the autoUpdater.
 *
 * Uses GitHub's `token <value>` form for personal access tokens;
 * electron-updater's network layer forwards the header verbatim so
 * both PATs and fine-grained tokens work without further coaxing.
 */
export function applyAuthHeader(
	existing: OutgoingHttpHeaders | null,
	token: string | null,
): OutgoingHttpHeaders {
	const base: OutgoingHttpHeaders = { ...(existing ?? {}) };
	if (token === null) {
		delete base.Authorization;
		return base;
	}
	base.Authorization = `token ${token}`;
	return base;
}

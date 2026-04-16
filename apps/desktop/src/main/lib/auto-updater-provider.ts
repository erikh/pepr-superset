// Custom provider patch for electron-updater's PrivateGitHubProvider.
//
// electron-updater's PrivateGitHubProvider always fetches the single
// release marked "Latest" on GitHub.  Our releases are partitioned by
// platform+arch (pepr-linux-x64-latest, pepr-macos-arm64-latest, etc.)
// so "Latest" may point to the wrong platform.  This patch overrides
// `getLatestVersionInfo` to resolve the release by a specific tag.
//
// Kept in its own file so it can be unit-tested without importing
// electron or electron-updater.

import { GITHUB_OWNER, GITHUB_REPO } from "./auto-updater-feed";

/** Minimal shape of the PrivateGitHubProvider we monkey-patch. */
export interface PatchableProvider {
	token: string;
	httpRequest: (
		url: URL,
		headers: Record<string, string>,
		cancellationToken: unknown,
	) => Promise<string>;
	getLatestVersionInfo: (cancellationToken: unknown) => Promise<unknown>;
}

/**
 * Patch a PrivateGitHubProvider instance so it fetches the release
 * identified by `releaseTag` instead of the single "Latest" release.
 *
 * The patched method uses the GitHub API endpoint
 * `GET /repos/:owner/:repo/releases/tags/:tag` and injects the
 * provider's own token for authorization.
 */
export function patchProviderForReleaseTag(
	provider: PatchableProvider,
	releaseTag: string,
): void {
	provider.getLatestVersionInfo = async function (
		this: PatchableProvider,
		cancellationToken: unknown,
	) {
		const url = new URL(
			`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tags/${releaseTag}`,
			"https://api.github.com",
		);
		const headers = {
			accept: "application/vnd.github.v3+json",
			authorization: `token ${this.token}`,
		};
		return JSON.parse(await this.httpRequest(url, headers, cancellationToken));
	};
}

export type RemoteUrlValidationResult =
	| { ok: true; schemeName: string }
	| { ok: false; reason: string };

export interface SchemeInfo {
	name: string;
	urlPlaceholder: string;
}

/**
 * Client-side pre-check for the Remote URL new-project form. This is
 * a cheap prefix match against the URL schemes that currently-loaded
 * plugins have registered — it's used to enable/disable the Create
 * button on every keystroke. The main-process tRPC mutation re-runs
 * each matching plugin's full `validate()` at submit time, so this
 * function doesn't have to be perfect — it only has to decide
 * "does any installed plugin plausibly own this URL?".
 *
 * A URL is considered to plausibly match a scheme when:
 *   1. The URL starts with the scheme's own prefix (the substring
 *      before the first `:` or `://` in the placeholder).
 *   2. The URL contains a path segment after the authority (so
 *      pathless host-only URLs get rejected client-side; most
 *      plugins require a path and mirroring that here avoids a
 *      round-trip just to surface the same error).
 */
export function validateRemoteUrl(
	raw: string,
	schemes: readonly SchemeInfo[],
): RemoteUrlValidationResult {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: false, reason: "Enter a URL." };
	}

	if (schemes.length === 0) {
		return {
			ok: false,
			reason:
				"No plugin is installed that registers a remote URL scheme. Install a plugin to use this feature.",
		};
	}

	const match = schemes.find((scheme) => {
		const prefix = schemeUrlPrefix(scheme.urlPlaceholder);
		if (prefix === null) return false;
		return trimmed.startsWith(prefix);
	});

	if (match === undefined) {
		const supported = schemes
			.map((s) => schemeUrlPrefix(s.urlPlaceholder) ?? s.name)
			.join(", ");
		return {
			ok: false,
			reason: `URL must begin with one of: ${supported}`,
		};
	}

	// Require content after the scheme prefix and a path segment.
	const afterScheme = trimmed.slice(
		schemeUrlPrefix(match.urlPlaceholder)?.length ?? 0,
	);
	const pathStart = afterScheme.indexOf("/");
	if (pathStart === -1) {
		return {
			ok: false,
			reason: `URL must include a path, e.g. ${match.urlPlaceholder}`,
		};
	}
	const pathSegment = afterScheme.slice(pathStart).replace(/\/+/g, "");
	if (pathSegment.length === 0) {
		return {
			ok: false,
			reason: `URL must include a path, e.g. ${match.urlPlaceholder}`,
		};
	}

	return { ok: true, schemeName: match.name };
}

/**
 * Extracts the `<scheme>://` prefix from a placeholder like
 * `"myscheme://user@host:port/path"`. Returns null for placeholders that
 * don't contain `://`.
 */
function schemeUrlPrefix(placeholder: string): string | null {
	const idx = placeholder.indexOf("://");
	if (idx === -1) return null;
	return placeholder.slice(0, idx + 3);
}

// Shared wsh:// URL helpers. The wsh:// scheme is how Superset refers
// to remote wsh-hosted workspaces / repositories / base URLs:
//
//   wsh://[user@]host:port[/repo-or-path]
//
// Rules:
//   - the scheme MUST be "wsh"
//   - host is required
//   - port is required (unlike ssh://, there is no default port that
//     makes sense — wsh dev containers pick a random mapped port)
//   - user defaults to "wsh" when absent
//   - the path, if present, is relative to the wsh user's home-scoped
//     repo store (conventionally `~/repos/<path>`)
//
// The underlying transport is still SSH — wsh:// is a Superset-level
// convenience scheme that the plugin converts to its ssh:// equivalent
// before handing off to ssh2. Keeping the two schemes separate lets
// `mainRepoPath` encode both "this project lives on wsh" and "the
// repo-or-worktree path within wsh" in one string, with no schema
// migration to introduce a dedicated column.

export interface ParsedWshUrl {
	user: string;
	host: string;
	port: number;
	/** Path segment, normalized to start with "/" when present. Empty
	 *  string if the URL has no path ("wsh://host:port"). */
	path: string;
	/** host + port identifier used for transport caching / display. */
	canonicalHostKey: string;
	/** The plugin-side ssh:// URL form (for ssh2 ConnectConfig). */
	sshUrl: string;
}

export const WSH_URL_SCHEME = "wsh://";
export const DEFAULT_WSH_USER = "wsh";

/** Returns true if the given string is a valid wsh:// URL. */
export function isWshUrl(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0) return false;
	if (!value.startsWith(WSH_URL_SCHEME)) return false;
	try {
		parseWshUrl(value);
		return true;
	} catch {
		return false;
	}
}

/**
 * Parse a wsh:// URL string. Throws with a clear message when the
 * scheme, host, or port is missing or malformed. Callers that only
 * need a predicate should use `isWshUrl`.
 */
export function parseWshUrl(raw: string): ParsedWshUrl {
	if (typeof raw !== "string" || raw.length === 0) {
		throw new Error("wsh URL is empty");
	}
	if (!raw.startsWith(WSH_URL_SCHEME)) {
		throw new Error(`wsh URL must start with ${WSH_URL_SCHEME}: ${raw}`);
	}
	// `new URL` doesn't recognize `wsh://` as a special scheme, which
	// means it won't parse a hostname / port the normal way. Convert to
	// http:// for parsing and then restore.
	const asHttp = `http://${raw.slice(WSH_URL_SCHEME.length)}`;
	let url: URL;
	try {
		url = new URL(asHttp);
	} catch {
		throw new Error(`invalid wsh URL: ${raw}`);
	}
	const host = url.hostname;
	if (host.length === 0) {
		throw new Error(`wsh URL is missing a host: ${raw}`);
	}
	if (url.port.length === 0) {
		throw new Error(
			`wsh URL is missing a port (wsh://user@host:port is required): ${raw}`,
		);
	}
	const port = Number.parseInt(url.port, 10);
	if (!Number.isFinite(port) || port <= 0 || port > 65535) {
		throw new Error(`wsh URL port out of range: ${raw}`);
	}
	const user =
		url.username.length > 0
			? decodeURIComponent(url.username)
			: DEFAULT_WSH_USER;

	// `url.pathname` is "/" for "http://host:port" with no path — we
	// need to distinguish "no path at all" from "path is literally /".
	// Scan the raw string after the scheme: if there's a slash past
	// the "host:port" segment, the URL has an explicit path.
	const afterScheme = raw.slice(WSH_URL_SCHEME.length);
	const authoritySeparator = afterScheme.indexOf("/");
	const hasExplicitPath = authoritySeparator !== -1;
	const path = hasExplicitPath ? url.pathname : "";

	return {
		user,
		host,
		port,
		path,
		canonicalHostKey: `${user}@${host}:${port}`,
		sshUrl: `ssh://${user}@${host}:${port}`,
	};
}

/**
 * Build a wsh:// URL from components. Convenience for constructing
 * `mainRepoPath` values from a base URL + project name.
 */
export function formatWshUrl(parts: {
	user?: string;
	host: string;
	port: number;
	path?: string;
}): string {
	const user = parts.user ?? DEFAULT_WSH_USER;
	const base = `${WSH_URL_SCHEME}${user}@${parts.host}:${parts.port}`;
	if (parts.path === undefined || parts.path.length === 0) return base;
	const withSlash = parts.path.startsWith("/") ? parts.path : `/${parts.path}`;
	return `${base}${withSlash}`;
}

/**
 * Joins a wsh:// base URL with a sub-path. Used by project creation
 * to derive a project's mainRepoPath from the plugin's base URL.
 */
export function joinWshUrl(baseUrl: string, subPath: string): string {
	const parsed = parseWshUrl(baseUrl);
	const trimmed = subPath.replace(/^\/+/, "");
	const basePath = parsed.path.replace(/\/+$/, "");
	const combined =
		basePath.length > 0 ? `${basePath}/${trimmed}` : `/${trimmed}`;
	return formatWshUrl({
		user: parsed.user,
		host: parsed.host,
		port: parsed.port,
		path: combined,
	});
}

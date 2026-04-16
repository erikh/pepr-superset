// Module-level registry of plugin-contributed project schemes.
//
// A project scheme is a URL scheme + handler that a plugin claims
// ownership of. The plugin loader populates
// the registry at startup from each loaded plugin's optional
// `projectScheme` field, and host code consults it to decide whether
// a given `mainRepoPath` is a remote URL — and if so, which plugin
// owns it.
//
// The host itself knows nothing about any specific URL scheme. When
// `matchProjectScheme(path)` returns `null` the path is treated as a
// local filesystem path and the built-in simple-git code paths run
// unchanged. When it returns a scheme handler, the host:
//
//   1. Skips every simple-git call keyed off `mainRepoPath` (those
//      would synchronously throw `Cannot use simple-git on a
//      directory that does not exist` because the "path" is a URL).
//   2. Delegates name / worktree-path / workspace-context derivation
//      to the scheme handler.
//   3. Dispatches `worktree:*` / `repo:*` / `config:*` / `pty:spawn`
//      hooks as usual; the plugin's handlers claim them via the
//      `workspace.transport` tag the scheme produced.
//
// The registry is intentionally a module-level singleton so every
// tRPC handler can reach it without plumbing the `HookRegistry`
// through every call site. It's cleared via
// `clearProjectSchemeRegistryForTest()` in tests.

import type { ProjectScheme } from "@pepr-ai/superset-plugin-api";

const schemes: Map<string, ProjectScheme> = new Map();

/**
 * Registers a project scheme. Idempotent per scheme name — re-
 * registering the same name replaces the previous handler, which
 * matches how the plugin loader behaves during a host restart that
 * reloads a plugin whose code has changed.
 */
export function registerProjectScheme(scheme: ProjectScheme): void {
	schemes.set(scheme.name, scheme);
}

/**
 * Returns the scheme handler that claims `mainRepoPath`, or `null`
 * if none do. Iteration order is stable (insertion order) so that
 * tests can assert deterministic "first registered wins" behaviour
 * for overlapping prefixes; plugins shouldn't overlap in practice.
 */
export function matchProjectScheme(mainRepoPath: string): ProjectScheme | null {
	for (const scheme of schemes.values()) {
		if (scheme.matches(mainRepoPath)) return scheme;
	}
	return null;
}

/**
 * Returns the registered schemes in registration order. Used by the
 * renderer via tRPC to populate the "Remote URL" new-project tab —
 * if this list is empty, the tab is hidden.
 */
export function listProjectSchemes(): ReadonlyArray<ProjectScheme> {
	return Array.from(schemes.values());
}

/** Intended for tests only. */
export function clearProjectSchemeRegistryForTest(): void {
	schemes.clear();
}

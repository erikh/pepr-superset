// Public types and contracts for the Superset desktop plugin system.
//
// A Superset plugin is an npm package whose default export satisfies
// `SupersetPlugin`. At app startup, the plugin host calls `register(api)`
// once per plugin, and the plugin uses `api.registerHook(name, handler)` to
// add chain entries for any hooks it wants to participate in.
//
// Hooks are middleware-style: each handler receives `args` and a `next`
// function. Calling `next(args)` invokes the next handler in the chain
// (eventually the default Superset implementation). A handler can:
//   - call next() unchanged (observe / pass through)
//   - mutate args before next() (transform input)
//   - mutate the returned value (transform output)
//   - return without calling next() (short-circuit)
//   - throw (propagates up the chain)

export interface WorktreeInfo {
	path: string;
	branch: string | null;
	isDetached: boolean;
	isBare: boolean;
}

export interface PtySpawnOptions {
	cols: number;
	rows: number;
	cwd?: string;
	env?: Record<string, string>;
	/** Stable identifier for this pane/session. Plugins that back the
	 *  PTY with a persistent remote session (e.g. a tmux session on a
	 *  remote host) use this as the session name so reconnections can
	 *  reattach to the same running process. Optional; the local
	 *  default handler ignores it. */
	paneId?: string;
}

// PTY sessions are stateful, so a single `pty:spawn` hook returns an object
// that owns all subsequent operations on that session. Plugins overriding
// `pty:spawn` must return an object satisfying this interface.
export interface PtyHandle {
	pid: number;
	write(data: string | Buffer): void | Promise<void>;
	resize(cols: number, rows: number): void | Promise<void>;
	kill(signal?: NodeJS.Signals | number): void | Promise<void>;
	onData(callback: (data: string) => void): void;
	onExit(
		callback: (event: { exitCode: number; signal?: number }) => void,
	): void;
}

export type ConfigValue =
	| string
	| number
	| boolean
	| null
	| ConfigValue[]
	| { [key: string]: ConfigValue };

// Workspace context attached to every hook invocation by the host.
// Plugins inspect `transport` to decide whether to service the hook or
// fall through by calling `next(args)`. `id` is the workspace row id;
// `transportHost` is an optional display string like "127.0.0.1:34741"
// for UI badges (plugins typically don't need to read it).
//
// For host-level dispatches with no workspace context (rare — see
// `listExternalWorktrees`), the host synthesizes `{id: "", transport:
// "local", transportHost: null}` so plugins fall through.
export interface WorkspaceContext {
	id: string;
	/** The worktree row this workspace belongs to, if any. Plugins
	 *  that scope persistent remote state (e.g. a tmux session on a
	 *  remote host) to the worktree level use this instead of `id`,
	 *  so multiple workspace rows pointing at the same worktree
	 *  share the same server-side state. Null for branch-type
	 *  workspaces that have no dedicated worktree. */
	worktreeId: string | null;
	transport: string;
	transportHost: string | null;
}

// Master hook table: maps hook name → { args, result }.
// To add a new hook, extend this interface; the registry and plugin API
// pick up the new entry automatically via TypeScript inference.
//
// IMPORTANT: Superset's platform auth layer (sign-in, token storage, token
// refresh, token invalidation) is deliberately NOT exposed as a plugin
// hook. That layer is covered by Superset's commercial license provisions
// and plugins must neither replace it nor impersonate it. Plugins can
// still *observe* the signed-in state through read-only APIs Superset may
// provide, but they cannot intercept sign-in or mutate the stored token.
// Do not add `auth:*` hooks here.
export interface SupersetHooks {
	"worktree:create": {
		args: {
			workspace: WorkspaceContext;
			mainRepoPath: string;
			branch: string;
			worktreePath: string;
			startPoint?: string;
		};
		result: undefined;
	};
	"worktree:createFromBranch": {
		args: {
			workspace: WorkspaceContext;
			mainRepoPath: string;
			branch: string;
			worktreePath: string;
		};
		result: undefined;
	};
	"worktree:remove": {
		args: {
			workspace: WorkspaceContext;
			mainRepoPath: string;
			worktreePath: string;
		};
		result: undefined;
	};
	"worktree:list": {
		args: { workspace: WorkspaceContext; mainRepoPath: string };
		result: WorktreeInfo[];
	};
	"repo:clone": {
		args: { workspace: WorkspaceContext; url: string; targetPath: string };
		result: undefined;
	};
	"pty:spawn": {
		args: {
			workspace: WorkspaceContext;
			command: string;
			commandArgs: string[];
			options: PtySpawnOptions;
		};
		result: PtyHandle;
	};
	"config:get": {
		args: { workspace: WorkspaceContext; repoPath: string; key: string };
		result: ConfigValue | undefined;
	};
	"config:set": {
		args: {
			workspace: WorkspaceContext;
			repoPath: string;
			key: string;
			value: ConfigValue;
		};
		result: undefined;
	};
}

export type HookName = keyof SupersetHooks;
export type HookArgs<K extends HookName> = SupersetHooks[K]["args"];
export type HookResult<K extends HookName> = SupersetHooks[K]["result"];

// Hooks declared with `result: undefined` are bridged to `Promise<void>`
// at the return-type level so handlers can omit an explicit `return`.
// `void` is only valid inside a type-argument slot per biome's
// `noConfusingVoidType`, so we keep it wrapped in `Promise<...>`.
export type HookReturn<K extends HookName> = [HookResult<K>] extends [undefined]
	? Promise<void>
	: Promise<HookResult<K>>;

export type HookNext<K extends HookName> = (
	args?: HookArgs<K>,
) => HookReturn<K>;

export type HookHandler<K extends HookName> = (
	args: HookArgs<K>,
	next: HookNext<K>,
) => HookReturn<K>;

export interface PluginContext {
	pluginName: string;
	pluginVersion: string;
	pluginDir: string;
}

// Plugin configuration contract.
//
// Plugins declare a static `configSchema` alongside their `register()`
// entry point; the host reads it, merges it with any persisted values,
// and exposes the result to the plugin via `api.pluginConfig.get()` at
// register time. The host also renders a Settings panel for every
// plugin that declares a schema — one form per plugin, auto-rendered
// from the field list — so operators don't have to hand-edit JSON on
// disk to reconfigure a plugin.
//
// Scope of V1:
//   - flat key/value, no nested objects, no enums
//   - `"secret"` fields are stored encrypted via Electron `safeStorage`
//     when available, and the plaintext is NEVER returned to the
//     renderer — only a "is set" boolean. Plugins running in main
//     process can still read the plaintext via `api.pluginConfig.get()`
//   - values are delivered to the plugin at register time. Live
//     reconfiguration requires a host restart (same as install /
//     uninstall), which the renderer surfaces in its restart banner.
export type PluginConfigFieldType = "string" | "number" | "boolean" | "secret";

export interface PluginConfigField {
	key: string;
	type: PluginConfigFieldType;
	label: string;
	description?: string;
	default?: string | number | boolean | null;
	required?: boolean;
	placeholder?: string;
}

export type PluginConfigSchema = readonly PluginConfigField[];

export type PluginConfigValue = string | number | boolean | null;
export type PluginConfigValues = Readonly<Record<string, PluginConfigValue>>;

export interface PluginConfigAPI {
	/** Value for `key`, or the schema default, or null. */
	get(key: string): PluginConfigValue;
	/** Current effective values, merged with defaults. */
	getAll(): PluginConfigValues;
}

export interface PluginAPI {
	context: PluginContext;
	registerHook<K extends HookName>(name: K, handler: HookHandler<K>): void;
	log(...args: unknown[]): void;
	/** Present when the plugin declared a `configSchema`. */
	pluginConfig?: PluginConfigAPI;
}

/**
 * Transport declaration. Plugins that advertise a `transport` field
 * appear as selectable options in the New Workspace modal. Each
 * workspace persists its chosen transport name; Superset dispatches
 * hook calls tagged with that name, and the plugin's handlers check
 * `args.workspace.transport` at the top of each handler to decide
 * whether to service the call or fall through to the next handler in
 * the chain (which eventually runs the local default).
 */
export interface PluginTransport {
	name: string;
	description: string;
}

/**
 * Project scheme declaration. Plugins that own a URL scheme
 * (anything that isn't a local filesystem path) declare a
 * `projectScheme`. The host uses it to:
 *
 *   1. Decide whether a `mainRepoPath` is a remote URL — if any
 *      registered scheme's `matches()` returns true, the host skips
 *      all local simple-git operations on that path.
 *   2. Validate the URL at project creation time (same check is run
 *      client-side for inline UI feedback and server-side at the
 *      tRPC boundary).
 *   3. Derive a display name for the project row.
 *   4. Compute the WorkspaceContext (transport name + transportHost
 *      URL) that the host stamps onto each workspace so hook
 *      dispatches come back to the right plugin.
 *   5. Resolve the worktree path for new branches. The returned
 *      string is handed to `worktree:create` as-is; it's typically
 *      another URL of the same scheme.
 *
 * Superset itself knows nothing about any specific URL scheme; all
 * knowledge lives in the plugin that owns the scheme. Registering a
 * scheme also surfaces the plugin in the renderer's "Remote URL"
 * new-project tab, which lists every registered scheme's `urlPrefix`
 * as a placeholder hint.
 */
export interface ProjectScheme {
	/** Stable identifier, conventionally matching the URL scheme the
	 *  plugin owns. Used as a dedupe key in the registry. */
	name: string;
	/** Human-readable label for the renderer, e.g. "Remote server". */
	label: string;
	/** One-line description for the renderer's scheme picker. */
	description: string;
	/** Prefix shown as a placeholder in the URL input, e.g.
	 *  `"myscheme://user@host:port/path"`. Purely cosmetic. */
	urlPlaceholder: string;
	/** Cheap predicate — called on every keystroke in the renderer
	 *  and in host preflight paths. Must be side-effect free. */
	matches(mainRepoPath: string): boolean;
	/** Validate and return a user-facing `reason` on failure. The
	 *  renderer uses this for inline form feedback; the host also
	 *  runs it at the tRPC boundary so a malicious renderer can't
	 *  slip through an invalid URL. */
	validate(mainRepoPath: string): { ok: true } | { ok: false; reason: string };
	/** Derives the project row's display name from the URL. */
	deriveProjectName(mainRepoPath: string): string;
	/** Returns the `{ transport, transportHost }` pair the host
	 *  stamps onto each workspace row. */
	deriveWorkspaceContext(mainRepoPath: string): {
		transport: string;
		transportHost: string | null;
	};
	/** Returns the worktree path for a new branch under this project.
	 *  The returned string is opaque to the host and is passed back to
	 *  the plugin via `worktree:create` / `worktree:remove`. */
	resolveWorktreePath(params: {
		projectName: string;
		mainRepoPath: string;
		branch: string;
	}): string;
}

export interface SupersetPlugin {
	name: string;
	version: string;
	/** Optional declarative config schema. Declaring one surfaces the
	 *  plugin in the Settings UI as an auto-rendered form. */
	configSchema?: PluginConfigSchema;
	/** Optional transport declaration. Declaring one surfaces the
	 *  plugin as a "create workspace on this transport" option. */
	transport?: PluginTransport;
	/** Optional project-scheme declaration. Declaring one surfaces the
	 *  plugin's URL scheme in the "Remote URL" new-project tab and
	 *  makes the host treat matching `mainRepoPath` values as remote
	 *  URLs (skipping local simple-git operations). */
	projectScheme?: ProjectScheme;
	register(api: PluginAPI): void | Promise<void>;
}

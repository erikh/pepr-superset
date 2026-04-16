# @pepr-ai/superset-plugin-api

TypeScript types and middleware contract for writing plugins against the
[pepr-ai Superset desktop fork](https://github.com/pepr-ai/superset).

A plugin is an npm package whose default export satisfies `SupersetPlugin`.
At app startup the host calls `register(api)` once, and the plugin uses
`api.registerHook(name, handler)` to push chain entries onto any of the
hooks it wants to participate in.

Hooks are **middleware-style**. Each handler receives `(args, next)` and
can:

- call `next(args)` unchanged (pass-through / observe)
- call `next(mutatedArgs)` (transform the input)
- mutate the result of `next(...)` before returning (transform the output)
- return without calling `next(...)` (short-circuit, skip all lower handlers and the default)
- throw (propagates up the chain)

The chain order is the registration order. The last entry in the chain
delegates to a built-in default implementation that Superset ships — so
a plugin that simply calls `next(args)` gets the normal Superset
behavior, and a plugin that doesn't call `next` replaces it entirely.

## Installation

End users install plugins through Superset's Settings → Plugins UI
(which shells out to `bun add` / `npm install` into `~/.superset/plugins/`).
Plugin authors install this package as a **devDependency** so the
TypeScript types resolve:

```bash
bun add -d @pepr-ai/superset-plugin-api
```

There is no runtime code in this package — it is types only. Your plugin
doesn't bundle the API, it just conforms to its interface. The host
provides the actual `PluginAPI` object at `register()` time.

## Writing a plugin

A minimal plugin (CommonJS, so it works without a build step):

```js
// index.cjs
module.exports = {
  name: "@acme/superset-plugin-timestamps",
  version: "0.1.0",
  register(api) {
    api.registerHook("worktree:create", async (args, next) => {
      api.log(`creating worktree at ${args.worktreePath}`);
      const started = Date.now();
      try {
        return await next(args);
      } finally {
        api.log(`worktree:create took ${Date.now() - started}ms`);
      }
    });
  },
};
```

And the matching `package.json`:

```json
{
  "name": "@acme/superset-plugin-timestamps",
  "version": "0.1.0",
  "main": "./index.cjs",
  "devDependencies": {
    "@pepr-ai/superset-plugin-api": "^0.1.0"
  }
}
```

Or in TypeScript with a default export:

```ts
// src/index.ts
import type { SupersetPlugin } from "@pepr-ai/superset-plugin-api";

const plugin: SupersetPlugin = {
  name: "@acme/superset-plugin-timestamps",
  version: "0.1.0",
  register(api) {
    api.registerHook("worktree:create", async (args, next) => {
      api.log(`creating worktree at ${args.worktreePath}`);
      const started = Date.now();
      try {
        return await next(args);
      } finally {
        api.log(`worktree:create took ${Date.now() - started}ms`);
      }
    });
  },
};

export default plugin;
```

Both forms are accepted. The loader tries `module.exports` (for CJS) and
`module.exports.default` (for ESM).

## The `PluginAPI` object

```ts
interface PluginAPI {
  context: {
    pluginName: string;
    pluginVersion: string;
    pluginDir: string;
  };
  registerHook<K extends HookName>(name: K, handler: HookHandler<K>): void;
  log(...args: unknown[]): void;
}
```

- `context.pluginName` / `context.pluginVersion` come from the plugin's
  own `SupersetPlugin.name` / `SupersetPlugin.version`, not from
  `package.json`.
- `context.pluginDir` is the absolute path to the plugin's install
  location (typically `~/.superset/plugins/node_modules/<name>`). Use it
  for reading plugin-local config files.
- `api.log(...)` prefixes output with the plugin's name.

## Hook reference

Eight hooks, grouped by domain. Every hook name is a string literal and
every signature is enforced by TypeScript via the `SupersetHooks`
interface.

### Worktrees

| Hook | Args | Result |
|---|---|---|
| `worktree:create` | `{ mainRepoPath, branch, worktreePath, startPoint? }` | `void` |
| `worktree:createFromBranch` | `{ mainRepoPath, branch, worktreePath }` | `void` |
| `worktree:remove` | `{ mainRepoPath, worktreePath }` | `void` |
| `worktree:list` | `{ mainRepoPath }` | `WorktreeInfo[]` |

`WorktreeInfo` is `{ path: string; branch: string | null; isDetached: boolean; isBare: boolean }`.

`worktree:create` creates a *new* branch at `worktreePath`, rooted at
`startPoint` (default `"origin/main"`). `worktree:createFromBranch` is
used when the branch already exists locally or on a remote; it does not
create a new branch. Both produce a git worktree.

### Repositories

| Hook | Args | Result |
|---|---|---|
| `repo:clone` | `{ url, targetPath }` | `void` |

Fires when a user clones a repository via Superset's UI.

### Terminals

| Hook | Args | Result |
|---|---|---|
| `pty:spawn` | `{ command, commandArgs, options: PtySpawnOptions }` | `PtyHandle` |

`PtySpawnOptions` is `{ cols, rows, cwd?, env? }`. A plugin that
overrides `pty:spawn` must return a full `PtyHandle`:

```ts
interface PtyHandle {
  pid: number;
  write(data: string | Buffer): void | Promise<void>;
  resize(cols: number, rows: number): void | Promise<void>;
  kill(signal?: NodeJS.Signals | number): void | Promise<void>;
  onData(callback: (data: string) => void): void;
  onExit(callback: (event: { exitCode: number; signal?: number }) => void): void;
}
```

PTY sessions are stateful, so the whole lifetime of a session — read,
write, resize, kill — stays inside the object the plugin returns. There
are no separate `pty:write` / `pty:resize` / `pty:kill` hooks; that
would fragment a session across multiple plugins.

Note: the built-in default implementation of `pty:spawn` currently
throws ("not yet implemented"). A plugin must handle the hook for PTY
spawning to work through the plugin system; Superset's regular
terminal path is unchanged for non-plugin flows.

### Config / KV

| Hook | Args | Result |
|---|---|---|
| `config:get` | `{ repoPath, key }` | `ConfigValue \| undefined` |
| `config:set` | `{ repoPath, key, value: ConfigValue }` | `void` |

`ConfigValue` is any JSON-serializable value. The built-in default for
`config:get` returns `undefined` (so callers fall back to their own
persistence); `config:set` is a no-op by default. Plugins that want to
back config with a networked store (e.g., a remote key-value service) register
handlers here.

### What's NOT a hook

**Auth is not plugin-replaceable.** Superset's platform auth layer
(sign-in, token storage, OAuth redirect, device identity) is covered by
the upstream project's commercial license and cannot be intercepted or
replaced by plugins. There is no `auth:*` entry in `SupersetHooks` and
trying to register one is a type error. See [PEPR.md](https://github.com/pepr-ai/superset/blob/main/PEPR.md)
for the full rationale. If your plugin needs to make authenticated calls
against Superset's backend, it should use read-only accessors on
`PluginAPI` — not a chain hook.

## Middleware semantics in practice

### Pass-through

```ts
api.registerHook("worktree:list", async (args, next) => {
  // Let the default (or lower plugins) do the work
  return next(args);
});
```

### Transform input

```ts
api.registerHook("worktree:list", async (args, next) => {
  // Always list under /workspaces regardless of what the caller asked
  return next({ mainRepoPath: "/workspaces/main" });
});
```

### Transform output

```ts
api.registerHook("worktree:list", async (args, next) => {
  const list = await next(args);
  return list.filter((entry) => entry.branch?.startsWith("feature/"));
});
```

### Short-circuit (full replacement)

```ts
api.registerHook("config:get", async (args) => {
  // Serve from an in-memory cache; never consult the default
  return myCache.get(args.key);
});
```

Note that the signature still takes `(args, next)`; just don't call
`next`. The default and any lower handlers are skipped.

### Error handling

A thrown error propagates up the chain. If you want to log and re-throw:

```ts
api.registerHook("worktree:create", async (args, next) => {
  try {
    return await next(args);
  } catch (error) {
    api.log("worktree:create failed:", error);
    throw error;
  }
});
```

If you want to swallow and fall back:

```ts
api.registerHook("worktree:create", async (args, next) => {
  try {
    return await next(args);
  } catch {
    // Retry with a different start point
    return next({ ...args, startPoint: "main" });
  }
});
```

## Chain ordering

Plugins load in the order their dependencies appear in
`~/.superset/plugins/package.json`. For a given hook, the chain runs
outside-in:

```
plugin A (outer)
  ↓ next()
plugin B
  ↓ next()
plugin C (inner)
  ↓ next()
default impl
```

`A` sees the original args first and has the last word on the result.
Plugin authors should not assume a specific position in the chain; a
robust plugin works regardless of whether it's first or last.

## Testing a plugin

The host exposes no test harness from this package; plugins should test
against a local `HookRegistry` instance that they import from the
Superset fork or replicate. Example with a stub registry:

```ts
// Minimal stub that mirrors the host's dispatch semantics.
class StubRegistry {
  private handlers = new Map<string, Function[]>();
  private defaults = new Map<string, Function>();

  setDefault(name: string, impl: Function) {
    this.defaults.set(name, impl);
  }
  register(name: string, handler: Function) {
    const list = this.handlers.get(name) ?? [];
    list.push(handler);
    this.handlers.set(name, list);
  }
  async dispatch(name: string, args: unknown) {
    const chain = this.handlers.get(name) ?? [];
    const fallback = this.defaults.get(name);
    let i = 0;
    const next = async (a = args): Promise<unknown> => {
      if (i < chain.length) return chain[i++](a, next);
      if (fallback) return fallback(a);
      throw new Error(`no default for ${name}`);
    };
    return next(args);
  }
}
```

Then in a test:

```ts
import plugin from "../src/index";

const registry = new StubRegistry();
registry.setDefault("worktree:list", async () => []);
plugin.register({
  context: { pluginName: "x", pluginVersion: "0.0.0", pluginDir: "/tmp" },
  registerHook: (name, handler) => registry.register(name, handler),
  log: () => {},
});
const result = await registry.dispatch("worktree:list", { mainRepoPath: "/r" });
expect(result).toEqual(/* ... */);
```

Plugins that talk to a network backend typically test their hooks
against a fake transport and their wire codec against an in-process
mock server — keep unit tests in-process so they run on CI without
external dependencies.

## Publishing plugins

Any npm package that satisfies the shape above can be published to npm
under any name. Users then install it via the Settings → Plugins UI in
Superset (the UI runs `bun add <name>` into `~/.superset/plugins/`,
restarts are required for the new plugin to be picked up).

Naming convention for the pepr-ai org: `@pepr-ai/superset-plugin-<thing>`.
Third parties can use any name they like.

## Versioning

This package follows semver. The `SupersetHooks` interface is the public
contract; **adding** a hook is a minor version bump (backwards
compatible — existing plugins don't use the new hook). **Removing** or
changing a hook's args/result is a major version bump. Plugin authors
should pin the API version they depend on (`^0.1.0`, not `*`) and test
against new majors before upgrading.

## License

Elastic License 2.0, matching the upstream Superset project.

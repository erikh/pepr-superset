# pepr-ai fork conventions

## Project rules

These are hard rules for any change to this repo. They apply to humans
and agents equally, and they override convenience.

- **Do not adjust the host environment directly without
  permission.** "Host environment" means anything outside this repo
  checkout: the operator's `ssh-agent` (do not spawn new agents,
  `ssh-add` keys, or touch `$SSH_AUTH_SOCK`), their `~/.ssh/`
  contents, systemd user units, docker/podman state that predates
  the session, mounted volumes, running processes, or files under
  `$HOME` outside the repo. If a task needs a host-side change
  (generating a key, starting a container, modifying an env var),
  ask first and wait for an explicit go-ahead. Reversible, sandboxed
  actions inside the repo checkout or under `/tmp` do not need
  permission; the line is "would this still matter if my session
  ended right now?".
- **Never force push.** `git push --force` and `git push --force-with-lease`
  are not allowed on any branch — main or feature. If history is wrong,
  fix forward with a new commit. The only exception is an explicit,
  in-session instruction from the user for a specific branch; a prior
  approval does not carry over.
- **Always add unit and integration tests.** Every change that touches
  behaviour ships with both a unit test and an integration test
  exercising the new path. Bug fixes ship with a regression test that
  fails on the old code and passes on the fix. "Trivial" is not an
  exemption — if it's worth changing, it's worth a test.
- **Lints and typecheck are part of testing.** `bun run lint`, 
  `bun run format:check`, and `bun run typecheck` must pass before a
  change is considered done. Do not disable rules, add `biome-ignore`,
  or weaken types to make them pass; fix the underlying issue.
- **Never hand-edit version fields, and fork labels MUST preserve
  the upstream `major.minor.patch` verbatim.** Don't touch the
  `version` string in any `package.json`, and don't create
  `desktop-v*`-style tags. The `Sync upstream` workflow
  (`.github/workflows/sync-upstream.yml`) owns pepr versioning end-
  to-end: it reads upstream's version from
  `apps/desktop/package.json`, preserves its `major.minor.patch`
  exactly, and appends `-pepr.<UTC timestamp>` as a semver
  prerelease identifier. The result (e.g.
  `1.5.5-pepr.202604161826`) is "prerelease of upstream 1.5.5" per
  strict semver — it never claims to be an upstream version we
  aren't on. Successive timestamps compare numerically so the
  auto-updater always sees newer fork builds as newer. The
  workflow builds the AppImage, replaces the rolling
  `pepr-linux-x64-latest` / `pepr-linux-aarch64-latest` /
  `pepr-macos-arm64-latest` releases the auto-updater reads, and
  re-disables every other release/build workflow so nothing else
  can fire. To cut a release: `gh workflow run "Sync upstream"
  --repo pepr-ai/superset -f force_release=true` (or wait for the
  Monday cron). Never bump the patch in the fork label, never
  manually edit `apps/desktop/package.json` version, never push
  release tags by hand.

Conventions that apply only to the `pepr-ai/superset` fork, not to upstream
`superset-sh/superset`. Everything in this file is layered on top of the
upstream AGENTS.md; upstream rules still apply.

## Plugin system (`packages/plugin-api`, `apps/desktop/src/main/lib/plugins`)

The fork ships a plugin system that lets npm packages intercept a curated
set of functions via middleware-style chain hooks. See the plugin-api
package for the full hook list.

### Superset's auth layer is off-limits to plugins

**Do not add hooks that intercept, replace, impersonate, or mutate
Superset's platform auth layer.** This includes anything that would let a
plugin take over:

- the OAuth sign-in flow (`apps/desktop/src/lib/trpc/routers/auth/` —
  `signIn`, `onTokenChanged`, `persistToken`, deep-link / localhost
  callback handlers)
- token storage (`TOKEN_FILE = ~/.superset/auth-token.enc` and its
  encrypted write path)
- token retrieval as used by the trusted parts of the app
  (`getStoredToken`, `loadToken`)
- device identity (`getDeviceInfo`, `getHashedDeviceId`)
- anything else under the `auth/` router

Superset's auth layer is covered by commercial license provisions in the
upstream project's license. Plugins may run inside the app, but replacing
that layer would route users' platform credentials through third-party
code, which the license does not permit.

**What plugins CAN do.** Plugins can leverage the existing auth state
through read-only APIs the host may provide (e.g. "is the user signed in?",
"what's the org id?"). They can make authenticated calls to Superset's
backend using the token the host already holds, via a host-provided
accessor — not by re-implementing sign-in or intercepting token writes.
If a new read-only capability is needed, add it to `PluginAPI` as a
method, not as a chain hook.

**What plugins CANNOT do.** Register chain handlers for `auth:*` hooks
(they don't exist in the API), replace `loadToken`/`saveToken`, monkey-
patch the auth router, wrap the OAuth redirect, or store their own copy
of the platform token.

**Concrete rules for contributors:**

1. Do not add `auth:*` entries to `SupersetHooks` in
   `packages/plugin-api/src/index.ts`.
2. Do not add default registrations for `auth:*` in
   `apps/desktop/src/main/lib/plugins/defaults.ts`.
3. Do not route calls to functions in
   `apps/desktop/src/lib/trpc/routers/auth/` or its `utils/auth-functions.ts`
   through the plugin registry.
4. If you add a read-only accessor to `PluginAPI` for the auth state, the
   accessor must go directly to `loadToken()`, must not be interceptable
   by plugins, and must be clearly documented as read-only.

The wsh plugin lives in its own repository at
[pepr-ai/superset-plugin-wsh](https://github.com/pepr-ai/superset-plugin-wsh)
and is published as `@pepr-ai/superset-plugin-wsh` on npm. It maps
worktree, repo, and config hooks to wsh RESP2 verbs. wsh has
`CLAUDE LOGIN` / `CLAUDE STATUS` verbs for driving the `claude` CLI's
device-code flow on a remote host — this is Claude-CLI auth, not
Superset platform auth, and it is **intentionally not wired through the
plugin API** in this iteration. If it's ever added, it belongs under a
new namespace like `agent:claudeLogin`, never `auth:*`.

## Never run `git` directly on a plugin-registered URL

Projects with a `mainRepoPath` claimed by a registered project scheme
(e.g. `wsh://user@host:port/repo`) have **no local filesystem to run
git against**. Any helper that takes a `mainRepoPath` or a
`worktree.path` and shells out to `git` / `simple-git` MUST consult
`matchProjectScheme()` before doing so and short-circuit when the
scheme matches.

Symptom when the rule is violated: the app logs things like
`git -C wsh://... — No such file or directory` or `Cannot use
simple-git on a directory that does not exist`. The user sees a
failed workspace create / delete with a confusing git error.

**Concrete rules for contributors:**

1. New helpers in `apps/desktop/src/lib/trpc/routers/workspaces/utils/git.ts`
   (or anywhere else) that accept a repo path and run git on it must
   call `isRemoteProjectPath(path)` (or
   `matchProjectScheme(path) !== null`) before the git call and
   return a remote-safe default.
2. Existing guards you must not remove:
   `worktreeExists`, `listBranches`, `hasUncommittedChanges`,
   `hasUnpushedCommits` in `git.ts`.
3. If the helper's remote semantics require calling the plugin's
   backend, dispatch through `getRegistry().dispatch(...)` instead —
   do NOT shell to git and hope the URL resolves locally.
4. tRPC procedures that receive a `projectId` / `workspaceId` and
   call git helpers must not rely on callers to pre-filter — the
   helpers themselves carry the guard. Defence in depth.
5. Regression tests: every new git helper that touches a path gets
   a `*-remote-guard.test.ts` entry registering a dummy scheme and
   asserting the helper returns the safe default for a scheme-
   matching URL. See
   `apps/desktop/src/lib/trpc/routers/workspaces/utils/git-remote-guard.test.ts`.

## Rebase discipline

All fork changes are rebased on top of `upstream/main` on every Monday
sync. Minimize touching upstream files; prefer adding new files under
fork-owned paths (`packages/plugin-*`, `apps/desktop/src/main/lib/plugins`,
etc.) and keep upstream-file edits small and contained. See
`.github/workflows/sync-upstream.yml` for the rebase flow.

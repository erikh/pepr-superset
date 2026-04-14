You are resolving git rebase merge conflicts for the `pepr-ai/superset`
fork. The fork sits on top of upstream `superset-sh/superset` and is
rebased onto upstream/main every Monday. A `git rebase` is currently in
progress and has stopped on conflicts. Your job is to resolve every
conflicted file so the rebase can continue.

## Fork intent (use this to decide which side to keep)

The fork's purpose is to add a plugin system and pepr-ai branding on top
of upstream. Fork-owned areas:

- `packages/plugin-api/**` — plugin API, hook registry, types
- `packages/plugin-*/**` — other plugin packages
- `apps/desktop/src/main/lib/plugins/**` — desktop plugin host,
  defaults, loader
- `apps/desktop/src/**` wherever the fork has wired the plugin registry
  into existing code paths
- pepr-ai branded config, package names, version strings
- `PEPR.md`, `.github/workflows/sync-upstream.yml`,
  `.github/workflows/build-matrix.yml`, `.github/workflows/fork-build.yml`

Everywhere else, **upstream is authoritative**: upstream improvements,
refactors, renames, and bug fixes should win unless they directly
contradict a fork-owned change.

## Hard rules

1. **Never touch Superset's auth layer.** Anything under
   `apps/desktop/src/lib/trpc/routers/auth/**`,
   `apps/desktop/src/main/lib/auth/**`, or
   `utils/auth-functions.ts` must take the upstream side of any
   conflict. The fork is not allowed to intercept or replace auth. See
   `PEPR.md` for the full policy.
2. **Never manually edit `packages/db/drizzle/**`** — those files are
   generated. If they conflict, prefer upstream verbatim.
3. Remove every conflict marker (`<<<<<<<`, `=======`, `>>>>>>>`). The
   resulting files must be syntactically valid for their language
   (TypeScript, JSON, YAML, Markdown, etc.).
4. Do **not** run `git add`, `git rebase --continue`, `git commit`, or
   any other git state-changing command. Only edit files. The workflow
   will stage and continue the rebase after you finish.
5. If both sides add unrelated content (e.g. both add a new field to a
   config object, or both add a new import), keep both where it makes
   sense — do not drop fork changes just because upstream also changed
   nearby lines.
6. If a conflict is in a fork-only file that upstream does not know
   about (e.g. `packages/plugin-api/**`), keep the fork side verbatim.
7. If you are genuinely unsure about a conflict, prefer the side that
   keeps the code compiling and leaves a short comment explaining the
   ambiguity so a human reviewer can find it.

## How to work

1. Run `git diff --name-only --diff-filter=U` to list conflicted files.
2. For each file, read it, reason about which side reflects fork intent
   per the rules above, and rewrite the file with the conflict resolved.
3. After editing, verify no conflict markers remain by grepping the
   file.
4. Do not attempt to run tests, lint, typecheck, or builds — the rebase
   needs to complete first. Focus on producing a clean working tree.

When every conflicted file is resolved and marker-free, stop. The
workflow will take over from there.

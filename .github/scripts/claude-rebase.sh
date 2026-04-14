#!/usr/bin/env bash
# claude-rebase.sh — rebase HEAD onto $TARGET_SHA, using Claude Code to
# auto-resolve any merge conflicts.
#
# Required environment:
#   TARGET_SHA               — commit to rebase onto
#   CLAUDE_CODE_OAUTH_TOKEN  — auth for the `claude` CLI (unless $CLAUDE_BIN
#                              is overridden to a test double that ignores it)
#
# Optional environment:
#   CLAUDE_BIN               — path to the claude CLI (default: "claude").
#                              Tests override this to a deterministic double.
#   REBASE_CONFLICT_PROMPT   — path to the prompt file (default:
#                              .github/prompts/rebase-conflicts.md).
#   REBASE_MAX_ITERS         — max Claude iterations before giving up
#                              (default: 40).
#
# Exit codes:
#   0  — rebase completed (either cleanly or via Claude resolution)
#   1  — unresolvable conflict, missing config, or Claude failure
set -uo pipefail

: "${TARGET_SHA:?TARGET_SHA must be set}"
CLAUDE_BIN="${CLAUDE_BIN:-claude}"
PROMPT_FILE="${REBASE_CONFLICT_PROMPT:-.github/prompts/rebase-conflicts.md}"
MAX_ITERS="${REBASE_MAX_ITERS:-40}"

log() { printf '[claude-rebase] %s\n' "$*"; }
warn() { printf '::warning::%s\n' "$*" >&2; }
err() { printf '::error::%s\n' "$*" >&2; }

rebase_in_progress() {
  [ -d .git/rebase-merge ] || [ -d .git/rebase-apply ]
}

conflicted_files() {
  git diff --name-only --diff-filter=U || true
}

has_conflict_markers() {
  local f="$1"
  [ -f "$f" ] && grep -Eq '^(<{7}|={7}|>{7})( |$)' "$f"
}

stage_resolutions() {
  local f
  for f in "$@"; do
    if [ -e "$f" ]; then
      git add -- "$f"
    else
      git rm -- "$f" || true
    fi
  done
}

# Start the rebase. If it lands cleanly, we're done.
if git rebase "$TARGET_SHA"; then
  log "Rebase completed cleanly."
  exit 0
fi

warn "Rebase hit conflicts — attempting Claude-assisted resolution."

if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ "$CLAUDE_BIN" = "claude" ]; then
  err "CLAUDE_CODE_OAUTH_TOKEN is not set; cannot auto-resolve conflicts."
  git rebase --abort || true
  exit 1
fi

if [ ! -f "$PROMPT_FILE" ]; then
  err "Missing prompt file: $PROMPT_FILE"
  git rebase --abort || true
  exit 1
fi

for i in $(seq 1 "$MAX_ITERS"); do
  mapfile -t conflicts < <(conflicted_files)

  if [ "${#conflicts[@]}" -eq 0 ]; then
    if rebase_in_progress; then
      # No conflicts but rebase didn't finish: likely an empty commit after
      # resolution. Try to continue; if that fails, skip it.
      if ! git -c core.editor=true rebase --continue; then
        if ! git -c core.editor=true rebase --skip; then
          err "rebase --continue and --skip both failed with no conflicts present"
          git rebase --abort || true
          exit 1
        fi
      fi
      if ! rebase_in_progress; then
        log "Rebase complete after Claude resolution."
        exit 0
      fi
      continue
    fi
    log "Rebase complete after Claude resolution."
    exit 0
  fi

  log "Iter $i: conflicted files:"
  printf '  %s\n' "${conflicts[@]}"

  if ! "$CLAUDE_BIN" -p "$(cat "$PROMPT_FILE")" \
      --model opus \
      --dangerously-skip-permissions; then
    err "claude invocation failed on iter $i"
    git rebase --abort || true
    exit 1
  fi

  remaining=()
  for f in "${conflicts[@]}"; do
    if has_conflict_markers "$f"; then
      remaining+=("$f")
    fi
  done
  if [ "${#remaining[@]}" -gt 0 ]; then
    err "Claude left conflict markers in: ${remaining[*]}"
    git rebase --abort || true
    exit 1
  fi

  stage_resolutions "${conflicts[@]}"

  if ! git -c core.editor=true rebase --continue; then
    if [ -z "$(conflicted_files)" ] && rebase_in_progress; then
      # Empty commit after resolution — skip it.
      if ! git -c core.editor=true rebase --skip; then
        err "rebase --skip failed after empty-commit resolution"
        git rebase --abort || true
        exit 1
      fi
    fi
  fi

  if ! rebase_in_progress; then
    log "Rebase complete after Claude resolution (iter $i)."
    exit 0
  fi
done

err "Rebase still unresolved after $MAX_ITERS Claude iterations."
git rebase --abort || true
exit 1

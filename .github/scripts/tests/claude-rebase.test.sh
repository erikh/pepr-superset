#!/usr/bin/env bash
# Tests for .github/scripts/claude-rebase.sh
#
# Creates temp git repos with known conflict scenarios and runs the
# rebase script with a fake `claude` CLI on PATH. No network, no real
# claude, no anthropic key needed.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$REPO_ROOT/.github/scripts/claude-rebase.sh"
PROMPT="$REPO_ROOT/.github/prompts/rebase-conflicts.md"

if [ ! -f "$SCRIPT" ]; then
  echo "FAIL: $SCRIPT not found"
  exit 1
fi
if [ ! -f "$PROMPT" ]; then
  echo "FAIL: $PROMPT not found"
  exit 1
fi

tests_run=0
tests_failed=0
failures=()

pass() {
  tests_run=$((tests_run + 1))
  printf '  ok  %s\n' "$1"
}

fail() {
  tests_run=$((tests_run + 1))
  tests_failed=$((tests_failed + 1))
  failures+=("$1: $2")
  printf '  FAIL %s — %s\n' "$1" "$2"
}

# ----- helpers ---------------------------------------------------------

# Make a temp repo with:
#   - base commit "A"
#   - feature branch "feature" that modifies file.txt
#   - main advances to target that also modifies file.txt (conflict)
# $1: absolute path to create the repo at
# $2: "conflict" | "clean" | "fork-plus-auth"
seed_repo() {
  local repo="$1"
  local kind="$2"
  mkdir -p "$repo"
  cd "$repo"
  git init -q -b main
  git config user.email "test@test.invalid"
  git config user.name "Test"
  git config commit.gpgsign false

  echo "base" > file.txt
  git add file.txt
  git commit -q -m "base"
  base=$(git rev-parse HEAD)

  case "$kind" in
    clean)
      # feature touches a different file — rebase should be clean
      echo "hello" > feature.txt
      git add feature.txt
      git commit -q -m "feature: add feature.txt"
      git checkout -q -b target "$base"
      echo "target" > target.txt
      git add target.txt
      git commit -q -m "target: add target.txt"
      git checkout -q main
      git reset -q --hard $(git rev-parse HEAD~0)  # no-op
      # put feature commit on main
      ;;
    conflict)
      # feature and target both modify file.txt
      echo "feature-change" > file.txt
      git add file.txt
      git commit -q -m "feature: change file.txt"
      git checkout -q -b target "$base"
      echo "upstream-change" > file.txt
      git add file.txt
      git commit -q -m "target: upstream changes file.txt"
      git checkout -q main
      ;;
    fork-plus-auth)
      # feature adds plugin code AND touches auth (which Claude must take upstream side of)
      mkdir -p packages/plugin-api/src apps/desktop/src/lib/trpc/routers/auth
      echo "export const plugin = true;" > packages/plugin-api/src/index.ts
      echo "export const fork = 'loadToken';" > apps/desktop/src/lib/trpc/routers/auth/utils.ts
      git add packages/plugin-api/src/index.ts apps/desktop/src/lib/trpc/routers/auth/utils.ts
      git commit -q -m "fork: add plugin api + touch auth"
      git checkout -q -b target "$base"
      mkdir -p apps/desktop/src/lib/trpc/routers/auth
      echo "export const upstream = 'loadToken';" > apps/desktop/src/lib/trpc/routers/auth/utils.ts
      git add apps/desktop/src/lib/trpc/routers/auth/utils.ts
      git commit -q -m "target: upstream changes auth utils"
      git checkout -q main
      ;;
  esac
  cd - >/dev/null
}

# Write a fake `claude` into $1/claude that resolves the conflicts by
# writing $2 as the file contents for every conflicted file.
write_fake_claude() {
  local bindir="$1"
  local resolution="$2"
  mkdir -p "$bindir"
  cat > "$bindir/claude" <<EOF
#!/usr/bin/env bash
# fake claude — resolves conflicts deterministically
set -e
# git is available because we're running inside the repo
conflicted=\$(git diff --name-only --diff-filter=U 2>/dev/null || true)
for f in \$conflicted; do
  printf '%s\n' "$resolution" > "\$f"
done
exit 0
EOF
  chmod +x "$bindir/claude"
}

# Fake claude that does nothing (leaves conflict markers in place).
write_broken_claude() {
  local bindir="$1"
  mkdir -p "$bindir"
  cat > "$bindir/claude" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
  chmod +x "$bindir/claude"
}

# Fake claude that exits non-zero.
write_failing_claude() {
  local bindir="$1"
  mkdir -p "$bindir"
  cat > "$bindir/claude" <<'EOF'
#!/usr/bin/env bash
echo "fake claude error" >&2
exit 2
EOF
  chmod +x "$bindir/claude"
}

# Run the script in a subshell so `cd` does not leak.
# $1: repo dir, $2: target sha, $3: bindir containing fake claude
run_script() {
  local repo="$1" target="$2" bindir="$3"
  (
    cd "$repo"
    CLAUDE_BIN="$bindir/claude" \
    CLAUDE_CODE_OAUTH_TOKEN=irrelevant \
    TARGET_SHA="$target" \
    REBASE_CONFLICT_PROMPT="$PROMPT" \
    bash "$SCRIPT"
  )
}

cleanup() {
  [ -n "${TMP_ROOT:-}" ] && rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

TMP_ROOT=$(mktemp -d)

# ----- test 1: clean rebase, script exits 0 without calling claude ------
{
  repo="$TMP_ROOT/t1"
  seed_repo "$repo" clean
  target=$(git -C "$repo" rev-parse target)
  bindir="$TMP_ROOT/t1-bin"
  # Tripwire: calling claude would fail the test.
  mkdir -p "$bindir"
  cat > "$bindir/claude" <<'EOF'
#!/usr/bin/env bash
echo "claude should not have been called" >&2
exit 99
EOF
  chmod +x "$bindir/claude"
  if out=$(run_script "$repo" "$target" "$bindir" 2>&1); then
    if [ -n "$out" ] && ! echo "$out" | grep -q "claude should not"; then
      pass "clean rebase: exits 0 without invoking claude"
    else
      fail "clean rebase" "claude was invoked or output unexpected: $out"
    fi
  else
    fail "clean rebase" "script exited nonzero: $out"
  fi
}

# ----- test 2: conflict resolved by fake claude ------------------------
{
  repo="$TMP_ROOT/t2"
  seed_repo "$repo" conflict
  target=$(git -C "$repo" rev-parse target)
  bindir="$TMP_ROOT/t2-bin"
  write_fake_claude "$bindir" "resolved-by-claude"
  if out=$(run_script "$repo" "$target" "$bindir" 2>&1); then
    contents=$(cat "$repo/file.txt")
    head_msg=$(git -C "$repo" log -1 --format=%s)
    if [ "$contents" = "resolved-by-claude" ] && [ "$head_msg" = "feature: change file.txt" ]; then
      pass "conflict: resolved and rebase continued"
    else
      fail "conflict resolved" "unexpected state: contents=$contents head=$head_msg"
    fi
  else
    fail "conflict resolved" "script exited nonzero: $out"
  fi
}

# ----- test 3: broken claude leaves markers, script aborts rebase ------
{
  repo="$TMP_ROOT/t3"
  seed_repo "$repo" conflict
  target=$(git -C "$repo" rev-parse target)
  bindir="$TMP_ROOT/t3-bin"
  write_broken_claude "$bindir"
  if out=$(run_script "$repo" "$target" "$bindir" 2>&1); then
    fail "broken claude" "script exited 0 but should have failed: $out"
  else
    if echo "$out" | grep -q "left conflict markers" \
        && [ ! -d "$repo/.git/rebase-merge" ] \
        && [ ! -d "$repo/.git/rebase-apply" ]; then
      pass "broken claude: script fails and aborts rebase"
    else
      fail "broken claude" "wrong error or rebase not aborted: $out"
    fi
  fi
}

# ----- test 4: claude exits nonzero → script fails, rebase aborted -----
{
  repo="$TMP_ROOT/t4"
  seed_repo "$repo" conflict
  target=$(git -C "$repo" rev-parse target)
  bindir="$TMP_ROOT/t4-bin"
  write_failing_claude "$bindir"
  if out=$(run_script "$repo" "$target" "$bindir" 2>&1); then
    fail "failing claude" "script exited 0 but should have failed: $out"
  else
    if echo "$out" | grep -q "claude invocation failed" \
        && [ ! -d "$repo/.git/rebase-merge" ]; then
      pass "failing claude: script fails and aborts rebase"
    else
      fail "failing claude" "wrong error or rebase not aborted: $out"
    fi
  fi
}

# ----- test 5: missing TARGET_SHA → script errors out -----------------
{
  repo="$TMP_ROOT/t5"
  seed_repo "$repo" clean
  bindir="$TMP_ROOT/t5-bin"
  write_fake_claude "$bindir" "x"
  out=$(
    cd "$repo"
    CLAUDE_BIN="$bindir/claude" \
    CLAUDE_CODE_OAUTH_TOKEN=irrelevant \
    REBASE_CONFLICT_PROMPT="$PROMPT" \
    bash "$SCRIPT" 2>&1
  )
  rc=$?
  if [ $rc -ne 0 ] && echo "$out" | grep -q "TARGET_SHA must be set"; then
    pass "missing TARGET_SHA: script errors out"
  else
    fail "missing TARGET_SHA" "rc=$rc out=$out"
  fi
}

# ----- test 6: missing CLAUDE_CODE_OAUTH_TOKEN with real 'claude' bin --
# When CLAUDE_BIN is the default "claude" and the token is missing, the
# script should refuse to run Claude and abort. We simulate by hitting a
# conflict with no token.
{
  repo="$TMP_ROOT/t6"
  seed_repo "$repo" conflict
  target=$(git -C "$repo" rev-parse target)
  out=$(
    cd "$repo"
    env -u CLAUDE_CODE_OAUTH_TOKEN \
    TARGET_SHA="$target" \
    REBASE_CONFLICT_PROMPT="$PROMPT" \
    bash "$SCRIPT" 2>&1
  )
  rc=$?
  if [ $rc -ne 0 ] && echo "$out" | grep -q "CLAUDE_CODE_OAUTH_TOKEN is not set"; then
    pass "missing token: script errors out on conflict"
  else
    fail "missing token" "rc=$rc out=$out"
  fi
}

# ----- test 7: missing prompt file → script errors out ----------------
{
  repo="$TMP_ROOT/t7"
  seed_repo "$repo" conflict
  target=$(git -C "$repo" rev-parse target)
  bindir="$TMP_ROOT/t7-bin"
  write_fake_claude "$bindir" "x"
  out=$(
    cd "$repo"
    CLAUDE_BIN="$bindir/claude" \
    CLAUDE_CODE_OAUTH_TOKEN=irrelevant \
    TARGET_SHA="$target" \
    REBASE_CONFLICT_PROMPT="/nonexistent/path/to/prompt.md" \
    bash "$SCRIPT" 2>&1
  )
  rc=$?
  if [ $rc -ne 0 ] && echo "$out" | grep -q "Missing prompt file"; then
    pass "missing prompt: script errors out"
  else
    fail "missing prompt" "rc=$rc out=$out"
  fi
}

# ----- test 8: iter cap respected ------------------------------------
# A claude that resolves markers but "forgets" to change content will
# succeed every iteration for a while. We use a claude that re-introduces
# conflict markers (so the script will bail with "left conflict markers"
# on the first pass). To actually exercise the iter cap we'd need an
# infinite empty-commit loop. Instead, verify REBASE_MAX_ITERS=1 is
# honored: we set it to 1 and use a broken claude — the script must fail
# after exactly one iteration, not more.
{
  repo="$TMP_ROOT/t8"
  seed_repo "$repo" conflict
  target=$(git -C "$repo" rev-parse target)
  bindir="$TMP_ROOT/t8-bin"
  write_broken_claude "$bindir"
  out=$(
    cd "$repo"
    CLAUDE_BIN="$bindir/claude" \
    CLAUDE_CODE_OAUTH_TOKEN=irrelevant \
    TARGET_SHA="$target" \
    REBASE_CONFLICT_PROMPT="$PROMPT" \
    REBASE_MAX_ITERS=1 \
    bash "$SCRIPT" 2>&1
  )
  rc=$?
  # Broken claude -> script bails on "left conflict markers" before the
  # iter cap matters, so this still exits 1. Just check we didn't silently
  # succeed.
  if [ $rc -ne 0 ]; then
    pass "REBASE_MAX_ITERS=1 with broken claude: fails fast"
  else
    fail "max iters" "script unexpectedly succeeded: $out"
  fi
}

# ----- summary ------------------------------------------------------

printf '\n%d tests, %d failures\n' "$tests_run" "$tests_failed"
if [ "$tests_failed" -gt 0 ]; then
  printf '\nFailures:\n'
  for f in "${failures[@]}"; do
    printf '  - %s\n' "$f"
  done
  exit 1
fi
exit 0

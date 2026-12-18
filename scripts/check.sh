#!/usr/bin/env bash
# The quick gate to run before a pull request, and the check the cloud Stop hook runs (.claude/hooks/on-stop.sh).
# It runs every check even after one fails, then prints one line per failure and exits 1 if any failed.
# It covers the cheap gates of `npm run preflight` plus the unit tests the branch affects. CI keeps the slow ones:
# size, tool cost, the site build, the full unit pass with coverage, the package job and the smokes.
#
# Usage: bash scripts/check.sh            compare with origin/main
#        CHECK_BASE=<ref> bash scripts/check.sh
# Logs go to artifacts/check/<name>.log.

set -uo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root" || exit 1

base_ref="${CHECK_BASE:-origin/main}"
log_folder="artifacts/check"
mkdir -p "$log_folder"
failures=()

ensure_base_ref() {
  if git rev-parse --verify --quiet "$base_ref^{commit}" >/dev/null; then
    return 0
  fi
  if [[ "$base_ref" == "origin/main" ]]; then
    git fetch --quiet --no-tags --depth=200 origin main:refs/remotes/origin/main >/dev/null 2>&1
  fi
  git rev-parse --verify --quiet "$base_ref^{commit}" >/dev/null
}

run_check() {
  local name="$1"
  shift
  local log_path="$log_folder/${name// /-}.log"
  local started_at=$SECONDS
  if "$@" >"$log_path" 2>&1; then
    echo "ok    $name ($((SECONDS - started_at))s)"
    return 0
  fi
  echo "FAIL  $name ($((SECONDS - started_at))s): $*"
  tail -n 20 "$log_path" | sed 's/^/      /'
  failures+=("$name: see $log_path, rerun with: $*")
}

changed_paths() {
  {
    git diff --name-only --no-renames "$merge_base"
    git ls-files --others --exclude-standard
  } | sort -u
}

# The MCP tests run build/mcp, so an old build would test old code. Rebuild whenever the branch changes code, tests or
# a build input (scripts/build-*.mjs, config/, package.json, vite.config.js):
# it takes seconds. grep reads all of its input: with pipefail, `grep -q` stopping early would fail through SIGPIPE.
library_build_needed() {
  changed_paths | grep -E '^(src|bin|packages|tests|scripts|config)/|^package(-lock)?\.json$|^vite\.config\.js$' >/dev/null
}

if [[ ! -d node_modules ]]; then
  echo "node_modules is missing. Run npm ci first." >&2
  exit 1
fi

if ! ensure_base_ref; then
  echo "The base ref $base_ref does not exist. Run git fetch origin main, or set CHECK_BASE to a ref that exists." >&2
  exit 1
fi

# Some gates diff the base against HEAD directly, so a base that moved on would count its new commits as this branch's.
# The merge base holds still. check-change-note.mjs reads commits only, so it sees an uncommitted file once it is committed.
find_merge_base() {
  git merge-base "$base_ref" HEAD 2>/dev/null && return 0
  # A shallow clone can hold the base tip without the fork point: fetch the rest of the history once and try again.
  if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
    git fetch --quiet --no-tags --unshallow origin >/dev/null 2>&1
    git merge-base "$base_ref" HEAD 2>/dev/null && return 0
  fi
  return 1
}

if ! merge_base="$(find_merge_base)"; then
  echo "No merge base between $base_ref and HEAD. Run git fetch --unshallow origin, or set CHECK_BASE to the commit this branch started from." >&2
  exit 1
fi

run_check "change note and protected files" node scripts/check-change-note.mjs --base "$merge_base"
run_check "names" node scripts/check-names.mjs
run_check "outside names" node scripts/check-outside-names.mjs --base "$merge_base"
run_check "large file growth" node scripts/check-large-file-growth.mjs --base "$merge_base"
run_check "tool schemas" node scripts/check-tool-schemas.mjs
run_check "guide fields" node scripts/guide-fields.mjs check
run_check "links" node scripts/check-links.mjs
run_check "package links" node scripts/check-package-links.mjs
if library_build_needed; then
  run_check "build library" npm run build:lib
fi
run_check "affected tests" node scripts/test-affected.mjs --base "$merge_base"

if (( ${#failures[@]} == 0 )); then
  echo "check.sh: every check passed in ${SECONDS}s."
  exit 0
fi

echo
echo "check.sh: ${#failures[@]} check(s) failed in ${SECONDS}s:"
for failure in "${failures[@]}"; do
  echo "  - $failure"
done
exit 1

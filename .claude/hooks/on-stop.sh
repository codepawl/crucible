#!/usr/bin/env bash
# Stop hook: in a cloud session, run scripts/check.sh before Claude may end its turn.
# Local sessions exit 0 at once, so a laptop or desktop never runs the tests on every stop.
# Exit 0 lets Claude stop. Exit 2 keeps Claude working and hands it the failures on stderr.
# After 3 failed attempts in one session it lets Claude stop and tells the person in a systemMessage that checks still fail.

if [[ "${CLAUDE_CODE_REMOTE:-}" != "true" ]]; then
  exit 0
fi

maximum_attempts=3
hook_input="$(cat)"
session_id="$(printf '%s' "$hook_input" | node -e '
  let text = "";
  process.stdin.on("data", chunk => { text += chunk; });
  process.stdin.on("end", () => {
    let id = "unknown";
    try { id = JSON.parse(text).session_id || id; } catch {}
    process.stdout.write(String(id).replace(/[^A-Za-z0-9_-]/g, "_"));
  });
' 2>/dev/null || echo unknown)"
counter_path="${TMPDIR:-/tmp}/crucible-stop-hook-${session_id}.count"

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if bash "$repository_root/scripts/check.sh" >&2; then
  rm -f "$counter_path"
  exit 0
fi

previous_attempts="$(cat "$counter_path" 2>/dev/null || echo 0)"
attempts=$((previous_attempts + 1))
echo "$attempts" >"$counter_path"
# The counter stays once it reaches the limit, so later stops in this session warn instead of blocking again.
# Only a passing check clears it.
if (( attempts >= maximum_attempts )); then
  printf '{"systemMessage": "scripts/check.sh still fails after %d attempts. Claude stopped without fixing it: read artifacts/check/ and fix the failures before you open the pull request."}\n' "$maximum_attempts"
  exit 0
fi

echo "scripts/check.sh failed (attempt $attempts of $maximum_attempts). Fix the failures listed above, then finish." >&2
exit 2

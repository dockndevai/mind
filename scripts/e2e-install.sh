#!/usr/bin/env bash
# End-to-end install test against a throwaway OpenClaw profile and a temp MIND home.
# Never touches ~/.openclaw or ~/mind-home. Requires `openclaw` on PATH and `pnpm build` done.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
PROFILE="mind-e2e-$$"
TMP="$(mktemp -d)"
HOME_DIR="$TMP/mind-home"
MIND=(node "$ROOT/apps/mind-cli/dist/main.js")
OC=(openclaw --profile "$PROFILE")

cleanup() {
  [[ "$PROFILE" == mind-e2e-* ]] || return 0
  rm -rf "$HOME/.openclaw-$PROFILE" "$TMP"
}
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok   %s\n' "$*"; }
agent_ids() { "${OC[@]}" agents list --json 2>/dev/null | node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).map((a) => a.id).join(" "))'; }

[[ -x "$ROOT/apps/mind-cli/dist/main.js" || -f "$ROOT/apps/mind-cli/dist/main.js" ]] || fail "run pnpm build first"
echo "profile=$PROFILE home=$HOME_DIR openclaw=$(openclaw --version)"

cat > "$TMP/answers.json" <<JSON
{ "persona": { "name": "Ada", "role": "e2e test persona" }, "mindHome": "$HOME_DIR", "channel": "none" }
JSON
BASELINE="$(agent_ids)"

# 1. Negative: a minimum above the installed version stops setup before any step.
set +e
MIND_TEST_MIN_OPENCLAW_VERSION=2099.1.1 "${MIND[@]}" setup --config "$TMP/answers.json" --profile "$PROFILE" >"$TMP/neg.out" 2>&1
neg=$?
set -e
[[ $neg -ne 0 ]] || fail "setup should stop when OpenClaw is older than the minimum"
grep -q 'older than the minimum 2099.1.1' "$TMP/neg.out" || fail "no upgrade instruction"
grep -q 'npm install -g openclaw@latest' "$TMP/neg.out" || fail "no install command"
[[ ! -e "$HOME_DIR" ]] || fail "setup created MIND home before stopping"
[[ "$(agent_ids)" == "$BASELINE" ]] || fail "setup changed agents before stopping"
pass "setup stops on an old OpenClaw before any step"

# 2. First setup.
"${MIND[@]}" setup --config "$TMP/answers.json" --profile "$PROFILE" | tee "$TMP/setup1.out"
[[ " $(agent_ids) " == *" ada "* ]] || fail "agent ada not listed"
for f in AGENTS.md SOUL.md IDENTITY.md USER.md MEMORY.md; do [[ -s "$HOME_DIR/agents/ada/$f" ]] || fail "missing $f"; done
[[ -f "$HOME_DIR/mind.config.json" && -d "$HOME_DIR/projects" && -d "$HOME_DIR/state" ]] || fail "MIND home layout"
pass "setup registered the agent and wrote the workspace"

# 3. Doctor.
"${MIND[@]}" doctor --home "$HOME_DIR" --profile "$PROFILE" || fail "doctor failed after setup"
pass "doctor passes"

# 4. A user edit survives a second setup, and the second setup applies nothing.
echo "my own soul" > "$HOME_DIR/agents/ada/SOUL.md"
"${MIND[@]}" setup --config "$TMP/answers.json" --profile "$PROFILE" | tee "$TMP/setup2.out"
[[ "$(cat "$HOME_DIR/agents/ada/SOUL.md")" == "my own soul" ]] || fail "SOUL.md edit was overwritten"
if grep -q '^  applied ' "$TMP/setup2.out"; then fail "second setup applied a step"; fi
pass "second setup applied nothing and kept the edit"

# 5. Uninstall removes the agent, keeps MIND home, leaves the rest of OpenClaw alone.
"${MIND[@]}" uninstall --home "$HOME_DIR" --profile "$PROFILE"
[[ " $(agent_ids) " != *" ada "* ]] || fail "agent ada still listed after uninstall"
[[ "$(agent_ids)" == "$BASELINE" ]] || fail "uninstall changed other agents"
[[ "$(cat "$HOME_DIR/agents/ada/SOUL.md")" == "my own soul" ]] || fail "uninstall lost the workspace"
if "${MIND[@]}" doctor --home "$HOME_DIR" --profile "$PROFILE" >/dev/null 2>&1; then fail "doctor should fail after uninstall"; fi
pass "uninstall removed the agent and kept MIND home"

printf '\nAll e2e checks passed.\n'

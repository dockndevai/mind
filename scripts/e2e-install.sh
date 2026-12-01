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
{ "persona": { "name": "Ada", "role": "e2e test persona" }, "mindHome": "$HOME_DIR", "channel": "none", "mcp": "claude-code" }
JSON
BASELINE="$(agent_ids)"

# Routing the persona through Claude Code needs a Claude Code login. CI has none, so there the
# model step must be blocked with a login instruction and everything else must still be applied.
if claude auth status 2>/dev/null | grep -q '"loggedIn": *true'; then CLAUDE=1; else CLAUDE=0; fi
echo "claude-code-logged-in=$CLAUDE"
run_setup() {
  set +e
  "${MIND[@]}" setup --config "$TMP/answers.json" --profile "$PROFILE" >"$1" 2>&1
  local code=$?
  set -e
  cat "$1"
  if [[ $CLAUDE == 1 ]]; then
    [[ $code -eq 0 ]] || fail "setup failed"
  else
    [[ $code -ne 0 ]] || fail "setup should report the blocked model step"
    [[ "$(grep -c '^  blocked' "$1")" == 1 ]] && grep -q '^  blocked Persona model through Claude Code' "$1" || fail "only the model step may be blocked"
    grep -q 'claude auth login' "$1" || fail "no Claude Code login instruction"
  fi
}
# MCP import reads the real ~/.claude.json. CI has none, so there it imports nothing.
if [[ -f "$HOME/.claude.json" ]] && node -e 'const c=require(process.argv[1]);process.exit(Object.keys(c.mcpServers||{}).length?0:1)' "$HOME/.claude.json"; then MCP=1; else MCP=0; fi
echo "claude-code-mcp-servers=$MCP"
mcp_names() { "${OC[@]}" config get mcp.servers 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const i=s.indexOf("{");console.log(i<0?"":Object.keys(JSON.parse(s.slice(i))).sort().join(" "))'; }
deny_of() { "${OC[@]}" config get "agents.entries.$1.tools.deny" 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const i=s.indexOf("[");console.log(i<0?"":JSON.parse(s.slice(i)).join(" "))'; }
model_of() { "${OC[@]}" config get "agents.entries.ada" 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const j=JSON.parse(s.slice(s.indexOf("{")));const m=j.model;console.log(m?m+" "+((j.models||{})[m]?.agentRuntime?.id??"none"):"none")'; }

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
run_setup "$TMP/setup1.out"
[[ " $(agent_ids) " == *" ada "* ]] || fail "agent ada not listed"
for f in AGENTS.md SOUL.md IDENTITY.md USER.md MEMORY.md; do [[ -s "$HOME_DIR/agents/ada/$f" ]] || fail "missing $f"; done
[[ -f "$HOME_DIR/mind.config.json" && -d "$HOME_DIR/projects" && -d "$HOME_DIR/state" ]] || fail "MIND home layout"
if [[ $CLAUDE == 1 ]]; then
  [[ "$(model_of)" == "anthropic/claude-sonnet-5-5 claude-cli" ]] || fail "persona not routed through Claude Code: $(model_of)"
fi
if [[ $MCP == 1 ]]; then
  names="$(mcp_names)"
  [[ " $names " == *" obsidian "* ]] || fail "obsidian MCP server not imported: $names"
  [[ " $names " != *" computer-use "* ]] || fail "computer-use should be skipped"
  for other in $BASELINE; do
    [[ " $(deny_of "$other") " == *" obsidian__* "* ]] || fail "MCP tools not hidden from $other"
  done
  grep -q SECRET "$HOME_DIR/mind.config.json" && fail "secret in mind.config.json"
  pass "MCP servers imported and hidden from other agents: $names"
fi
pass "setup registered the agent and wrote the workspace"

# 3. Doctor. The throwaway profile has no Gateway running, so the Gateway must be the only failure.
set +e
"${MIND[@]}" doctor --home "$HOME_DIR" --profile "$PROFILE" >"$TMP/doctor.out" 2>&1
doc=$?
set -e
cat "$TMP/doctor.out"
[[ $doc -ne 0 ]] || fail "doctor should fail while the Gateway is stopped"
expected="FAIL  Gateway"
[[ $CLAUDE == 1 ]] || expected="$(printf 'FAIL  Gateway\nFAIL  Persona model through Claude Code')"
[[ "$(grep '^FAIL' "$TMP/doctor.out")" == "$expected" ]] || fail "doctor failed on something unexpected"
grep -q "openclaw --profile $PROFILE gateway start" "$TMP/doctor.out" || fail "doctor gave no Gateway fix"
pass "doctor fails only on what this machine lacks"

# 4. A user edit survives a second setup, and the second setup applies nothing.
echo "my own soul" > "$HOME_DIR/agents/ada/SOUL.md"
run_setup "$TMP/setup2.out"
[[ "$(cat "$HOME_DIR/agents/ada/SOUL.md")" == "my own soul" ]] || fail "SOUL.md edit was overwritten"
if grep -q '^  applied ' "$TMP/setup2.out"; then fail "second setup applied a step"; fi
pass "second setup applied nothing and kept the edit"

# 5. Uninstall removes the agent, keeps MIND home, leaves the rest of OpenClaw alone.
"${MIND[@]}" uninstall --home "$HOME_DIR" --profile "$PROFILE"
[[ " $(agent_ids) " != *" ada "* ]] || fail "agent ada still listed after uninstall"
[[ "$(agent_ids)" == "$BASELINE" ]] || fail "uninstall changed other agents"
[[ "$(cat "$HOME_DIR/agents/ada/SOUL.md")" == "my own soul" ]] || fail "uninstall lost the workspace"
if "${MIND[@]}" doctor --home "$HOME_DIR" --profile "$PROFILE" >/dev/null 2>&1; then fail "doctor should fail after uninstall"; fi
[[ -z "$(mcp_names)" ]] || fail "MCP servers left after uninstall: $(mcp_names)"
for other in $BASELINE; do [[ -z "$(deny_of "$other")" ]] || fail "deny left on $other: $(deny_of "$other")"; done
pass "uninstall removed the agent and kept MIND home"

printf '\nAll e2e checks passed.\n'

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
    [[ "$(grep -c '^  blocked' "$1")" == 1 ]] && grep -q '^  blocked Orchestrator model through Claude Code' "$1" || fail "only the model step may be blocked"
    grep -q 'claude auth login' "$1" || fail "no Claude Code login instruction"
  fi
}
# MCP import reads the real ~/.claude.json. CI has none, so there it imports nothing.
if [[ -f "$HOME/.claude.json" ]] && node -e 'const c=require(process.argv[1]);process.exit(Object.keys(c.mcpServers||{}).length?0:1)' "$HOME/.claude.json"; then MCP=1; else MCP=0; fi
echo "claude-code-mcp-servers=$MCP"
mcp_names() { "${OC[@]}" config get mcp.servers 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const i=s.indexOf("{");console.log(i<0?"":Object.keys(JSON.parse(s.slice(i))).sort().join(" "))'; }
deny_of() { "${OC[@]}" config get "agents.entries.$1.tools.deny" 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const i=s.indexOf("[");console.log(i<0?"":JSON.parse(s.slice(i)).join(" "))'; }
model_of() { "${OC[@]}" config get "agents.entries.ada" 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const j=JSON.parse(s.slice(s.indexOf("{")));const m=j.model;console.log(m?m+" "+((j.models||{})[m]?.agentRuntime?.id??"none"):"none")'; }

# Plugin helpers. `inspect --runtime --json` loads the plugin in OpenClaw and lists what it registered.
plugin_ids() { "${OC[@]}" plugins list --json 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");console.log(JSON.parse(s.slice(s.indexOf("{"))).plugins.map((p)=>p.id).sort().join(" "))'; }
# Prints "<status> <enabled> <version> <tools>" for a plugin, or "missing".
plugin_state() {
  local out
  out="$("${OC[@]}" plugins inspect "$1" --runtime --json 2>/dev/null)" || { echo missing; return; }
  node -e 'const s=process.argv[1];const j=JSON.parse(s.slice(s.indexOf("{")));const p=j.plugin;console.log([p.status,p.enabled,p.packageVersion??p.version,j.tools.flatMap((t)=>t.names).sort().join(",")].join(" "))' "$out"
}
# One line per extension in the repository: "<id> <plugin_state it must have after setup>".
expected_extensions() {
  local manifest
  for manifest in "$ROOT"/extensions/*/openclaw.plugin.json; do
    node -e 'const m=require(process.argv[1]);const p=require(process.argv[2]);console.log(m.id+" loaded true "+p.version+" "+[...m.contracts.tools].sort().join(","))' "$manifest" "$(dirname "$manifest")/package.json"
  done
}
EXT=mind-core   # the extension the repair check breaks
plugin_config() { "${OC[@]}" config get "plugins.entries.$1.config.$2" 2>/dev/null | tail -1; }
BASE_PLUGINS="$(plugin_ids)"
EXPECTED_EXTENSIONS="$(expected_extensions)"
[[ -n "$EXPECTED_EXTENSIONS" ]] || fail "no extensions found under extensions/"

# The plugin SDK checks that need no install: the manifest is valid and the compiled entry exports what it declares.
for dir in "$ROOT"/extensions/*/; do
  "${OC[@]}" plugins validate --root "$dir" --entry ./dist/index.js >"$TMP/validate.out" 2>&1 || { cat "$TMP/validate.out"; fail "plugins validate failed for $dir"; }
done
pass "plugins validate accepts every extension"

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

# 2b. Every MIND extension is installed, enabled, loads, and registered its tools. Nothing else changed.
while read -r id expected; do
  [[ -n "$id" ]] || continue
  [[ "$(plugin_state "$id")" == "$expected" ]] || fail "$id should be '$expected' but is '$(plugin_state "$id")'"
done <<<"$EXPECTED_EXTENSIONS"
while read -r id _; do
  [[ -n "$id" ]] || continue
  [[ "$(plugin_config "$id" mindHome)" == "$HOME_DIR" ]] || fail "$id is not configured for $HOME_DIR: $(plugin_config "$id" mindHome)"
done <<<"$EXPECTED_EXTENSIONS"
[[ "$(plugin_config mind-execution mindCli)" == "$HOME_DIR/runtime/main.js" ]] || fail "mind-execution does not run the runtime in MIND home: $(plugin_config mind-execution mindCli)"
[[ "$(plugin_ids)" == "$(echo "$BASE_PLUGINS $(cut -d' ' -f1 <<<"$EXPECTED_EXTENSIONS" | paste -sd' ' -)" | tr ' ' '\n' | sort | paste -sd' ' -)" ]] || fail "setup changed plugins other than the MIND extensions: $(plugin_ids)"
DOCTOR="$("${OC[@]}" plugins doctor --json 2>/dev/null || true)"
node -e 'const j=JSON.parse(process.argv[1]);process.exit(j.ok&&j.pluginErrors.length===0?0:1)' "$DOCTOR" || fail "openclaw plugins doctor reports a plugin error: $(node -e 'const j=JSON.parse(process.argv[1]);console.log(JSON.stringify({...j,compatibility:j.compatibility.filter((c)=>c.severity!=="info")}).slice(0,4000))' "$DOCTOR")"
pass "MIND extensions installed, enabled, loaded, tools registered: $(cut -d' ' -f1 <<<"$EXPECTED_EXTENSIONS" | paste -sd' ' -)"

# 2d. The persona's exec allowlist is exactly what the policy service says, and the persona's notifier reaches the
# channel's owner. Policy is the source: `mind policy show` lists the patterns it would install.
allowlist_of() { "${OC[@]}" approvals get --json 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");const j=JSON.parse(s.slice(s.indexOf("{")));console.log(((j.file.agents[process.argv[1]]||{}).allowlist||[]).map((e)=>e.pattern).sort().join(" "))' "$1"; }
policy_patterns() { "${MIND[@]}" policy show --home "$HOME_DIR" | sed -n '/^OpenClaw exec allowlist/,/^Broader/p' | grep '^  [^ ]' | sed 's/^  //' | sort | paste -sd' ' -; }
[[ -n "$(policy_patterns)" ]] || fail "mind policy show listed no allowlist patterns"
[[ "$(allowlist_of ada)" == "$(policy_patterns)" ]] || fail "the persona's allowlist is not the policy's: $(allowlist_of ada) vs $(policy_patterns)"
pass "the persona's exec allowlist is exactly what the policy service lists ($(policy_patterns | wc -w | tr -d ' ') programs)"

# 2e. Messaging. The owner is read from the channel's allowlist in OpenClaw's config, and `--dry-run` makes OpenClaw print
# the outbound payload and deliver nothing. Telegram is bundled, so its dry run works on a fresh profile. WhatsApp is an
# external plugin that a fresh profile does not have, so there its dry run can only report that.
"${OC[@]}" config set channels.telegram.allowFrom '["123456789"]' --strict-json >/dev/null 2>&1 || fail "could not set the telegram allowlist on the throwaway profile"
"${MIND[@]}" notify test --channel telegram --dry-run --profile "$PROFILE" --home "$HOME_DIR" >"$TMP/notify-telegram.out" 2>&1 || { cat "$TMP/notify-telegram.out"; fail "mind notify test --dry-run failed"; }
cat "$TMP/notify-telegram.out"
grep -q '^Dry run: nothing was delivered' "$TMP/notify-telegram.out" || fail "notify test did not say it was a dry run"
grep -q 'Test from MIND' "$TMP/notify-telegram.out" || fail "notify test did not show the message"
grep -q '"dryRun": true' "$TMP/notify-telegram.out" && grep -q '"to": "telegram:123456789"' "$TMP/notify-telegram.out" || fail "the dry run payload does not address the owner from the channel's allowlist"
pass "a telegram dry run addressed the owner from the allowlist and delivered nothing"
"${OC[@]}" config set channels.whatsapp.allowFrom '["+15550100123"]' --strict-json >/dev/null 2>&1 || fail "could not set the whatsapp allowlist on the throwaway profile"
set +e
"${MIND[@]}" notify test --channel whatsapp --dry-run --profile "$PROFILE" --home "$HOME_DIR" >"$TMP/notify-whatsapp.out" 2>&1
wa=$?
set -e
if [[ $wa -eq 0 ]]; then
  grep -q '"to": "+15550100123"' "$TMP/notify-whatsapp.out" || fail "the whatsapp dry run payload does not address +15550100123: $(cat "$TMP/notify-whatsapp.out")"
  pass "a whatsapp dry run addressed +15550100123 and delivered nothing"
else
  grep -q 'Channel is unavailable: whatsapp' "$TMP/notify-whatsapp.out" || { cat "$TMP/notify-whatsapp.out"; fail "the whatsapp dry run failed for a reason other than the plugin being absent"; }
  echo "skip whatsapp dry run: the WhatsApp plugin is not installed on a fresh profile (OpenClaw: Channel is unavailable: whatsapp)"
fi

# 2g. The runtime in MIND home is a self-contained copy of the CLI: it runs from another directory with no node_modules,
# and a stub job started from it finishes and records the orchestrator that started it.
RUNTIME="$HOME_DIR/runtime/main.js"
[[ -s "$RUNTIME" && -s "$HOME_DIR/runtime/templates/roles/planner.md" && -s "$HOME_DIR/runtime/mind-runtime.json" ]] || fail "the runtime is not installed in $HOME_DIR/runtime"
mkdir -p "$TMP/jobrepo" && git -C "$TMP/jobrepo" init -q -b main && git -C "$TMP/jobrepo" -c user.name=e2e -c user.email=e2e@example.com commit -q --allow-empty -m init
JOB_OUT="$(cd "$TMP" && MIND_NOTIFY_FILE="$TMP/notices.jsonl" node "$RUNTIME" job new --repo "$TMP/jobrepo" --title "e2e" --project e2e --runner stub --orchestrator ada --home "$HOME_DIR")"
JOB_ID="$(sed -n 's/^Created job \([^ ]*\) .*/\1/p' <<<"$JOB_OUT")"
(cd "$TMP" && MIND_NOTIFY_FILE="$TMP/notices.jsonl" node "$RUNTIME" job run "$JOB_ID" --home "$HOME_DIR") >/dev/null
[[ "$(node -p 'const j=require(process.argv[1]);j.phase+" "+j.orchestrator' "$HOME_DIR/state/jobs/$JOB_ID/job.json")" == "done ada" ]] || fail "the runtime did not run the job to done as ada"
grep -q 'is done' "$TMP/notices.jsonl" || fail "the job's done notice was not handed to the notifier"
pass "the runtime in MIND home ran a job from another directory, and the job recorded its orchestrator"

# 2h. A second orchestrator: its own agent, workspace, tools and allowlist. Removing it undoes exactly that.
cat > "$TMP/bruce.json" <<JSON
{ "name": "Bruce", "role": "e2e second orchestrator", "channel": "none" }
JSON
set +e
"${MIND[@]}" orchestrator add --answers "$TMP/bruce.json" --profile "$PROFILE" --home "$HOME_DIR" >"$TMP/add.out" 2>&1
add=$?
set -e
cat "$TMP/add.out"
if [[ $CLAUDE == 1 ]]; then [[ $add -eq 0 ]] || fail "orchestrator add failed"; else [[ $(grep -c '^  blocked' "$TMP/add.out") == 1 ]] && grep -q 'claude auth login' "$TMP/add.out" || fail "only the model step may be blocked when adding"; fi
[[ " $(agent_ids) " == *" ada "* && " $(agent_ids) " == *" bruce "* ]] || fail "agents ada and bruce are not both listed: $(agent_ids)"
for f in AGENTS.md SOUL.md IDENTITY.md; do [[ -s "$HOME_DIR/agents/bruce/$f" ]] || fail "missing bruce's $f"; done
grep -q 'e2e second orchestrator' "$HOME_DIR/agents/bruce/AGENTS.md" || fail "bruce's role is not in its instructions"
[[ "$("${MIND[@]}" orchestrator list --home "$HOME_DIR" | grep -c '^[a-z]')" == 2 ]] || fail "orchestrator list does not show two orchestrators"
node -e 'const c=require(process.argv[1]);process.exit(c.orchestrators.map((o)=>o.id).join()==="ada,bruce"?0:1)' "$HOME_DIR/mind.config.json" || fail "mind.config.json does not list ada and bruce"
"${MIND[@]}" orchestrator remove bruce --profile "$PROFILE" --home "$HOME_DIR" >"$TMP/remove.out" 2>&1 || { cat "$TMP/remove.out"; fail "orchestrator remove failed"; }
[[ "$(agent_ids)" == *ada* && " $(agent_ids) " != *" bruce "* ]] || fail "remove did not take bruce's agent and only bruce's: $(agent_ids)"
[[ -s "$HOME_DIR/agents/bruce/SOUL.md" ]] || fail "remove lost bruce's workspace"
pass "a second orchestrator was added with its own agent and workspace, and removed without touching ada"

# 2f. The watcher as a user service (launchd on macOS, systemd on Linux) is written under a temp HOME and never started.
HOME="$TMP/fake-home" XDG_CONFIG_HOME="" "${MIND[@]}" watch --install-service --home "$HOME_DIR" >"$TMP/service.out" 2>&1 || { cat "$TMP/service.out"; fail "watch --install-service failed"; }
if [[ "$(uname -s)" == "Darwin" ]]; then
  UNIT="$TMP/fake-home/Library/LaunchAgents/ai.mind.watcher.plist"
  [[ -s "$UNIT" ]] && grep -q "<string>$HOME_DIR</string>" "$UNIT" && grep -q "<string>$HOME_DIR/runtime/main.js</string>" "$UNIT" || fail "the plist does not run the runtime in MIND home against $HOME_DIR"
  grep -q "launchctl bootstrap gui/$(id -u) $UNIT" "$TMP/service.out" || fail "no launchctl bootstrap instruction"
else
  UNIT="$TMP/fake-home/.config/systemd/user/mind-watcher.service"
  [[ -s "$UNIT" ]] && grep -q "^ExecStart=.*$HOME_DIR/runtime/main.js watch --home $HOME_DIR\$" "$UNIT" || fail "the unit does not run the runtime in MIND home against $HOME_DIR"
  grep -q "systemctl --user enable --now mind-watcher.service" "$TMP/service.out" || fail "no systemctl enable instruction"
fi
pass "the watcher's user service runs the runtime in MIND home; it was written to $UNIT and not started"

# 2c. With a Claude Code login the persona can run a real turn, so the tools are exercised end to end. In one turn it
# calls mind_status (the answer carries the MIND version setup wrote), then mind_learn and mind_lessons (the lesson must
# land in the temp MIND home's state/lessons.json). Skipped without a login.
if [[ $CLAUDE == 1 ]]; then
  MIND_VERSION_WRITTEN="$(node -p 'require(process.argv[1]).mindVersion' "$HOME_DIR/mind.config.json")"
  LESSON="Always run pnpm check before opening a PR (e2e $$)"
  "${OC[@]}" agent --local --agent ada --json --timeout 240 \
    --message "Do these in order, one tool call each. 1. Call mind_status. 2. Call mind_learn with the text: $LESSON 3. Call mind_lessons. Then reply with only the mindVersion from step 1 and the lesson texts from step 3." \
    >"$TMP/turn.json" 2>"$TMP/turn.err" || { tail -5 "$TMP/turn.err"; fail "agent turn failed"; }
  node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const t=j.meta.toolSummary;
    for(const n of ["mind_status","mind_learn","mind_lessons"]) if(!t.tools.includes("mcp__openclaw__"+n)){console.error("not called: "+n+" "+JSON.stringify(t));process.exit(1)}
    if(t.failures!==0){console.error(JSON.stringify(t));process.exit(1)}
    if(!j.payloads.map((p)=>p.text).join(" ").includes(process.argv[2])){console.error(JSON.stringify(j.payloads));process.exit(2)}' "$TMP/turn.json" "$MIND_VERSION_WRITTEN" \
    || fail "the persona did not call mind_status, mind_learn and mind_lessons and report version $MIND_VERSION_WRITTEN"
  node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(l.some((x)=>x.text===process.argv[2])?0:1)' "$HOME_DIR/state/lessons.json" "$LESSON" \
    || fail "the lesson did not land in $HOME_DIR/state/lessons.json: $(cat "$HOME_DIR/state/lessons.json" 2>&1)"
  pass "a real persona turn called mind_status, mind_learn and mind_lessons; the lesson is in state/lessons.json"

  # The user answers a policy approval in chat. The persona must turn "approve <id>" into mind_approval_answer, and the
  # answer must land in state/approvals. `authorize` files the request; the throwaway home has no chat channel, so
  # nothing is sent.
  "${MIND[@]}" policy authorize "curl https://example.com" --role persona --cwd "$TMP" --home "$HOME_DIR" >"$TMP/authorize.out" 2>&1 || [[ $? -eq 3 ]] || fail "policy authorize failed: $(cat "$TMP/authorize.out")"
  AP="$(sed -n 's/^Waiting for you: \(ap_[0-9a-f]*\)\..*/\1/p' "$TMP/authorize.out")"
  [[ -n "$AP" ]] || fail "policy authorize did not file a request: $(cat "$TMP/authorize.out")"
  "${OC[@]}" agent --local --agent ada --json --timeout 240 \
    --message "approve $AP" \
    >"$TMP/turn2.json" 2>"$TMP/turn2.err" || { tail -5 "$TMP/turn2.err"; fail "second agent turn failed"; }
  node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const t=j.meta.toolSummary;
    if(!t.tools.includes("mcp__openclaw__mind_approval_answer")){console.error("not called: "+JSON.stringify(t));process.exit(1)}
    if(t.failures!==0){console.error(JSON.stringify(t));process.exit(1)}' "$TMP/turn2.json" || fail "the persona did not call mind_approval_answer for 'approve $AP'"
  node -e 'const a=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(a.status==="approved"?0:1)' "$HOME_DIR/state/approvals/$AP.json" \
    || fail "the approval is not approved in state/approvals: $(cat "$HOME_DIR/state/approvals/$AP.json" 2>&1)"
  grep -q '"actor":"user via persona"' "$HOME_DIR/state/audit.jsonl" || fail "the audit trail does not record the persona relaying the user's answer"
  pass "the user's 'approve $AP' reached the policy service through the persona and mind_approval_answer"
else
  echo "skip a real persona turn: Claude Code is not logged in; plugin inspect proves the tools are registered"
fi

# 3. Doctor. The throwaway profile has no Gateway running, so the Gateway must be the only failure.
set +e
"${MIND[@]}" doctor --home "$HOME_DIR" --profile "$PROFILE" >"$TMP/doctor.out" 2>&1
doc=$?
set -e
cat "$TMP/doctor.out"
[[ $doc -ne 0 ]] || fail "doctor should fail while the Gateway is stopped"
expected="FAIL  Gateway"
[[ $CLAUDE == 1 ]] || expected="$(printf 'FAIL  Gateway\nFAIL  Orchestrator model through Claude Code')"
[[ "$(grep '^FAIL' "$TMP/doctor.out")" == "$expected" ]] || fail "doctor failed on something unexpected"
grep -q "openclaw --profile $PROFILE gateway start" "$TMP/doctor.out" || fail "doctor gave no Gateway fix"
grep -q '^ok    MIND extensions in OpenClaw' "$TMP/doctor.out" || fail "doctor does not report the extensions as healthy"
pass "doctor fails only on what this machine lacks"

# 3b. A plugin that fails to load makes doctor fail with the fix, and setup repairs it.
EXT_DIR="$("${OC[@]}" plugins inspect "$EXT" --json 2>/dev/null | node -e 'const s=require("fs").readFileSync(0,"utf8");console.log(JSON.parse(s.slice(s.indexOf("{"))).plugin.rootDir)')"
[[ -f "$EXT_DIR/dist/index.js" && "$EXT_DIR" == "$HOME/.openclaw-$PROFILE/"* ]] || fail "unexpected install dir for $EXT: $EXT_DIR"
echo 'throw new Error("e2e: broken extension");' > "$EXT_DIR/dist/index.js"
set +e
"${MIND[@]}" doctor --home "$HOME_DIR" --profile "$PROFILE" >"$TMP/doctor-broken.out" 2>&1
broken=$?
set -e
[[ $broken -ne 0 ]] || fail "doctor should fail when $EXT does not load"
grep -q '^FAIL  MIND extensions in OpenClaw' "$TMP/doctor-broken.out" || fail "doctor did not name the extension step"
grep -q 'e2e: broken extension' "$TMP/doctor-broken.out" || fail "doctor did not show the load error"
grep -q "openclaw plugins inspect $EXT --runtime" "$TMP/doctor-broken.out" || fail "doctor gave no fix for the broken extension"
pass "doctor fails on an extension that does not load, with the error and the fix"
run_setup "$TMP/setup-repair.out"
grep -q '^  applied MIND extensions in OpenClaw' "$TMP/setup-repair.out" || fail "setup did not repair the extension"
[[ "$(plugin_state "$EXT")" == "$(grep "^$EXT " <<<"$EXPECTED_EXTENSIONS" | cut -d' ' -f2-)" ]] || fail "$EXT is not healthy after repair: $(plugin_state "$EXT")"
pass "setup reinstalled the broken extension"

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
while read -r id _; do [[ "$(plugin_state "$id")" == missing ]] || fail "$id still installed after uninstall: $(plugin_state "$id")"; done <<<"$EXPECTED_EXTENSIONS"
[[ "$(plugin_ids)" == "$BASE_PLUGINS" ]] || fail "uninstall changed the plugin list: $(plugin_ids)"
"${OC[@]}" config validate >/dev/null 2>&1 || fail "OpenClaw config no longer validates after uninstall"
"${OC[@]}" plugins doctor --json 2>/dev/null | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.exit(j.ok?0:1)' || fail "openclaw plugins doctor fails after uninstall"
pass "uninstall removed the agent and the extension, kept MIND home, and OpenClaw still validates"

printf '\nAll e2e checks passed.\n'

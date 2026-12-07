#!/usr/bin/env bash
# Dry run of the job harness with the stub runner against a throwaway git repo and a temp MIND home.
# Runs three jobs in one project (the second and third queue), one with a helper, one whose plan is rejected once,
# one plan-first that is held and then approved, and watches the office's mind source while they run.
# Every message MIND would send the user goes to a file through the fake notifier (MIND_NOTIFY_FILE), and the script
# asserts exactly what was said and when, and that the watcher repeats none of it.
# Never touches ~/mind-home or ~/.openclaw, and sends no message to anyone. Requires `pnpm build` done.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
TMP="$(mktemp -d)"
HOME_DIR="$TMP/mind-home"
REPO="$TMP/repo"
MIND=(node "$ROOT/apps/mind-cli/dist/main.js")
OFFICE_PID=""

cleanup() {
  [[ -z "$OFFICE_PID" ]] || { kill "$OFFICE_PID" 2>/dev/null || true; wait "$OFFICE_PID" 2>/dev/null || true; }
  [[ -z "${CURL_PID:-}" ]] || { kill "$CURL_PID" 2>/dev/null || true; wait "$CURL_PID" 2>/dev/null || true; }
  rm -rf "$TMP"
}
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok   %s\n' "$*"; }
[[ -f "$ROOT/apps/mind-cli/dist/main.js" ]] || fail "run pnpm build first"

# The fake notifier: messages are appended to this file instead of being sent anywhere.
export MIND_NOTIFY_FILE="$TMP/notifications.jsonl"
sent() { node -e 'const f=process.argv[1],fs=require("fs");console.log(JSON.stringify(fs.existsSync(f)?fs.readFileSync(f,"utf8").trim().split("\n").filter(Boolean).map((l)=>JSON.parse(l).text):[]))' "$MIND_NOTIFY_FILE"; }
sent_count() { node -e 'console.log(JSON.parse(process.argv[1]).length)' "$(sent)"; }
sent_at() { node -e 'console.log(JSON.parse(process.argv[1])[Number(process.argv[2])] ?? "")' "$(sent)" "$1"; }

# mind <args...>: run the CLI, echo its output indented, and leave the exit code in $RC.
RC=0
mind() { local out; set +e; out="$("${MIND[@]}" "$@" --home "$HOME_DIR" 2>&1)"; RC=$?; set -e; printf '%s\n' "$out" | sed 's/^/     /'; LAST="$out"; }
expect_rc() { [[ "$RC" == "$1" ]] || fail "$2: expected exit code $1, got $RC"; }
# field <job id> <js expression over job>
field() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(eval(process.argv[2]))' "$HOME_DIR/state/jobs/$1/job.json" "$2"; }
expect_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$2', got '$1'"; pass "$3"; }
has_file() { [[ -s "$HOME_DIR/state/jobs/$1/$2" ]] || fail "job $1 should have a non-empty $2"; }
job_id() { sed -n 's/^Created job \([^ ]*\) .*/\1/p' <<<"$LAST"; }
stub() { printf '%s' "$2" > "$HOME_DIR/state/jobs/$1/stub.json"; }
# wait_phase <job id> <phase> [seconds]: a detached runner the CLI started finishes on its own; wait for it.
wait_phase() { local i; for i in $(seq 1 $(( ${3:-20} * 5 ))); do [[ "$(field "$1" j.phase)" == "$2" ]] && return 0; sleep 0.2; done; fail "job $1 did not reach $2 (is in $(field "$1" j.phase))"; }

# A throwaway repository with one commit.
mkdir -p "$REPO" && cd "$REPO"
git init -q -b main
git config user.name dry-run && git config user.email dry-run@example.com
printf 'export const greet = () => "hi";\n' > greet.ts
git add . && git commit -q -m "init"
cd "$ROOT"
echo "repo=$REPO home=$HOME_DIR"

# ---- the office's mind source, watched while the jobs run -------------------------------------------------------------
mkdir -p "$HOME_DIR"
# Jobs work in the project's own checkout by default. This run checks the worktree flow (a branch per agent), which
# remote workers use, so the project asks for it.
mkdir -p "$HOME_DIR/projects/dry" && printf '{"workMode":"worktree"}' > "$HOME_DIR/projects/dry/project.json"
# Milestone notices, the timed reports (morning, evening summary, nightly learning) and the machine checks have their own
# tests, and the machine checks read the real Gateway. Here the user hears only of parks and ends, whatever the hour and
# whatever the machine, so each message can be counted.
QUIET='"notify":{"progress":"quiet"},"ops":{"reportHour":null,"checkEveryMinutes":null},"learning":{"enabled":false}'
printf '{%s,"budgets":{"dailySummaryHour":null}}' "$QUIET" > "$HOME_DIR/harness.json"
"${MIND[@]}" office --source mind --no-openclaw --port 0 --home "$HOME_DIR" > "$TMP/office.log" 2>&1 &
OFFICE_PID=$!
for _ in $(seq 1 50); do URL="$(sed -n 's/.* at \(http:\/\/[^ ]*\)$/\1/p' "$TMP/office.log" | head -1)"; [[ -z "$URL" ]] || break; sleep 0.1; done
[[ -n "${URL:-}" ]] || fail "the office did not start: $(cat "$TMP/office.log")"
curl -sN "$URL/events" > "$TMP/events.txt" &
CURL_PID=$!
pass "office started at $URL"

# ---- three jobs in one project: the first runs, the others queue ------------------------------------------------------
mind job new --repo "$REPO" --title "Add a greeting helper" --project dry --runner stub; A="$(job_id)"
mind job new --repo "$REPO" --title "Rework the parser" --project dry --runner stub; B="$(job_id)"
mind job new --repo "$REPO" --title "Careful change" --project dry --runner stub --plan-first; C="$(job_id)"
expect_eq "$(field "$A" j.phase)" plan "first job starts in plan"
expect_eq "$(field "$B" j.phase)" queued "second job queues"
expect_eq "$(field "$C" j.phase)" queued "third job queues"

# ---- job A: a helper that feeds the builder ---------------------------------------------------------------------------
stub "$A" '{"helpers":[{"id":"scout","skills":["research"],"feeds":"builder"},{"id":"scribe","skills":["docs"]}],"delayMs":2200}'
mind job run "$A"; expect_rc 0 "run A"
expect_eq "$(field "$A" j.phase)" done "job A ends in done"
expect_eq "$(field "$A" 'j.history.map(h=>h.from+">"+h.to).join(" ")')" "intake>plan plan>plan_review plan_review>build build>review review>done" "job A transitions"
for f in plan.md plan-review.md review.md notes.md helpers/hire-scout.md helpers/hire-scribe.md a2a/team.json agents/planner.prompt.md agents/builder.prompt.md agents/hire-scout.prompt.md; do has_file "$A" "$f"; done
pass "job A has every deliverable and prompt"
SCOUT_END="$(field "$A" 'j.agents.find(a=>a.id==="hire-scout").endedAt')"
BUILDER_START="$(field "$A" 'j.agents.find(a=>a.id==="builder").startedAt')"
[[ "$SCOUT_END" < "$BUILDER_START" || "$SCOUT_END" == "$BUILDER_START" ]] || fail "the feeding helper must end before the builder starts ($SCOUT_END vs $BUILDER_START)"
pass "feeds=builder helper finished before the builder started"
grep -q '## hire-scout' "$HOME_DIR/state/jobs/$A/agents/builder.prompt.md" || fail "the builder prompt should carry the scout's notes"
pass "builder prompt carries the helper's notes"
git -C "$REPO" log --format=%s "$(field "$A" j.baseRef)..mind/$A/builder" | grep -q "^stub: Add a greeting helper" || fail "builder branch should have the stub commit"
pass "builder branch has a commit beyond the base"
expect_eq "$(field "$B" j.phase)" plan "second job was promoted when the first ended"
expect_eq "$(sent_count)" 1 "job A produced exactly one message: it was done, nothing for its phases or its helpers"
expect_eq "$(sent_at 0)" "$(printf '✅ "Add a greeting helper" is done.\nThe reviewer passed it.\nNot pushed. Branch: mind/%s/builder' "$A")" "the done message names the outcome and the branch"
expect_eq "$(field "$C" j.phase)" queued "third job still waits"

# ---- job B: the plan is rejected once ---------------------------------------------------------------------------------
stub "$B" '{"planReviewVerdicts":["fail","pass"],"usage":{"costUsd":0.1,"inputTokens":1000,"outputTokens":100}}'
mind job run "$B"; expect_rc 0 "run B"
expect_eq "$(field "$B" j.phase)" done "job B ends in done"
expect_eq "$(field "$B" 'j.history.map(h=>h.from+">"+h.to).join(" ")')" "intake>queued queued>plan plan>plan_review plan_review>plan plan>plan_review plan_review>build build>review review>done" "job B transitions include the rejected plan"
expect_eq "$(field "$B" j.planRounds)" 2 "job B had two plan reviews"
has_file "$B" plan-review.round1.md; has_file "$B" plan.round1.md
grep -q 'acceptance criteria are not testable' "$HOME_DIR/state/jobs/$B/agents/planner.prompt.md" || fail "the second planner prompt should carry the critique"
pass "the critique reached the planner"
expect_eq "$(sent_count)" 2 "job B added one message, none for its rejected plan"
expect_eq "$(sent_at 1)" "$(printf '✅ "Rework the parser" is done.\nThe reviewer passed it. Cost $0.60.\nNot pushed. Branch: mind/%s/builder' "$B")" "the done message carries the job's cost, summed over every attempt"
mind job status "$B"; grep -q 'cost \$0.60 so far (6.0k in, 600 out)' <<<"$LAST" || fail "job status should show the summed cost and tokens"
pass "mind job status shows what job B cost"

# ---- job C: plan-first, held, then approved ---------------------------------------------------------------------------
mind job run "$C"; expect_rc 3 "run C parks for the user"
expect_eq "$(field "$C" j.phase)" need_human "job C is held"
expect_eq "$(field "$C" j.park.kind)" plan_hold "job C is held as a plan hold"
grep -q 'mind job answer' <<<"$LAST" || fail "the CLI should say how to answer"
expect_eq "$(sent_count)" 3 "the plan-first hold produced one message"
# The middle line is the estimate from past jobs, whose time depends on how fast this run went.
expect_eq "$(sent_at 2 | head -n 1)" '⏸ The plan for "Careful change" passed review.' "the hold message says the plan passed review"
grep -q '^Nothing.s built yet. Jobs like it take .* and \$0.60 (from 2 past jobs).$' <<<"$(sent_at 2)" || fail "the hold message should carry the estimate from past jobs: $(sent_at 2)"
expect_eq "$(sent_at 2 | tail -n 1)" "Build it? Reply \"approve $C\", or tell me what to change." "the hold message asks to build or change, and how to reply"
mind watch --once; expect_rc 0 "watch while C is held"
expect_eq "$(sent_count)" 3 "the watcher does not repeat what the job runner already said"
sleep 2.5   # long enough for the office to show who the held job is waiting on
mind job answer "$C" "lgtm"; expect_rc 0 "answer C"
mind job run "$C"; expect_rc 0 "run C after approval"
expect_eq "$(field "$C" j.phase)" done "job C ends in done after approval"
expect_eq "$(field "$C" 'j.history.map(h=>h.from+">"+h.to).join(" ")')" "intake>queued queued>plan plan>plan_review plan_review>need_human need_human>queued queued>build build>review review>done" "job C transitions"
expect_eq "$(sent_count)" 4 "job C's approval and completion produced one more message"
expect_eq "$(sent_at 3)" "$(printf '✅ "Careful change" is done.\nThe reviewer passed it.\nNot pushed. Branch: mind/%s/builder' "$C")" "the done message follows the approval"

# ---- a question from an agent, answered in chat ---------------------------------------------------------------------
mind job new --repo "$REPO" --title "Pick a style" --project dry --runner stub; D="$(job_id)"
stub "$D" '{"behavior":{"builder":{"ask":"Formal or casual?"}}}'
mind job run "$D"; expect_rc 3 "run D parks on the builder's question"
expect_eq "$(sent_count)" 5 "the question produced one message"
expect_eq "$(sent_at 4)" "$(printf '⏸ The builder on "Pick a style" has a question:\nFormal or casual?\nJust reply, or "answer %s <your answer>".' "$D")" "the question message ends on the question and how to answer"
mind job answer "$D" "casual"; expect_rc 0 "answer D"
grep -q casual "$HOME_DIR/state/jobs/$D/a2a/inbox/builder.jsonl" || fail "the user's answer should reach the builder through the bus"
pass "the reply reached the job that asked"
mind job run "$D"; expect_rc 0 "run D after the answer"
expect_eq "$(sent_count)" 6 "job D's completion produced one more message"

# ---- the registry, a cancelled job, a policy approval, a test message ------------------------------------------------
mind project add dry --repo "$REPO" --max-active 1; expect_rc 0 "project add"
mind projects; grep -q "^dry  0/1 running" <<<"$LAST" || fail "projects should show the registered project idle"
mind job new --repo "$REPO" --title "Changed my mind"; E="$(job_id)"
expect_eq "$(field "$E" j.project)" dry "a job in a registered repository belongs to its project without --project"
expect_eq "$(field "$E" j.phase)" plan "the registry's limit of one job leaves a free slot once the others ended"
mind job cancel "$E"; expect_rc 0 "cancel E"
expect_eq "$(sent_count)" 7 "cancelling produced one message"
expect_eq "$(sent_at 6)" "$(printf '"Changed my mind" is cancelled.\nIts branches and files are kept.')" "the cancelled message"
mind policy authorize "curl https://example.com" --role persona --cwd "$REPO" --job "$A"; expect_rc 3 "authorize asks about curl"
AP="$(sed -n 's/^Waiting for you: \(ap_[0-9a-f]*\)\..*/\1/p' <<<"$LAST")"
[[ -n "$AP" ]] || fail "authorize should file a request"
expect_eq "$(sent_count)" 8 "the approval request produced one message"
expect_eq "$(sent_at 7 | tail -n 1)" "Reply \"approve $AP\" or \"deny $AP\"." "the approval message ends on the question and both answers"
mind watch --once; expect_rc 0 "watch with an approval waiting"
expect_eq "$(sent_count)" 8 "the watcher does not repeat the approval"
mind approve "$AP"; expect_rc 0 "approve"
mind watch --once
expect_eq "$(sent_count)" 8 "answering an approval says nothing more"
mind audit --job "$A"; grep -q "approve\|allow" <<<"$LAST" || fail "the answer should be in the audit trail"
mind notify test; expect_rc 0 "notify test"
expect_eq "$(sent_count)" 9 "notify test sends one test message"
expect_eq "$(sent_at 8)" "Test from MIND. If you can read this, job updates will reach you here. No need to reply." "the test message"

# ---- the watcher as a user service: written, not started ---------------------------------------------------------------
FAKE_HOME="$TMP/fake-home"
HOME="$FAKE_HOME" XDG_CONFIG_HOME="" "${MIND[@]}" watch --install-service --home "$HOME_DIR" > "$TMP/service.out" 2>&1 || fail "watch --install-service failed: $(cat "$TMP/service.out")"
if [[ "$(uname -s)" == "Darwin" ]]; then
  UNIT="$FAKE_HOME/Library/LaunchAgents/ai.mind.watcher.plist"
  [[ -s "$UNIT" ]] || fail "the plist was not written to $UNIT"
  grep -q "<string>$HOME_DIR</string>" "$UNIT" && grep -q '<string>watch</string>' "$UNIT" && grep -q 'ai.mind.watcher' "$UNIT" || fail "the plist should run mind watch against this MIND home"
  grep -q "launchctl bootstrap gui/$(id -u) $UNIT" "$TMP/service.out" || fail "the output should say how to load it"
else
  UNIT="$FAKE_HOME/.config/systemd/user/mind-watcher.service"
  [[ -s "$UNIT" ]] || fail "the unit was not written to $UNIT"
  grep -q "^ExecStart=.* watch --home $HOME_DIR\$" "$UNIT" || fail "the unit should run mind watch against this MIND home"
  grep -q "systemctl --user enable --now mind-watcher.service" "$TMP/service.out" || fail "the output should say how to start it"
fi
pass "mind watch --install-service wrote $UNIT and started nothing"

# ---- ledger, branches, worktrees, watcher -----------------------------------------------------------------------------
mind ledger; LEDGER_LINES="$(grep -c 'job=' <<<"$LAST" || true)"
[[ "$LEDGER_LINES" -ge 12 ]] || fail "expected at least 12 ledger entries across three jobs, got $LEDGER_LINES"
pass "ledger has $LEDGER_LINES entries"
grep -q 'role=hire-scout' <<<"$LAST" || fail "helper should be filed under the filling agent's id"
grep -q 'FAIL' <<<"$(grep "job=$B" <<<"$LAST" | grep 'role=planner')" || fail "job B's planner should be recorded as failed (plan_rejected)"
pass "helper entries and the rejected plan are in the ledger"
[[ "$(git -C "$REPO" branch --list "mind/*" | wc -l | tr -d ' ')" -ge 12 ]] || fail "branches should be kept after the jobs"
pass "agent branches kept"
mind watch --once; expect_rc 0 "watch --once"
[[ -s "$HOME_DIR/state/watcher/last-report.txt" ]] || fail "watch should write last-report.txt"
grep -q '0 active, 0 queued, 0 waiting for you' "$HOME_DIR/state/watcher/last-report.txt" || fail "report should show an idle system"
pass "watcher swept, report written"
expect_eq "$(sent_count)" 9 "a final sweep of a finished system says nothing new"
mind job status; grep -q "$A  done" <<<"$LAST" || fail "status should list the jobs"
mind job prune --older-than 0; grep -q 'Dry run' <<<"$LAST" || fail "prune should dry-run by default"
[[ -d "$HOME_DIR/projects/dry/worktrees/$A/builder" ]] || fail "a dry run must not remove worktrees"
mind job prune --older-than 0 --apply
[[ ! -d "$HOME_DIR/projects/dry/worktrees/$A/builder" ]] || fail "prune --apply should remove worktrees"
git -C "$REPO" rev-parse --verify -q "mind/$A/builder" >/dev/null || fail "prune must keep branches"
pass "prune: dry run first, then removed worktrees and kept branches"

# ---- an agent needs approval mid-job: park, answer, resume the same session ---------------------------------------------
BASE="$(sent_count)"
mind job new --repo "$REPO" --title "Needs a package" --project dry --runner stub; F="$(job_id)"
stub "$F" '{"behavior":{"builder":{"needs":"pnpm add left-pad"}}}'
mind job run "$F"; expect_rc 3 "run F parks on the approval"
expect_eq "$(field "$F" j.park.kind)" awaiting_approval "job F waits for an approval"
expect_eq "$(field "$F" j.park.from)" build "job F stopped in build"
grep -q 'mind approve ap_' <<<"$LAST" || fail "the CLI should say how to approve"
expect_eq "$(field "$F" 'j.agents.find(a=>a.id==="builder").status')" stopped "the blocked builder is stopped, not failed"
AP_F="$(field "$F" 'j.park.approvals[0].id')"
expect_eq "$(sent_count)" "$((BASE + 1))" "the approval produced one message"
expect_eq "$(sent_at "$BASE" | tail -n 1)" "Reply \"approve $AP_F\" or \"deny $AP_F\"." "the message asks the question and how to answer"
grep -q 'pnpm add left-pad' <<<"$(sent_at "$BASE")" || fail "the message should name the command"
mind approvals; grep -q "$AP_F" <<<"$LAST" || fail "mind approvals should list the request"
mind watch --once; expect_eq "$(sent_count)" "$((BASE + 1))" "the watcher does not repeat the approval"
mind approve "$AP_F"; expect_rc 0 "approve F"
grep -q "Job $F is working again" <<<"$LAST" || fail "approve should say the job is working again"
wait_phase "$F" done 30
expect_eq "$(field "$F" 'j.agents.find(a=>a.id==="builder").attempts')" 2 "the builder ran again after the approval"
expect_eq "$(field "$F" 'j.grants.join()')" "pnpm add left-pad" "the approved command is a grant on this job"
grep -q 'resumed' "$HOME_DIR/state/jobs/$F/logs/builder.log" && grep -q 'approved "pnpm add left-pad"' "$HOME_DIR/state/jobs/$F/logs/builder.log" || fail "the builder should have been resumed and told it was approved"
pass "the builder's session was resumed with the approval"
mind audit --job "$F"; grep -q 'ask' <<<"$LAST" && grep -q 'approval:answered' <<<"$LAST" || fail "the request and the answer should be in the audit trail"
expect_eq "$(sent_count)" "$((BASE + 2))" "the finished job added its done message only"

mind job new --repo "$REPO" --title "Declined package" --project dry --runner stub; G="$(job_id)"
stub "$G" '{"behavior":{"builder":{"needs":"pnpm add left-pad"}}}'
mind job run "$G"; expect_rc 3 "run G parks on the approval"
AP_G="$(field "$G" 'j.park.approvals[0].id')"
mind deny "$AP_G"; expect_rc 1 "deny G"
wait_phase "$G" done 30
grep -q 'declined "pnpm add left-pad"' "$HOME_DIR/state/jobs/$G/logs/builder.log" || fail "the builder should have been told the request was declined"
expect_eq "$(field "$G" '(j.grants||[]).length')" 0 "a denial grants nothing"
pass "a denial resumed the agent with the refusal explained"

# ---- a budget runs out: park naming it, raise it by approving ----------------------------------------------------------
printf '{%s,"budgets":{"dailySummaryHour":null,"jobCostUsd":0.5}}' "$QUIET" > "$HOME_DIR/harness.json"
mind job new --repo "$REPO" --title "Expensive work" --project dry --runner stub; H="$(job_id)"
stub "$H" '{"usage":{"costUsd":0.3,"inputTokens":1000,"outputTokens":100}}'
BASE="$(sent_count)"
mind job run "$H"; expect_rc 3 "run H parks on its budget"
expect_eq "$(field "$H" j.park.kind)" budget_exceeded "job H parks on a budget"
expect_eq "$(field "$H" j.park.budget.name)" job_cost "the budget is named"
grep -q 'job cost budget ran out' <<<"$LAST" || fail "the CLI should name the budget"
expect_eq "$(sent_count)" "$((BASE + 1))" "the budget park produced one message"
grep -q 'job cost budget ran out: \$0.60 spent of \$0.50 allowed' <<<"$(sent_at "$BASE")" || fail "the message should name the budget: $(sent_at "$BASE")"
mind job answer "$H" "make it cheaper"; [[ "$RC" != 0 ]] || fail "a plain answer must not raise a budget"
mind job answer "$H" approve; expect_rc 0 "approve the budget"
mind job run "$H"; expect_rc 0 "run H after raising the budget"
expect_eq "$(field "$H" j.phase)" done "job H ends after the budget was raised"
expect_eq "$(field "$H" j.budgetRaises)" 1 "the raise is recorded"
printf '{%s,"budgets":{"dailySummaryHour":null}}' "$QUIET" > "$HOME_DIR/harness.json"

# ---- the watcher starts runners: for a job it promotes, with nobody to run it ------------------------------------------
mind job new --repo "$REPO" --title "Left alone" --project dry --runner stub; I="$(job_id)"
mind job new --repo "$REPO" --title "Waiting its turn" --project dry --runner stub; J="$(job_id)"
expect_eq "$(field "$I" j.phase)" plan "job I has the slot and nobody running it"
expect_eq "$(field "$J" j.phase)" queued "job J queues behind it"
mind watch --once; expect_rc 0 "watch starts a runner for I"
grep -q "Started a runner for: $I" <<<"$LAST" || fail "the sweep should say it started I"
wait_phase "$I" done 30
wait_phase "$J" plan 30
mind watch --once; expect_rc 0 "watch starts a runner for the promoted J"
grep -q "Started a runner for: $J" <<<"$LAST" || fail "the sweep should say it started J"
wait_phase "$J" done 30
pass "mind watch ran a promoted job to the end without anyone running it"

# ---- what the office saw ----------------------------------------------------------------------------------------------
sleep 1.5
kill "$CURL_PID" 2>/dev/null || true; wait "$CURL_PID" 2>/dev/null || true; CURL_PID=""
node - "$TMP/events.txt" "$A" <<'JS'
const fs = require('fs');
const [file, jobId] = process.argv.slice(2);
const snaps = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).filter((m) => m.type === 'snapshot').map((m) => m.snapshot);
const ids = (s) => s.agents.map((a) => a.id);
const seen = new Set(snaps.flatMap(ids));
const need = [`${jobId}/planner`, `${jobId}/hire-scout`, `${jobId}/builder`];
const missing = need.filter((n) => !seen.has(n));
if (missing.length) { console.error(`FAIL: the office never showed ${missing.join(', ')}; saw ${[...seen].join(', ')}`); process.exit(1); }
const first = (id) => snaps.findIndex((s) => ids(s).includes(id));
const last = (id) => snaps.map((s) => ids(s).includes(id)).lastIndexOf(true);
for (const id of need) if (last(id) === snaps.length - 1 && snaps.at(-1).agents.length > 0) { console.error(`FAIL: ${id} never left the office`); process.exit(1); }
if (!(first(`${jobId}/hire-scout`) < first(`${jobId}/builder`))) { console.error('FAIL: the helper should arrive before the builder'); process.exit(1); }
const working = snaps.find((s) => s.agents.some((a) => a.status === 'working'));
if (!working || working.source !== 'mind' || working.jobs.length === 0) { console.error('FAIL: a working snapshot should come from the mind source and list its job'); process.exit(1); }
const waiting = snaps.some((s) => s.agents.some((a) => a.status === 'waiting-human'));
if (!waiting) { console.error('FAIL: the held plan-first job should show an agent waiting for the user'); process.exit(1); }
console.log(`ok   office showed ${seen.size} agents arriving and leaving over ${snaps.length} snapshots, and one waiting for the user`);
JS
echo "dry run passed"

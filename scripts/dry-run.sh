#!/usr/bin/env bash
# Dry run of the job harness with the stub runner against a throwaway git repo and a temp MIND home.
# Runs three jobs in one project (the second and third queue), one with a helper, one whose plan is rejected once,
# one plan-first that is held and then approved, and watches the office's mind source while they run.
# Never touches ~/mind-home or ~/.openclaw. Requires `pnpm build` done.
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
expect_eq "$(field "$C" j.phase)" queued "third job still waits"

# ---- job B: the plan is rejected once ---------------------------------------------------------------------------------
stub "$B" '{"planReviewVerdicts":["fail","pass"]}'
mind job run "$B"; expect_rc 0 "run B"
expect_eq "$(field "$B" j.phase)" done "job B ends in done"
expect_eq "$(field "$B" 'j.history.map(h=>h.from+">"+h.to).join(" ")')" "intake>queued queued>plan plan>plan_review plan_review>plan plan>plan_review plan_review>build build>review review>done" "job B transitions include the rejected plan"
expect_eq "$(field "$B" j.planRounds)" 2 "job B had two plan reviews"
has_file "$B" plan-review.round1.md; has_file "$B" plan.round1.md
grep -q 'acceptance criteria are not testable' "$HOME_DIR/state/jobs/$B/agents/planner.prompt.md" || fail "the second planner prompt should carry the critique"
pass "the critique reached the planner"

# ---- job C: plan-first, held, then approved ---------------------------------------------------------------------------
mind job run "$C"; expect_rc 3 "run C parks for the user"
expect_eq "$(field "$C" j.phase)" need_human "job C is held"
expect_eq "$(field "$C" j.park.kind)" plan_hold "job C is held as a plan hold"
grep -q 'mind job answer' <<<"$LAST" || fail "the CLI should say how to answer"
sleep 2.5   # long enough for the office to show who the held job is waiting on
mind job answer "$C" "lgtm"; expect_rc 0 "answer C"
mind job run "$C"; expect_rc 0 "run C after approval"
expect_eq "$(field "$C" j.phase)" done "job C ends in done after approval"
expect_eq "$(field "$C" 'j.history.map(h=>h.from+">"+h.to).join(" ")')" "intake>queued queued>plan plan>plan_review plan_review>need_human need_human>queued queued>build build>review review>done" "job C transitions"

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
mind job status; grep -q "$A  done" <<<"$LAST" || fail "status should list the jobs"
mind job prune --older-than 0; grep -q 'Dry run' <<<"$LAST" || fail "prune should dry-run by default"
[[ -d "$HOME_DIR/projects/dry/worktrees/$A/builder" ]] || fail "a dry run must not remove worktrees"
mind job prune --older-than 0 --apply
[[ ! -d "$HOME_DIR/projects/dry/worktrees/$A/builder" ]] || fail "prune --apply should remove worktrees"
git -C "$REPO" rev-parse --verify -q "mind/$A/builder" >/dev/null || fail "prune must keep branches"
pass "prune: dry run first, then removed worktrees and kept branches"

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

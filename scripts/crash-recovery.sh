#!/usr/bin/env bash
# What a crash or a reboot leaves behind, and that the watcher picks the job up again.
#   1. Every MIND process is killed mid-build (kill -9): the job is resumed and finishes, and the user hears of the end once.
#   2. After a reboot another process can hold the dead agent's pid. The job's pid and lease belong to a living process,
#      but were written before the machine booted: the watcher still treats the agent as dead and resumes the job.
# Never touches ~/mind-home or ~/.openclaw, and sends no message to anyone. Requires `pnpm build` done.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
TMP="$(mktemp -d)"
HOME_DIR="$TMP/mind-home"
REPO="$TMP/repo"
MIND=(node "$ROOT/apps/mind-cli/dist/main.js")
RUNNER_PID=""
SLEEPER_PID=""

cleanup() {
  [[ -z "$RUNNER_PID" ]] || kill -9 "$RUNNER_PID" 2>/dev/null || true
  [[ -z "$SLEEPER_PID" ]] || { kill "$SLEEPER_PID" 2>/dev/null || true; wait "$SLEEPER_PID" 2>/dev/null || true; }
  rm -rf "$TMP"
}
trap cleanup EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok   %s\n' "$*"; }
[[ -f "$ROOT/apps/mind-cli/dist/main.js" ]] || fail "run pnpm build first"

export MIND_NOTIFY_FILE="$TMP/notifications.jsonl"
sent() { node -e 'const f=process.argv[1],fs=require("fs");console.log(JSON.stringify(fs.existsSync(f)?fs.readFileSync(f,"utf8").trim().split("\n").filter(Boolean).map((l)=>JSON.parse(l).text):[]))' "$MIND_NOTIFY_FILE"; }
count_sent() { node -e 'console.log(JSON.parse(process.argv[1]).filter((t)=>t.includes(process.argv[2])).length)' "$(sent)" "$1"; }

RC=0
mind() { local out; set +e; out="$("${MIND[@]}" "$@" --home "$HOME_DIR" 2>&1)"; RC=$?; set -e; printf '%s\n' "$out" | sed 's/^/     /'; LAST="$out"; }
field() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(eval(process.argv[2]))' "$HOME_DIR/state/jobs/$1/job.json" "$2"; }
expect_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$2', got '$1'"; pass "$3"; }
job_id() { sed -n 's/^Created job \([^ ]*\) .*/\1/p' <<<"$LAST"; }
stub() { printf '%s' "$2" > "$HOME_DIR/state/jobs/$1/stub.json"; }
# until_true <what> <seconds> <command...>
until_true() { local what="$1" secs="$2" i; shift 2; for i in $(seq 1 $(( secs * 10 ))); do "$@" && return 0; sleep 0.1; done; fail "timed out waiting for $what"; }
builder_running() { [[ "$(field "$1" 'j.agents.find((a)=>a.id==="builder")?.status')" == running ]]; }
phase_is() { [[ "$(field "$1" j.phase)" == "$2" ]]; }

mkdir -p "$REPO" && cd "$REPO"
git init -q -b main
git config user.name crash && git config user.email crash@example.com
printf 'export const greet = () => "hi";\n' > greet.ts
git add . && git commit -q -m "init"
cd "$ROOT"
mkdir -p "$HOME_DIR"
# The watcher waits 2 minutes of quiet log before it calls an agent dead. Here it need not.
printf '{"watcher":{"deadPidGraceMinutes":0},"notify":{"progress":"quiet"},"ops":{"reportHour":null,"checkEveryMinutes":null},"learning":{"enabled":false},"budgets":{"dailySummaryHour":null}}' > "$HOME_DIR/harness.json"
echo "repo=$REPO home=$HOME_DIR"

# crash <job id>: start the job's runner, and kill it with everything it started once the builder is at work.
crash() {
  set -m
  "${MIND[@]}" job run "$1" --home "$HOME_DIR" > "$TMP/run-$1.log" 2>&1 &
  RUNNER_PID=$!
  set +m
  until_true "the builder to start on $1" 30 builder_running "$1"
  kill -9 -- "-$RUNNER_PID" 2>/dev/null || kill -9 "$RUNNER_PID"
  wait "$RUNNER_PID" 2>/dev/null || true
  RUNNER_PID=""
  expect_eq "$(field "$1" j.phase)" build "$1 is left in build with no process running it"
}

# ---- 1. everything is killed mid-build --------------------------------------------------------------------------------
mind job new --repo "$REPO" --title "Survive a crash" --project crash --runner stub; A="$(job_id)"
stub "$A" '{"delayMs":4000}'
crash "$A"
mind watch --once
until_true "$A to finish after the watcher resumed it" 60 phase_is "$A" done
expect_eq "$(field "$A" 'j.recoveries?.length ?? 0')" 1 "$A was recovered once"
expect_eq "$(field "$A" 'j.agents.filter((a)=>a.status==="lost").length')" 0 "no agent of $A was marked lost"
[[ ! -e "$HOME_DIR/state/jobs/$A/run.lock" ]] || fail "$A still has a run lease after it finished"
pass "$A has no run lease left"
expect_eq "$(count_sent '"Survive a crash" is done')" 1 "the user heard of $A's end once"

# ---- 2. after a reboot, the dead agent's pid belongs to another process ------------------------------------------------
mind job new --repo "$REPO" --title "Survive a reboot" --project crash --runner stub; B="$(job_id)"
stub "$B" '{"delayMs":4000}'
crash "$B"
sleep 600 &
SLEEPER_PID=$!
# One hour before this boot, as an ISO time and as touch's [[CC]YY]MMDDhhmm.
BEFORE_BOOT="$(node -e 'const os=require("os");const t=new Date(Date.now()-os.uptime()*1000-3600_000);console.log(t.toISOString())')"
TOUCH_TIME="$(node -e 'const t=new Date(process.argv[1]);const p=(n)=>String(n).padStart(2,"0");console.log(`${t.getFullYear()}${p(t.getMonth()+1)}${p(t.getDate())}${p(t.getHours())}${p(t.getMinutes())}`)' "$BEFORE_BOOT")"
node -e '
const fs=require("fs");const [file,pid,at]=process.argv.slice(1);const j=JSON.parse(fs.readFileSync(file,"utf8"));
for (const a of j.agents) if (a.status==="running") { a.pid=Number(pid); a.startedAt=at; }
fs.writeFileSync(file, JSON.stringify(j,null,2));' "$HOME_DIR/state/jobs/$B/job.json" "$SLEEPER_PID" "$BEFORE_BOOT"
printf '%s\n' "$SLEEPER_PID" > "$HOME_DIR/state/jobs/$B/run.lock"
touch -t "$TOUCH_TIME" "$HOME_DIR/state/jobs/$B/run.lock"
mind watch --once
until_true "$B to finish after the watcher resumed it" 60 phase_is "$B" done
expect_eq "$(field "$B" 'j.recoveries?.length ?? 0')" 1 "$B was recovered although a living process held its old pid"
kill -0 "$SLEEPER_PID" 2>/dev/null || fail "the process that took the old pid was signalled"
pass "the process that took the old pid was left alone"
expect_eq "$(count_sent '"Survive a reboot" is done')" 1 "the user heard of $B's end once"

# ---- 3. a later sweep has nothing more to say ---------------------------------------------------------------------------
BEFORE="$(node -e 'console.log(JSON.parse(process.argv[1]).length)' "$(sent)")"
mind watch --once
expect_eq "$(node -e 'console.log(JSON.parse(process.argv[1]).length)' "$(sent)")" "$BEFORE" "a sweep after both ends repeats nothing"

echo "crash recovery passed"

#!/usr/bin/env bash
# End to end test of a remote worker, with the stub runner, through the real `mind` binary and a real HTTP connection.
#
#   scripts/worker-e2e.sh            local: the worker is a second MIND home on this machine, reached over loopback
#   scripts/worker-e2e.sh vm         the worker is a Multipass VM (Ubuntu 24.04, Linux). Needs about 8 GB free here.
#
# The worker always connects out; the coordinator listens only on loopback (local) or on the Multipass bridge address
# (vm), never on every interface. Nothing touches ~/mind-home, ~/.openclaw or any OpenClaw profile, no message is sent
# (MIND_NOTIFY_FILE records notices in a file), and tokens are passed in files, never printed. Requires `pnpm build`.
# In vm mode the VM is left running at the end. Delete it with: multipass delete --purge mind-worker
set -euo pipefail

MODE="${1:-local}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
TMP="$(mktemp -d)"
VM="${MIND_VM:-mind-worker}"
MP="${MULTIPASS:-/usr/local/bin/multipass}"
# `multipass` (1.x on macOS) never returns when its stdout or stderr is /dev/null, so it always writes into pipes;
# a caller's `>/dev/null` or `2>/dev/null` then applies to `cat`, not to multipass.
mp() { "$MP" "$@" </dev/null > >(cat) 2> >(cat >&2); }
COORD="$TMP/coordinator-home"
NOTICES="$TMP/notices.jsonl"
PORT="${MIND_HUB_PORT:-0}"
PIDS=()

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok   %s\n' "$*"; }
cleanup() {
  for p in "${PIDS[@]:-}"; do [[ -z "$p" ]] || kill "$p" 2>/dev/null || true; done
  if [[ "$MODE" == "vm" ]]; then mp exec "$VM" -- pkill -f 'worker connect' 2>/dev/null || true
  elif [[ -s "${WORKER_HOME:-/nonexistent}/connect.pid" ]]; then kill "$(cat "$WORKER_HOME/connect.pid")" 2>/dev/null || true; fi
  sleep 0.3
  rm -rf "$TMP"
}
trap cleanup EXIT
[[ -f "$ROOT/apps/mind-cli/dist/main.js" ]] || fail "run pnpm build first"
case "$MODE" in local | vm) ;; *) fail "usage: scripts/worker-e2e.sh [local|vm]" ;; esac

# ---- the worker machine --------------------------------------------------------------------------------------------
# on_worker <command...>: run a command on the worker. wmind <args>: the worker's mind, from the bundled runtime.
if [[ "$MODE" == "vm" ]]; then
  FREE_KB="$(df -k "$TMP" | awk 'NR==2 {print $4}')"
  # Only a new VM needs the room for its image and disk; an existing one already has it.
  mp info "$VM" >/dev/null 2>&1 || [[ "$FREE_KB" -gt $((8 * 1024 * 1024)) ]] || fail "only $((FREE_KB / 1024 / 1024)) GB free on this Mac. The VM and its image need about 8 GB; free some space and run again."
  [[ -x "$MP" ]] || fail "multipass is not at $MP"
  WORKER_HOME="/home/ubuntu/mind-home"
  WORKER_REPO="/home/ubuntu/demo-repo"
  on_worker() { mp exec "$VM" -- bash -lc "$*"; }
  wmind() { on_worker "node $WORKER_HOME/runtime/main.js $* --home $WORKER_HOME"; }
else
  WORKER_HOME="$TMP/worker-home"
  WORKER_REPO="$TMP/worker-repo"
  on_worker() { bash -c "$*"; }
  wmind() { node "$WORKER_HOME/runtime/main.js" "$@" --home "$WORKER_HOME"; }
fi
# Only the coordinator's processes get the fake notifier; a worker never speaks for itself.
cmind() { MIND_NOTIFY_FILE="$NOTICES" node "$ROOT/apps/mind-cli/dist/main.js" "$@" --home "$COORD"; }

# ---- provision the VM ----------------------------------------------------------------------------------------------
if [[ "$MODE" == "vm" ]]; then
  if ! mp info "$VM" >/dev/null 2>&1; then
    mp launch --name "$VM" --cpus 2 --memory 4G --disk 15G 24.04
  fi
  mp start "$VM" >/dev/null 2>&1 || true
  # A VM that just booted can refuse multipass's ssh for a while ("No route to host"); wait until exec works.
  for _ in $(seq 1 60); do on_worker true >/dev/null 2>&1 && break; sleep 2; done
  on_worker true >/dev/null 2>&1 || fail "multipass cannot run commands in $VM after 2 minutes"
  on_worker 'uname -sm; . /etc/os-release; echo "$PRETTY_NAME"' | sed 's/^/     vm: /'
  [[ "$(on_worker uname -s)" == "Linux" ]] || fail "the VM is not Linux"
  on_worker 'command -v git bwrap socat xz >/dev/null' 2>/dev/null || on_worker 'sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git bubblewrap socat xz-utils ca-certificates curl' >/dev/null
  if ! on_worker 'node --version | grep -q "^v24"' 2>/dev/null; then
    ARCH="$(on_worker 'dpkg --print-architecture')"; NODE_ARCH="$([[ "$ARCH" == arm64 ]] && echo arm64 || echo x64)"
    on_worker "curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt -o /tmp/shasums && V=\$(grep -o 'node-v24[0-9.]*-linux-$NODE_ARCH.tar.xz' /tmp/shasums | head -1) && curl -fsSL https://nodejs.org/dist/latest-v24.x/\$V -o /tmp/node.tar.xz && grep \"\$V\" /tmp/shasums | sed 's# .*#  /tmp/node.tar.xz#' | sha256sum -c - && sudo tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 && rm /tmp/node.tar.xz"
  fi
  on_worker 'node --version' | sed 's/^/     vm node: /'
  # Ubuntu 24.04 stops ordinary users from making the namespaces bubblewrap needs, unless a profile allows it (Claude Code docs, "Sandboxing").
  on_worker 'test -f /etc/apparmor.d/bwrap || { printf "abi <abi/4.0>,\ninclude <tunables/global>\n\nprofile bwrap /usr/bin/bwrap flags=(unconfined) {\n  userns,\n  include if exists <local/bwrap>\n}\n" | sudo tee /etc/apparmor.d/bwrap >/dev/null && sudo apparmor_parser -r /etc/apparmor.d/bwrap; }'
  if [[ -n "${INSTALL_CLAUDE:-}" ]]; then on_worker 'command -v claude >/dev/null || sudo npm install -g @anthropic-ai/claude-code' >/dev/null; fi
  if [[ -n "${INSTALL_OPENCLAW:-}" ]]; then on_worker 'command -v openclaw >/dev/null || sudo npm install -g openclaw@2026.12.4' >/dev/null; fi
fi

# ---- the worker's runtime: the bundled CLI, not a checkout ---------------------------------------------------------
node "$ROOT/scripts/build-worker-runtime.mjs" "$TMP/runtime" >/dev/null
if [[ "$MODE" == "vm" ]]; then
  COPYFILE_DISABLE=1 tar --no-xattrs -C "$TMP/runtime" -czf "$TMP/runtime.tgz" .
  mp transfer "$TMP/runtime.tgz" "$VM:/tmp/runtime.tgz" >/dev/null
  on_worker "rm -rf $WORKER_HOME/runtime && mkdir -p $WORKER_HOME/runtime && tar -xzf /tmp/runtime.tgz -C $WORKER_HOME/runtime"
else
  mkdir -p "$WORKER_HOME" && cp -R "$TMP/runtime" "$WORKER_HOME/runtime"
fi
[[ "$(wmind --help | head -1)" == Usage:* ]] || fail "the worker's bundled runtime does not run"
pass "the worker runs MIND from a bundled runtime in its own MIND home ($MODE)"

# A repository on the worker only. The coordinator never sees it.
on_worker "rm -rf $WORKER_REPO && mkdir -p $WORKER_REPO && cd $WORKER_REPO && git init -q -b main && git config user.email t@example.com && git config user.name T && echo hello > README.md && git add . && git commit -q -m init"

# ---- the coordinator: register the worker, listen --------------------------------------------------------------------
mkdir -p "$COORD" && : > "$TMP/hub.out"
cmind worker add vm1 --token-file "$TMP/vm1.token" >/dev/null || fail "worker add failed"
[[ "$(stat -f '%Lp' "$TMP/vm1.token" 2>/dev/null || stat -c '%a' "$TMP/vm1.token")" == 600 ]] || fail "the token file should be mode 600"
if ! grep -q "tokenHash" "$COORD/state/workers/vm1/worker.json" || grep -q "$(cut -d: -f2 "$TMP/vm1.token")" -r "$COORD"; then fail "the coordinator stored the token itself"; fi
pass "worker added; the coordinator stored only a hash of its token"

if [[ "$MODE" == "vm" ]]; then
  BIND="$(on_worker "ip route | awk '/default/ {print \$3; exit}'")"
  [[ "$BIND" =~ ^[0-9.]+$ ]] || fail "could not find this Mac's address as the VM sees it (got '$BIND')"
  ifconfig | grep -q "inet $BIND " || fail "$BIND is not an address of this Mac, so the hub cannot listen on it"
else
  BIND=127.0.0.1
fi
MIND_NOTIFY_FILE="$NOTICES" node "$ROOT/apps/mind-cli/dist/main.js" worker serve --bind "$BIND" --port "$PORT" --home "$COORD" > "$TMP/hub.out" 2>&1 &
PIDS+=("$!")
for _ in $(seq 1 50); do grep -q '^Listening' "$TMP/hub.out" && break; sleep 0.2; done
grep -q "^Listening for workers on http://$BIND:" "$TMP/hub.out" || { cat "$TMP/hub.out"; fail "the hub did not start"; }
PORT="$(sed -n 's/^Listening for workers on http:\/\/[^:]*:\([0-9]*\)$/\1/p' "$TMP/hub.out")"
pass "the hub listens on $BIND:$PORT only"

# ---- the worker connects out -----------------------------------------------------------------------------------------
if [[ "$MODE" == "vm" ]]; then
  mp transfer "$TMP/vm1.token" "$VM:/home/ubuntu/vm1.token" >/dev/null
  on_worker "chmod 600 /home/ubuntu/vm1.token; mkdir -p $WORKER_HOME"
  TOKEN_FILE="/home/ubuntu/vm1.token"
else
  TOKEN_FILE="$TMP/vm1.token"
fi
wmind project add demo --repo "$WORKER_REPO" >/dev/null || fail "project add on the worker failed"
# Detach fully (own session, no stdin) so the VM's ssh session can close; macOS has no setsid and needs none here.
DETACH=""; if [[ "$MODE" == vm ]]; then DETACH=setsid; fi
on_worker "cd $WORKER_HOME; $DETACH nohup node $WORKER_HOME/runtime/main.js worker connect --url http://$BIND:$PORT --token-file $TOKEN_FILE --home $WORKER_HOME > $WORKER_HOME/connect.log 2>&1 < /dev/null & echo \$! > $WORKER_HOME/connect.pid"
for _ in $(seq 1 50); do cmind worker list | grep -q 'connected' && break; sleep 0.3; done
cmind worker list | grep -q '^vm1  connected' || { cmind worker list; on_worker "cat $WORKER_HOME/connect.log"; fail "the worker did not connect"; }
pass "the worker connected out: $(cmind worker list)"
wmind worker status >"$TMP/status.out" 2>&1 || true
grep -q "accepts this worker's token" "$TMP/status.out" || { cat "$TMP/status.out"; fail "worker status does not see the coordinator"; }
grep -q 'FAIL' "$TMP/status.out" && [[ "$MODE" == "vm" ]] && { sed 's/^/     /' "$TMP/status.out"; echo "     (status failures on the VM are shown above; the stub-runner jobs below do not need them)"; }
pass "mind worker status on the worker reaches the coordinator"
cmind project add demo --worker vm1 --repo "$WORKER_REPO" >/dev/null || fail "project add --worker failed"
[[ ! -e "$COORD/projects/demo/worktrees" ]] || fail "the coordinator has a worktree directory for a remote project"

# ---- helpers ---------------------------------------------------------------------------------------------------------
LAST=""
phase_of() { cmind job status "$1" | awk 'NR==1 {print tolower($2)}'; }
wait_phase() { local id="$1" want="$2"; for _ in $(seq 1 150); do [[ "$(phase_of "$id")" == "$want" ]] && return 0; sleep 0.4; done; cmind job status "$id" || true; fail "job $id never reached $want (it is $(phase_of "$id"))"; }
new_job() { local out; out="$(cmind job new --project demo --title "$1" --runner stub "${@:2}")" || fail "job new failed: $out"; awk '/^Created job/ {print $3}' <<<"$out"; }
notices() { node -e 'const f=process.argv[1],fs=require("fs");console.log(fs.existsSync(f)?fs.readFileSync(f,"utf8").trim().split("\n").filter(Boolean).map((l)=>JSON.parse(l).text.split("\n")[0]).join("\n"):"")' "$NOTICES"; }
wjob() { echo "$WORKER_HOME/state/jobs/$1"; }

# ---- 1. a job runs on the worker, the coordinator follows it --------------------------------------------------------
A="$(new_job "Remote hello")"; [[ -n "$A" ]] || fail "no job id"
wait_phase "$A" done
cmind job status "$A" | grep -q "on worker vm1" || fail "mind job status does not say the job is on the worker"
node -e 'const j=require(process.argv[1]);process.exit(j.worker==="vm1"&&j.phase==="done"?0:1)' "$COORD/state/jobs/$A/job.json" || fail "the coordinator's copy is not marked as the worker's"
on_worker "test -d $WORKER_HOME/projects/demo/worktrees/$A" || fail "the worker has no worktree for the job"
[[ ! -e "$COORD/projects/demo/worktrees/$A" ]] || fail "the coordinator has the job's worktree"
on_worker "git -C $WORKER_REPO branch --list 'mind/$A/*'" | grep -q "mind/$A/builder" || fail "the builder's branch is not in the worker's repository"
# A notice names the job by its title, not its id.
for _ in $(seq 1 30); do [[ "$(notices | grep -c "Remote hello" || true)" -ge 1 ]] && break; sleep 0.3; done
[[ "$(notices | grep -c "Remote hello" || true)" -eq 1 ]] || { notices; fail "expected exactly one notice about $A"; }
pass "job A ran on the worker (branch and worktree there), the coordinator mirrors it and sent one notice"

# ---- 2. plan-first: parks on the worker, the answer given here reaches it --------------------------------------------
B="$(new_job "Remote plan first" --plan-first)"
wait_phase "$B" need_human
cmind job answer "$B" approve >/dev/null || fail "answering from the coordinator failed"
wait_phase "$B" done
pass "job B parked on the worker, the coordinator's answer reached it, and it finished"

# ---- 3. approval: the request shows here, the answer given here reaches the worker ----------------------------------
C="$(new_job "Remote approval" --plan-first)"
wait_phase "$C" need_human
on_worker "echo '{\"behavior\":{\"builder\":{\"needs\":\"pnpm add left-pad\"}}}' > $(wjob "$C")/stub.json"
cmind job answer "$C" approve >/dev/null
for _ in $(seq 1 150); do cmind approvals 2>/dev/null | grep -q "$C" && break; sleep 0.4; done
AP="$(cmind approvals | awk -v j="$C" '$0 ~ j {print $1; exit}')"
[[ "$AP" == ap_* ]] || { cmind approvals; fail "the approval request did not reach the coordinator"; }
pass "the approval request $AP from the worker is waiting on the coordinator"
cmind approve "$AP" >/dev/null || fail "approve failed"
wait_phase "$C" done
on_worker "grep -q approved $WORKER_HOME/state/approvals/$AP.json" || fail "the worker did not receive the approval"
pass "job C: approving on the coordinator let the worker's job finish"

# ---- 4. cancel from the coordinator ---------------------------------------------------------------------------------
D="$(new_job "Remote cancel" --plan-first)"
wait_phase "$D" need_human
on_worker "echo '{\"behavior\":{\"builder\":{\"stall\":true}}}' > $(wjob "$D")/stub.json"
cmind job answer "$D" approve >/dev/null
wait_phase "$D" build
cmind job cancel "$D" >/dev/null || fail "cancel failed"
wait_phase "$D" cancelled
for _ in $(seq 1 30); do on_worker "node -e 'process.exit(require(\"$(wjob "$D")/job.json\").phase===\"cancelled\"?0:1)'" && break; sleep 0.3; done
pass "job D was cancelled from the coordinator and is cancelled on the worker"
# A stub agent lives in the process that runs the job, which cancel leaves alone, so this stalled one would wait for hours.
on_worker "pkill -f '[j]ob run $D '" || true

# ---- 5. the worker cannot be talked to without its token ------------------------------------------------------------
CODE="$(curl -s -o /dev/null -w '%{http_code}' "http://$BIND:$PORT/v1/ping" || true)"
[[ "$CODE" == 401 ]] || fail "a request without the token got $CODE, not 401"
CODE="$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer vm1:wrong' "http://$BIND:$PORT/v1/ping" || true)"
[[ "$CODE" == 401 ]] || fail "a wrong token got $CODE, not 401"
pass "the hub answers 401 to a missing or wrong token"

# ---- 6. VM only: Linux specifics -------------------------------------------------------------------------------------
if [[ "$MODE" == "vm" ]]; then
  on_worker "node $WORKER_HOME/runtime/main.js worker connect --install-service --home $WORKER_HOME" >"$TMP/unit.out"
  on_worker 'systemd-analyze --user verify ~/.config/systemd/user/mind-worker.service' 2>&1 | sed 's/^/     systemd-analyze: /' || true
  on_worker 'grep -q "^ExecStart=.*worker connect --home" ~/.config/systemd/user/mind-worker.service' || fail "the systemd unit does not run worker connect"
  pass "on Linux the worker connection got a systemd user unit (written, not started)"
  wmind worker status | sed 's/^/     worker status: /' || true
fi

# ---- 7. removing the worker stops it ----------------------------------------------------------------------------------
cmind worker remove vm1 >/dev/null
for _ in $(seq 1 40); do on_worker "grep -q 'refused this worker' $WORKER_HOME/connect.log" && break; sleep 0.5; done
on_worker "grep -q \"refused this worker's token\" $WORKER_HOME/connect.log" || fail "the removed worker was not told its token is refused"
pass "removing the worker made its connection stop with an explanation"

printf '\nworker end-to-end (%s) passed\n' "$MODE"

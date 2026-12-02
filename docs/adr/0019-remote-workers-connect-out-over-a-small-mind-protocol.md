# ADR-0019: Remote workers connect out over a small MIND protocol, not OpenClaw's node host

Status: accepted (2026-12-02)

## Context

M7 asks for jobs that run on another machine, which reaches the coordinator only through an outbound connection. ADR-0008 says a cloud Gateway reaches a local machine only that way, and that the machine never exposes a shell. ADR-0001 says to use OpenClaw's own features before inventing ours. OpenClaw 2026.11.13 ships a node host for this shape: `openclaw node run` on the worker connects out to a Gateway, pairs, advertises commands, and the Gateway side calls them.

A remote job must keep what a local one has. The coordinator shows its state (`mind job status`, `mind_job_status`, the office) and tells the user through the orchestrator that started it. An answer, an approval or a cancel given on the coordinator reaches the job. The repository, worktrees and logs stay on the worker. The job runs the same harness code, so job state stays files (ADR-0016).

## What I tried first

Two throwaway profiles on one Mac (`mind-m7-gw-*` for a Gateway on a loopback port with token auth, `mind-m7-nd-*` for a node host), both deleted afterwards. The owner's profile and Gateway on 18789 were not touched. Every line below is something I ran and saw.

1. **A node host connects out and pairs.** `openclaw node run --host 127.0.0.1 --port <p> --no-tls --auth-from-env --commands system.run,system.run.prepare,system.which` logged `node host gateway connected`. `openclaw nodes status` showed it `paired · connected · approved`. `nodes describe` listed exactly those three commands and the caps `system` and `system.run.execution-context.v1`. The `--commands` allowlist works.
2. **`nodes invoke` runs `system.which`** and returns the binary paths.
3. **`nodes invoke` refuses `system.run`:** `command "system.run" is reserved for shell execution; use the exec tool with host=node instead`. The docs say the same: a shell command reaches a node only through the agent's `exec` tool with `host=node`, so starting anything on a node takes a model turn. That is the objection ADR-0011 and ADR-0018 already recorded: the harness is code, and an LLM must not sit in the start path.
4. **The raw Gateway RPC does run it.** `openclaw gateway call node.invoke --params '{"nodeId":…,"command":"system.run","params":{"command":["echo","hi"]}}'` returned `exitCode 0, stdout "hi\n"` with no model. A `nohup sleep 40 &` started through it outlived the call. `timeoutMs` worked (`exitCode 124, timedOut true`). A 400,000 character output came back cut at 200,016. Each call took about one second, because each is a CLI process.

So the node host can carry a job, by a route its own CLI refuses. A worker could be told `node <runtime>/main.js job run <id>`, and answers, approvals and cancels could be more `system.run` calls.

## Why that is not the decision

- **Only an unsupported route is deterministic.** The documented route needs an agent. The raw RPC is what the CLI blocks on purpose and what a release may close. ADR-0005 pins a version, but a pinned version is a reason to depend on documented behaviour, not on an oversight.
- **It is a shell.** A node that advertises `system.run` runs any program for whoever holds the Gateway's operator credentials. ADR-0008 says the machine never exposes one. OpenClaw's own limit is a program-level allowlist, and ARCHITECTURE (Shell commands) already records that it matches the program, not its arguments. Allowing `node` allows everything.
- **The credential I could test is too strong.** The node authenticated with the Gateway's shared token (`--auth-from-env`). A worker holding that token holds the key to the coordinator's Gateway: its chat, its agents, its shell. OpenClaw's answer is pairing with a device token (`node run --pair`, `devices join-code`), which gives a node-role token only. That needs a Gateway origin the worker can reach (a non-loopback bind or `gateway.publicOrigin`), and I could not exercise it. I did not test it, so I do not claim it works or fails.
- **No push.** A node host only answers calls. The coordinator would poll each worker with one CLI process per read, learn that a job parked up to a poll interval late, and see nothing when its own Gateway is down. A job's files cannot be mirrored through a 200 KB reply without chunking them ourselves.
- **It adds OpenClaw to the worker.** The worker needs Node, git and the Claude Code CLI. A whole OpenClaw install, its state directory and its updater would be there only to relay a shell.

## Decision

A worker is a MIND process that connects out to a small HTTP hub on the coordinator. The hub is MIND's own and serves three routes. Each does a fixed thing, and none runs a command.

| Route | Does |
|---|---|
| `GET /v1/ping` | Checks the token. |
| `GET /v1/commands?wait=25` | Long-polls. Returns the commands the worker has yet to do. |
| `POST /v1/report` | The worker's job files, approval requests, open alerts and the results of commands. |

- **Commands are four verbs**, validated by a schema on both ends: `job.new`, `job.answer`, `job.cancel`, `approval.answer`. The worker carries each out with the same harness `mind job` uses, so everything beneath it (worktrees, the `claude` runner and its sandbox, policy, budgets, the watcher's sweep) is unchanged. The `AgentRunner` seam and the job files are the levers, as planned.
- **The worker owns the job.** It runs in the worker's MIND home against the worker's checkout. `mind project add <name> --worker <id>` binds a project on the coordinator, and the same project is registered on the worker with its path there.
- **The coordinator holds a read-only copy.** The worker reports `job.json`, `notes.md` and the deliverables at the top of the job directory. The hub writes them to `state/jobs/<id>/` with `worker` set. `mind job status`, the tools and the office read it with no special case. Logs, prompts and worktrees stay on the worker. The harness refuses every event for a job that has `worker`, so the copy cannot drift from the job.
- **Notices come from the coordinator.** When a report moves a copy to a parked or ended phase, the hub runs the same `transitionEvents` and dispatcher the harness does, so the orchestrator that started the job tells the user, once. A home that is a worker never resolves a notifier of its own.
- **Answers travel as commands.** `harness.answer` and `cancel` on a copy are wrapped (`withWorkers`) to queue the verb and wait for its result. A request filed on the worker is mirrored into the coordinator's approvals. Whoever answers it there (`mind approve`, `mind_approval_answer`) writes the coordinator's file, and the hub forwards the answer. Nothing else in the approval path changed.
- **Auth.** `mind worker add <id>` makes a token and shows it once, or writes it to a file with mode 600. The coordinator stores only its SHA-256, in `state/workers/<id>/worker.json`. The worker keeps the token in `state/worker-link.json` (mode 600). It is never an argument, never in `mind.config.json`, never in a log. A wrong or missing token gets a bare 401, compared in constant time. Removing a worker ends a poll that is waiting.
- **Exposure.** The hub binds loopback unless told an address, refuses `0.0.0.0` and `::` without `--any-interface`, and offers TLS with `--tls-cert` and `--tls-key`. Plain HTTP is for loopback, a private network or a tunnel, and both ends warn about plain HTTP to a public address. The worker only ever opens connections.
- **Retries.** A command has an id. The worker records each result and answers a redelivered command from the record, so a retry never runs a job twice.

## Consequences

- MIND now owns a token and a listener. The surface is small (three routes, four verbs, a schema on each) and it is tested against the real HTTP server (`services/harness/test/workers.test.ts`, `scripts/worker-e2e.sh`).
- OpenClaw is still unmodified, and the worker needs none. The pairing and exposure questions that need OpenClaw's Gateway on a reachable origin are not ours to answer.
- A worker that is away refuses new work and answers instead of queueing it, with the command that fixes it. Jobs already running there keep running, and the coordinator shows them as they were.
- The copy updates within about two seconds of a change, not instantly, and holds only what is listed above. Reading a log means reading it on the worker.
- A done notice says the work is on a branch that is not pushed. That branch is in the worker's repository.
- ARCHITECTURE's cloud-portability rule 3 is now implemented: a cloud coordinator reaches a local worker only through the connection the worker opened.
- Revisit this if OpenClaw documents a deterministic way to start a named command on a paired node without a model turn, or adds an outbound relay with a narrow, per-verb permission. The decision would then be whether to carry the same four verbs over it. Nothing here would change on the worker's side, because the verbs and the job files are the contract.

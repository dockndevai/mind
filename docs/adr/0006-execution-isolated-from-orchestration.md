# ADR-0006: Execution is isolated from orchestration

Status: accepted (2026-12-02)

Superseded in part by ADR-0018.

## Context

Several workers may run at once. Coding agents edit files and run commands.

## Decision

Each task runs in its own Git worktree, and untrusted execution runs in a container. Coding work uses Claude Code sessions started through OpenClaw's ACP integration so that sessions can be listed, cancelled and resumed. The orchestration service never executes task commands itself.

## Consequences

Workers cannot overwrite each other. A stuck task can be cancelled without restarting the persona. The execution service can move to a remote worker later.

## M4 implementation notes

The harness starts coding agents with the `claude` CLI directly, not through ACP. Reading `openclaw acp --help` and `openclaw acp client --help` (2026.11.13) shows why driving ACP was not practical in this milestone. `openclaw acp` is a stdio bridge that needs a running Gateway (URL, token or password, and a session key). The only client shipped is `openclaw acp client`, an interactive one. There is no command that submits a prompt, waits for the turn to end and returns, so the harness would have to implement an ACP client of its own, and every test would need a live Gateway with a configured agent, which the rule against touching a real OpenClaw profile rules out. `AgentRunner` in `services/harness` is the seam: an ACP runner is one more implementation, chosen per job. What the direct runner gives up is listing, cancelling and resuming sessions through OpenClaw. The harness covers cancelling itself (it records each agent's pid and signals it) and keeps the prompt and log of every run, but a resumable session is only available through ACP.

Worktree isolation is in place. Container isolation is not: the shell an agent runs is not confined, and the runner compensates by blocking pushes in the environment (see ARCHITECTURE: Running agents).


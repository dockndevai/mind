# ADR-0006: Execution is isolated from orchestration

Status: accepted (2026-12-02)

## Context

Several workers may run at once. Coding agents edit files and run commands.

## Decision

Each task runs in its own Git worktree, and untrusted execution runs in a container. Coding work uses Claude Code sessions started through OpenClaw's ACP integration so that sessions can be listed, cancelled and resumed. The orchestration service never executes task commands itself.

## Consequences

Workers cannot overwrite each other. A stuck task can be cancelled without restarting the persona. The execution service can move to a remote worker later.

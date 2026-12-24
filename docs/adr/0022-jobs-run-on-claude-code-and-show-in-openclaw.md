# 0022. Jobs run on Claude Code and show in OpenClaw

Status: accepted. Supersedes [ADR-0021](0021-openhands-shows-jobs-and-claude-code-stays-in-the-harness.md).

## Context

ADR-0021 added OpenHands so the user could watch agents on a screen of its own. The user now wants one place for all work: OpenClaw. OpenHands added no better or cheaper agent. It cost about 1 GB, a second copy of Claude Code, a server to keep running, pinned versions of parts that are not public, and more places for a job to fail.

## Decision

Remove the `openhands` runner, the desk, `mind desk`, the setup step and question, and the `runners` setting. Every job runs on the `claude` runner. Its sessions are in OpenClaw's Claude Code session list (ADR-0018), and the orchestrator reports progress in chat.

Files from before still load: a job stored with `runner: openhands` is read as `claude`, and an `openhands` answer or applied step in `mind.config.json` is dropped.

## Consequences

- There is no live view of an agent's commands and edits beyond what OpenClaw shows.
- `<MIND home>/openhands` is not used any more. Setup does not delete it, because it holds old conversations. Remove it by hand.

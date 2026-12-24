# 0021. OpenHands shows jobs, and Claude Code stays in the harness

Status: superseded by [ADR-0022](0022-jobs-run-on-claude-code-and-show-in-openclaw.md)

## Context

The user wants to see what agents do while they work, and to see their jobs as work items. OpenHands has both: a server that runs conversations and Agent Canvas, a screen with a live view of each conversation and a board for each project. It can hand the coding to Claude Code over the Agent Client Protocol (ACP), so it needs no model API key.

Used as it comes, it would weaken what MIND guarantees:

1. It starts Claude Code in `bypassPermissions` mode and approves every permission request.
2. Whoever has its page can start agents, run shell commands and read files. That goes round approvals, budgets and the kill switch.
3. It owns the agent's process, so MIND could not stop it, cap it or keep forge tokens from it.

ADR-0018 turned down a runner through OpenClaw's ACP path for the same kind of reasons. It left open driving the adapter ourselves.

## Decision

Add an `openhands` runner that keeps Claude Code in MIND's own process and lets OpenHands run the conversation around it.

```
OpenHands --stdio--> relay --unix socket--> driver.py --stdio--> Claude Code's ACP adapter
```

- **The driver** (`services/harness/openhands/driver.py`) owns Claude Code: its environment, process group, timeout and spending cap. It passes the job's tool rules and sandbox in `_meta.claudeCode.options`, holds the session in `default` mode, and refuses and records every permission request. OpenHands only gets a relay to the driver's socket.
- **The desk** (`desk.py`) wraps OpenHands' server, on 127.0.0.1 only, and is view-only. It lets the page read conversations and projects and refuses everything else. The driver is the only writer, with a key of its own. OpenHands' usage reporting and its own model calls are off.
- **Without the desk** the driver runs the same conversation in its own process. A job never waits for a screen.
- **Routing.** `harness.json` `runners` sets the engine for each type of job: `feature` on `openhands`, `review` and `cleanup` on `claude`. An orchestrator can name one for a job. Without OpenHands installed, the default falls back to `claude`, and a request for it is an error.
- **Installing.** The setup step `openhands` puts pinned versions in `<MIND home>/openhands`, about 1 GB. It runs last, so a failed download leaves the rest set up. `"openhands": false` in the answers leaves it out.

The watcher and each run start the desk when it is not running. It restarts itself after an update, when no run is on it.

## Consequences

- OpenHands adds a view of the work, not a better or cheaper agent. Both runners use Claude Code with the same rules.
- The adapter brings its own copy of Claude Code, because it needs a newer one than a machine may have. It uses the login that is already there.
- The desk uses parts of OpenHands that are not a public interface, so the versions are pinned. An upgrade means running a real job and looking at the screen.
- The desk answers on this machine only, so a link sent to a phone does not open there.
- Another process of the same user can read the desk's keys. MIND does not defend against the user's own account.

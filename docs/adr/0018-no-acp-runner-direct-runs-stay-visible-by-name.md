# ADR-0018: No ACP runner. Direct runs stay visible through a session name

Status: accepted (2026-12-02)

## Context

ADR-0006 and ARCHITECTURE.md planned Claude Code sessions over OpenClaw's ACP integration, so job agents would be OpenClaw sessions that the orchestrating agent and the office could see and steer. ADR-0011 records why M4 shipped a direct `claude -p` runner instead, and left `AgentRunner` as the seam for an ACP runner. This ADR checks that seam against OpenClaw 2026.11.13, using its bundled docs and a throwaway profile (`openclaw --profile acp-test`, own Gateway port, `@openclaw/acpx` installed into it, deleted afterwards).

A runner here must keep five guarantees, all enforced outside the agent: per-job tool rules (ADR-0007), the sandbox settings, session resume, a spending cap with cost and token reporting, and the worktree as cwd.

## What ACP offers

- Claude Code runs as an acpx harness: `/acp spawn claude`, or the `sessions_spawn` tool with `runtime: "acp"`. Sessions appear as `agent:<id>:acp:<uuid>`, can be listed, cancelled and steered, and resumed with `resumeSessionId` (`docs/tools/acp-agents/sessions.md`).
- `cwd` and `model` can be set per spawn. `thinking` maps only on adapters that advertise it.
- Streaming progress goes back to the spawning session.

## What it lacks for MIND

1. No deterministic way to start one. Spawning is an agent tool call or a chat slash command. `openclaw agent --message "/acp doctor"` did not run as a command: it went to the model (the `claude-cli` backend) and timed out. `sessions.create` over the Gateway rejects a `runtime` property (`invalid sessions.create params: at root: unexpected property 'runtime'`). A harness that is deterministic code (ADR-0011) would have to ask an LLM to spawn its agents.
2. No per-job permission rules. The only controls are plugin-wide `permissionMode` (`approve-all`, `approve-reads`, `deny-all`) and `nonInteractivePermissions` (`fail`, `deny`). They are coarse and global to the Gateway, not a tool allow list, a deny list, or path rules per job.
3. No sandbox settings. The docs say OpenClaw's sandbox does not wrap ACP harnesses, and `sessions_spawn` with `runtime: "acp"` rejects `sandbox: "require"`. Claude Code's own sandbox settings cannot be passed through.
4. No spending cap. Nothing in `sessions_spawn` maps to `--max-budget-usd`.
5. The adapter could do more than OpenClaw lets it. The Claude ACP adapter (`@agentclientprotocol/claude-agent-acp`) accepts `allowedTools`, `disallowedTools`, `maxBudgetUsd`, `sandbox` and `settingSources` in `session/new` `_meta.claudeCode.options`. OpenClaw's acpx plugin never sets that `_meta`. The only hooks are `agents.<id>.command` and `args`, which are one global command per Gateway.
6. Resume is available but the credentials boundary is not. acpx children inherit the Gateway environment unless `agentProcessEnvBlock` is set, and there is no per-job equivalent of `agentEnv` (forge tokens withheld, pushes blocked).

## Decision

Do not build an ACP runner. A runner that ran job agents through `sessions_spawn` would drop guarantees 2, 3 and 4 and need an LLM in the start path. That is a weaker path and the answer is no. Driving `claude-agent-acp` directly as our own ACP client could carry the rules, but it would not create OpenClaw sessions, which was the point, and it adds a protocol client for no gain over `claude -p`.

Make direct runs visible a cheaper way. The bundled Anthropic plugin lists native Claude Code sessions from `~/.claude/projects/` (including headless `sdk-cli` runs) in the Gateway's sessions sidebar, and `openclaw sessions import claude <session-id>` copies one into a durable OpenClaw session. A title set with `/rename` takes precedence over the first prompt. The runner already starts each agent with a known `--session-id`. It now also passes `--name "MIND: <job title> (<agent id>)"`, which `claude -p` writes into the transcript as `custom-title` (checked on a real run). No other runner behavior changes.

## Consequences

- Job agents are findable by name in the Control UI's Claude Code group, read-only. They are not steerable through OpenClaw. Stopping stays with the harness (pid file and signals), and the office view stays fed by harness events.
- This relies on the Gateway running as the default install under the same user, so it can read `~/.claude/projects/`. A named profile skips the catalog (log line: `external session catalog HOME fallback skipped: isolated state`), which is why it could not be exercised on the throwaway profile. It was not checked against the real Gateway, which was left alone. Treat the visibility claim as read from docs and code, not observed.
- Revisit when OpenClaw lets a spawn carry `_meta.claudeCode.options` or a per-session permission profile, and offers a start call that needs no model turn. The seam is unchanged: an `acp` runner would be one more `AgentRunner`.

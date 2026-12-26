# ADR-0017: Orchestrators, and notices that go through them

Status: accepted (2026-12-02). Amends ADR-0012.

## Context

MIND had one persona. The user talks only to an orchestrating agent, and wants more than one: Banner for general work, Bruce for issue triage, each with its own name and role. A job notice written by code and sent with `openclaw message send` reached the user, but outside the conversation. The orchestrator had no record of it, so a reply such as "yes, go" arrived with no context.

## Decision

`mind.config.json` holds a list of orchestrators (id, name, role, channel, model). Each has its own workspace, OpenClaw agent, MIND tools, model routing and channel binding, and its own `applied` and `restore` records, so removing one undoes exactly what it added. `mind orchestrator add|list|remove` manages them; `mind setup` converges the home and refuses an orchestrator the home does not have yet, so there is one way to add. A config with `answers.persona` is read as a one-entry list.

A job records the orchestrator that started it (`mind_job_new` reads the calling agent id from the tool context). Its notices are delivered by running that orchestrator's agent turn with delivery into its main session, `openclaw agent --agent <id> --session-key agent:<id>:main --channel <ch> --to <address> --deliver`. The text is still written by `formatForUser`, so the contract in ARCHITECTURE holds; the orchestrator puts it in its voice, settles what its instructions let it settle, and asks the user only when it must. If the turn fails, the plain text goes out with `openclaw message send`, which is also the `direct` mode. The address is the first `allowFrom` entry of the channel in OpenClaw unless the answers name `notifyTarget`; MIND stores no number.

Jobs run from a copy of the CLI bundled into `<MIND home>/runtime`, because a launchd Gateway cannot read a checkout under ~/Documents.

Amended 2026-12-26: the session is the one the user chats in, read from OpenClaw, not always `agent:<id>:main`. With `session.dmScope: per-channel-peer` OpenClaw keeps each sender's chat in its own session, so notices sent to the main session never reached the chat's memory.

## Consequences

A WhatsApp account routes to one agent, so a second orchestrator on WhatsApp needs its own linked account or another channel. A notice costs one model turn. A removed orchestrator's jobs report through the first one left.

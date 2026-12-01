# ADR-0007: Authorization is enforced outside the agent's reasoning

Status: accepted (2026-12-02)

## Context

An agent that decides its own permissions can talk itself into anything. The user wants routine development commands to run unprompted and risky ones to ask.

## Decision

Policy is data, not prompt text. M0 uses OpenClaw exec approvals with an allowlist of routine commands, a prompt for everything else, and deny when no one answers. From M5 a policy service generates that allowlist per project and records every decision. The persona can request and delegate permissions and cannot edit policy.

## Consequences

A prompt injection cannot widen permissions. The allowlist needs curation as real usage shows which commands are routine. Command approval is not a sandbox, so ADR-0006 still applies.

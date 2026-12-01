# ADR-0001: OpenClaw stays upstream and unmodified

Status: accepted (2026-12-02)

## Context

MIND builds on OpenClaw. A fork would let us change anything, and every OpenClaw release would then cost a merge.

## Decision

MIND never changes OpenClaw source. It uses configuration, skills, MCP servers, plugins and its own services. When a capability needs a change in OpenClaw itself, we propose it upstream and consume it once released.

## Consequences

OpenClaw upgrades stay a version bump plus a compatibility run. Some capabilities wait on upstream. Generic extensions can be contributed to the OpenClaw community without untangling them from a fork.

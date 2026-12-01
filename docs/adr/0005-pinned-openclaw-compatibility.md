# ADR-0005: One declared minimum OpenClaw version, tested and pinned

Status: accepted (2026-12-02)

## Context

OpenClaw's plugin SDK and CLI change between releases. A user may already have an older OpenClaw installed.

## Decision

`packages/contracts` declares the minimum supported OpenClaw version and the version MIND is tested against. Setup, doctor and every extension read that one declaration. Setup stops with an upgrade instruction when an existing install is older than the minimum. It does not upgrade an install it did not create.

## Consequences

A user never gets a half-working install on an old OpenClaw. Raising the minimum is a deliberate change with a compatibility run behind it.

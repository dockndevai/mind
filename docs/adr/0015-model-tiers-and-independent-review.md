# ADR-0015: Roles map to model tiers, and the reviewer never shares the builder's model

Status: accepted (2026-12-02)

## Context

Judgment needs the strongest model. Writing code from a frozen plan does not. A model reviewing its own output tends to approve the patterns it would produce.

## Decision

Three tiers in a config file: high for planner, plan reviewer, reviewer, executor and watcher; mid for the test author; low for builder and helpers. A helper can override its tier. The reviewer must use a different model from the builder, from a different family when OpenClaw has a second provider configured and otherwise a different model of the same family.

## Consequences

Cost follows the difficulty of the role. Review is less likely to share the builder's blind spots. Full cross-family review depends on the user configuring a second provider, and setup says so when only one is present.

# ADR-0013: Skills move between agents through a reviewed library

Status: accepted (2026-12-02)

## Context

The user wants agents to swap skills. Letting agents edit each other's instructions would spread mistakes and let one compromised agent rewrite the rest.

## Decision

A skill is a Markdown procedure in a shared library built on OpenClaw's skill libraries. An agent proposes a skill with the job that produced it as evidence. A reviewer on the high tier accepts or rejects it, and a skill that needs new tools or permissions also needs the user's approval. Residents equip accepted skills. The ledger records each use and outcome, and a skill that keeps appearing in failed jobs is flagged. Agents never write to another agent's persona or skill files.

## Consequences

Good procedures spread and are traceable to the job that produced them. A bad skill can be found by its record and removed in one place. Skills stay in a format the OpenClaw community can use. Proposals add review work for the high tier.

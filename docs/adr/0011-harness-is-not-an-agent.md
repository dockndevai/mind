# ADR-0011: The harness is deterministic code and makes no judgment calls

Status: accepted (2026-12-02)

Superseded in part by ADR-0018.

## Context

Jobs move through phases. If an agent decides when its own job advances, a confused or manipulated agent can skip review, loop forever or corrupt job state.

## Decision

A harness in the orchestration service is the only writer of job state. It starts agents, checks that each phase produced its required deliverable, applies verdicts and limits, and moves the job on. It never judges quality. Judgment belongs to agents on the high model tier. Job types and their phases are data. Each phase names its role, tier, deliverable and required sections.

## Consequences

A prompt injection cannot change a job's phase. A phase without its deliverable parks the job with a precise message. The check proves that sections exist, not that they are good, so the plan reviewer and reviewer carry the quality burden. Adding a job type is a config change.

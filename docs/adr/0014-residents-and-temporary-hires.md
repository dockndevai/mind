# ADR-0014: Residents stay, temporary hires leave, and hiring prefers residents

Status: accepted (2026-12-02)

## Context

Starting every agent from nothing wastes what earlier jobs taught. Keeping every agent forever wastes resources and clutters the roster.

## Decision

The roster holds residents: agents with a persona, skills, a workspace and a ledger record that persist between jobs. The planner names the seats a job needs. The harness fills each seat with a matching resident whose record is good, and creates a temporary hire from a template only when none fits. At most four helpers per job. Phase-scoped hires end with the phase and job-scoped hires end with the job. A helper whose output the builder needs runs before the builder.

## Consequences

Agents accumulate a track record that informs the next hire. The roster stays small. The planner receives past hire outcomes, so a hiring pattern that failed is not repeated blindly.

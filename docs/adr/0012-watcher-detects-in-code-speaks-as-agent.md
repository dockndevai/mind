# ADR-0012: The watcher detects in code and speaks as an agent

Status: accepted (2026-12-02)

## Context

Unattended jobs stall and agents die. The user wants an agent that keeps an eye on work. An agent that polls is expensive and can be wrong about a fact as simple as whether a process is alive.

## Decision

Split the watcher. A scheduled sweep in the harness detects stalls, dead agents, free queue slots and failing roles, with thresholds in config and one alert per job and kind. A resident agent on the high tier turns findings into messages for the user, answers status questions and proposes what to do. It can ask the harness to pause or cancel a job and cannot change job state itself.

## Consequences

Detection costs no tokens and cannot be argued with. The user still deals with one voice that understands context. Two parts must be kept consistent: every finding the sweep can emit needs a line the agent can explain.

## Amendment (M6)

The messages the watcher sends are written by code, not by an agent. `formatForUser` turns each event into a fixed message and the dispatcher sends it once, so the contract in ARCHITECTURE (what happened first, one concrete question, how to reply) holds for every message, costs no tokens, and cannot drift from what the sweep found. The agent half is the persona: it answers status questions and turns the user's replies into `mind_job_answer`, `mind_job_cancel` and `mind_approval_answer`. The consequence above now reads: every event the sweep can emit has an exact message in the formatter's tests.

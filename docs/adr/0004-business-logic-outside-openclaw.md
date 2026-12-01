# ADR-0004: Business logic lives in services, extensions are adapters

Status: accepted (2026-12-02)

## Context

Task state, policy decisions and memory must survive a Gateway restart and an OpenClaw SDK change.

## Decision

Services under `services/` own state and decisions and expose contracts from `packages/contracts`. An extension translates between OpenClaw's plugin interface and a service. It holds no state of its own.

## Consequences

An SDK change touches adapters only. Services can be tested without a Gateway and can later move to another host. There is one more process to run and supervise.

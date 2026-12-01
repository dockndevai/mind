# ADR-0002: One monorepo with independently versioned packages

Status: accepted (2026-12-02)

## Context

MIND consists of a CLI, shared contracts, several extensions and several services. They change together during early development.

## Decision

All of it lives in one pnpm workspace named `mind`. Packages are published under the npm scope `@openclaw-mind`. Each package keeps its own version and changelog. Turborepo is added when build times call for it, not before.

## Consequences

One clone, one install, one CI run. A cross-package change is a single commit. A package can still be released alone. Splitting a package into its own repository later is possible because nothing imports across package boundaries except through published entry points.

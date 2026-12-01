# ADR-0010: Platform code, MIND home, OpenClaw state and secrets stay apart

Status: accepted (2026-12-02)

## Context

Mixing personal data into the repository or MIND files into OpenClaw's state directory makes backup, upgrade and removal risky.

## Decision

Four locations with one owner each. The repository holds code and templates. MIND home (default `~/mind-home`, chosen at setup) holds config, persona workspaces, projects and runtime state. OpenClaw state stays where OpenClaw keeps it and MIND writes to it only through the `openclaw` CLI. Secrets live in OpenClaw's credential store or the Keychain.

## Consequences

Deleting the repository loses no user data. Uninstalling MIND leaves OpenClaw intact. A persona is added to an existing OpenClaw install as a new agent, so existing agents and channels are untouched.

# ADR-0008: Persona identity is independent of the machine

Status: accepted (2026-12-02)

## Context

The system starts on one Mac and later moves to a server.

## Decision

Persona files, memory and configuration live in MIND home, which can be copied. Setup can run unattended from a config file. A cloud Gateway reaches a local machine only through an outbound connection from a worker on that machine.

## Consequences

Moving to a server is an install plus a copy of MIND home. No inbound shell access to the user's machine is ever required.

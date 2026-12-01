# ADR-0016: Job state is plain files and append-only logs

Status: accepted (2026-12-02)

## Context

The first design put execution records in SQLite. Jobs produce documents, logs and messages that people need to read when something goes wrong.

## Decision

Each job is a directory under MIND home holding its state file, deliverables, timeline, assembled agent instructions, logs and message bus. The ledger and alerts are append-only JSONL. A database is introduced only when a query cannot be answered from these files at acceptable cost. This supersedes the SQLite choice in the first version of ARCHITECTURE.md.

## Consequences

Debugging needs only a file browser. Append-only logs survive concurrent writers and give a complete history. Cross-job queries are scans until volume justifies an index. Old job directories and worktrees need a retention rule, set in M4.

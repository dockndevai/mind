# ADR-0003: Each capability uses the lightest mechanism that fits

Status: accepted (2026-12-02)

## Context

OpenClaw offers configuration, skills, MCP integration and plugins. Building everything as a plugin would tie all of MIND to the least stable interface.

## Decision

Classify every capability before building it, in this order: OpenClaw configuration, skill, MCP server, plugin, service behind a plugin. The table in ARCHITECTURE.md is the rule.

## Consequences

Fewer plugins to keep compatible. Capabilities that are only instructions stay editable Markdown. The classification has to be written down in each story.

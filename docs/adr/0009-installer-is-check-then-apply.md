# ADR-0009: Installation is a list of check-then-apply steps

Status: accepted (2026-12-02)

## Context

Anyone should be able to clone the repository, run one script, answer a few questions and have a working persona. Installs fail halfway, and users run installers twice.

## Decision

`install.sh` checks prerequisites and hands over to `mind setup`. Setup probes the machine, collects answers, and builds an ordered list of steps. Each step has a `check` and an `apply`. Setup skips a step whose check already passes. `mind doctor` runs the checks alone. `mind uninstall` reverses the steps MIND applied. v1 supports macOS and clone-and-run only.

## Consequences

Re-running setup is safe and repairs a partial install. Doctor and setup cannot disagree because they share the checks. Every new capability that needs installing adds a step instead of a paragraph in a README.

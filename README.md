# MIND

Multi-agent Intelligence & Networked Delegation. An agentic operating system built on an unmodified [OpenClaw](https://docs.openclaw.ai).

You talk to one persistent agent that you name. It plans work, assembles specialist agents for each project, verifies the results, and asks you before anything consequential.

## Status

Milestone M0 is in progress: local install, first persona, Telegram. See the [roadmap](ARCHITECTURE.md#roadmap).

## Install

macOS only for now.

```bash
git clone git@github.com:dockndevai/mind.git
cd mind
./install.sh
```

The script checks prerequisites and starts `mind setup`, which asks a few questions and configures everything else. It is safe to run again.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) describes the design.
- [docs/adr](docs/adr) records the decisions behind it.

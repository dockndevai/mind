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

## Hearing from MIND

When your channel is WhatsApp or Telegram, MIND messages you in that chat when a job needs you, an approval is waiting, a phase stalls for 90 minutes or an agent dies, and when a job ends. Each message ends with a question and how to reply. Reply in your own words: your agent turns `approve <job-id>`, `answer <job-id> <text>`, `cancel <job-id>` and `approve <request-id>` into the matching action. Setup asks whether you want this (`notify` in `mind.config.json`, on by default for those channels).

```bash
mind notify test --dry-run   # print what OpenClaw would send, deliver nothing
mind notify test             # send one test message to yourself
mind watch --install-service # write ~/Library/LaunchAgents/ai.mind.watcher.plist
```

Messages from a job come from the process that runs it. Stalls, dead agents and approvals come from the watcher, which `--install-service` sets up to run at login. It only writes the file. To start it, and to stop it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.mind.watcher.plist
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.mind.watcher.plist
```

Register a repository as a project with `mind project add <name> --repo <path>`, so jobs started there belong to it. `mind projects` lists them.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) describes the design.
- [docs/adr](docs/adr) records the decisions behind it.

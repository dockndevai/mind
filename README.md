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

## Orchestrators

You talk only to an orchestrator: an agent with its own name and role (Banner for general work, Bruce for issue triage). It decides whether to answer, to start a job, or to report on one, and follows each job through. Setup creates the first. Add or remove others any time:

```bash
mind orchestrator add --answers bruce.json   # {"name": "Bruce", "role": "triage incoming issues", "channel": "telegram"}
mind orchestrator list
mind orchestrator remove bruce               # undoes what it added; its workspace is kept
```

Each orchestrator has its own workspace, OpenClaw agent, tools, model and channel. A WhatsApp account routes to one agent, so a second orchestrator on WhatsApp needs its own linked account (`"account": "<id>"`) or another channel. Jobs run from a copy of the `mind` CLI that setup bundles into `<MIND home>/runtime`, so the Gateway never needs to read this checkout.

## Hearing from MIND

When an orchestrator has a WhatsApp or Telegram channel, the orchestrator that started a job tells you in that chat when the job needs you, an approval is waiting, a phase stalls for 90 minutes or an agent dies, and when it ends. MIND runs the orchestrator's own turn with delivery, so the message is in its voice and lands in the session you chat in, and your reply has context. It settles what it can itself and asks you only when it must. Each message ends with a question and how to reply, and your reply can be in your own words. The address is the first `allowFrom` entry of the channel in OpenClaw, which for WhatsApp in self-chat mode is your own number; set `notifyTarget` in the setup answers to use another. `notify` in `mind.config.json` is `orchestrator` (the default for those channels), `direct` (plain text through `openclaw message send`, with no agent turn) or `none`. If an orchestrator's turn fails, the plain text is sent instead.

```bash
mind notify test --dry-run   # print what would run, deliver nothing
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

## Licence

MIND is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [ADR-0020](docs/adr/0020-apache-2-0-licence.md).

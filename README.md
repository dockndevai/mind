# MIND

Multi-agent Intelligence & Networked Delegation. An agentic operating system built on an unmodified [OpenClaw](https://docs.openclaw.ai).

![A chat message asks for dark mode on a shop site. MIND plans, checks the plan, builds, asks once before running npm install, runs the tests, reviews, reports the cost and pushes after a yes. The next job is told what stopped this one.](docs/assets/mind-promo.gif)

<sub>An illustration of a typical job, sped up. [Watch it as a video](docs/assets/mind-promo.mp4).</sub>

You talk to one persistent agent that you name. It plans work, assembles specialist agents for each project, verifies the results, and asks you before anything consequential.

## What MIND does for you

You send a message such as "add a dark mode to the shop site". MIND does the rest and comes back when it needs you.

| You used to | MIND does it for you |
|---|---|
| Sit with an AI tool and steer each step | Takes the goal in chat (WhatsApp, Telegram), tells you the expected time and cost, and runs the job |
| Check the AI's plan and code yourself | Has a planner, a plan reviewer, a builder and a separate reviewer. The reviewer never uses the builder's model |
| Trust "it works" | Runs the plan's test commands itself before a job counts as done, and says so when it could not |
| Watch for permission prompts | Runs safe commands, refuses dangerous ones, and asks you in chat about the rest. "yes" or "no" is enough |
| Find out the cost later | Holds each job to a budget and each day to a cap, and stops to ask before it goes over |
| Teach an agent your tools and frameworks | Gives each agent the skills its work needs, and finds new ones on [skills.sh](https://skills.sh). Each is reviewed first, and an unknown publisher needs your yes |
| Explain the same problem again | Remembers what stopped earlier jobs, why and what fixed it, and tells the next agents |
| Look up what is going on in each project | Knows your repositories, jobs, decisions and issues, and answers questions across them |
| Remember routine work | Runs it on a schedule, sorts new GitHub issues, and watches your computer's health |

Job agents never push, merge or deploy. A push happens only when you say so.

### MIND, Claude Code and Cursor

MIND does not replace Claude Code. It runs on it: Claude Code does the coding, and MIND manages the work around it.

| | Claude Code | Cursor | MIND |
|---|---|---|---|
| What it is | A coding agent | A code editor with AI agents | A manager for a team of Claude Code agents |
| Main place you use it | Terminal, editor, desktop, web | The editor, also web | A chat with one agent that you name |
| How a task runs | An agent works, with subagents when useful | An agent works in the editor or the cloud | Fixed steps: plan, plan review, build, tests, review |
| While you are away | Cloud sessions and scheduled tasks | Cloud agents and automations | Jobs and schedules on your own machine |
| Memory | Project instructions and saved notes | Project rules | One record of jobs, problems, costs and decisions across all your projects |
| Runs when your computer is off | Yes, in the cloud | Yes, in the cloud | No. The machine that runs the job must be on |
| Who maintains it | Anthropic | Cursor | You: it is open source |

Use **Cursor** when you write the code and want help as you type. Use **Claude Code** when you want to work through a problem together. Use **MIND** when you want to hand work over and be asked only when it matters.

MIND is not the best choice for a very small edit: every job is planned and reviewed, so it takes longer and costs more than asking Claude Code directly.

Claude Code and Cursor change often. This was checked in December 2026 against the [Claude Code overview](https://code.claude.com/docs/en/overview) and [Cursor's cloud agents](https://cursor.com/cloud) and [automations](https://cursor.com/blog/automations).

## Status

MIND works today for one person on a Mac, and is in daily use there. It is still young, so expect rough edges.

- **Works:** install and setup, WhatsApp, jobs with planning, real tests and review, approvals and budgets in chat, memory and learning from past problems, projects, schedules, issue triage, and health checks.
- **Built, tested less:** Telegram (not yet tried with a real bot), Linux, and running jobs on another machine. On Ubuntu 24.04 the install, OpenClaw, the watcher and jobs sent from a Mac are tested, but no job there has yet run with a signed-in Claude Code.
- **Not there yet:** several users on one install.

See the [roadmap](ARCHITECTURE.md#roadmap).

## Install

macOS or Linux. On Linux the job sandbox needs `bubblewrap` and `socat` (`sudo apt-get install bubblewrap socat`), and Ubuntu 24.04 also needs an AppArmor profile for `bwrap`; `mind doctor` checks both and says how to fix them. If npm may not write to its global folder, give it one of yours first (`npm config set prefix ~/.npm-global`, and put `~/.npm-global/bin` on your `PATH`). On a small machine, such as 2 cores and 4 GB, the first setup takes about 20 minutes. Then start OpenClaw with `openclaw gateway install`, and run `loginctl enable-linger "$USER"` once so it keeps running after you log out.

```bash
git clone https://github.com/dockndevai/mind.git ~/code/mind
cd ~/code/mind
./install.sh
```

The script checks prerequisites, installs OpenClaw when it is missing or too old, and adds the `mind` command, and starts `mind setup`, which asks a few questions and configures everything else. It is safe to run again. MIND's agents run on Claude Code, so install it and sign in with `claude auth login` first.

To update later, run `git pull` and `./install.sh --config <your answers file>` while no job is running. See [Updating MIND on this Mac](ONBOARDING.md#updating-mind-on-this-mac).

### Set up with a coding agent

Paste this into Claude Code, Cursor, Codex or any other coding agent with a shell:

```text
Install MIND on this Mac for me. Clone https://github.com/dockndevai/mind.git into ~/code/mind
(use the clone if it is already there), read AGENTS.md and ONBOARDING.md in it, and follow
ONBOARDING.md from step 0 to the finish check. Ask me before you change anything.
If git is missing, have me run xcode-select --install first.
```

The agent checks the machine, installs what is missing, asks one short questionnaire (agent name, channel, MCP servers, guardrails, spend caps), sets everything up when you say yes, and tests it. You sign in, scan the WhatsApp QR code and type your own passwords and number. In a clone that is already open, `/onboard` does the same in Claude Code. See [ONBOARDING.md](ONBOARDING.md). To copy an existing setup, run `mind export ~/mind-bundle` on the old Mac and give the folder to the agent on the new one. The bundle has no tokens or phone numbers.

## Orchestrators

You talk only to an orchestrator: an agent with its own name and role (Banner for general work, Bruce for issue triage). It decides whether to answer, to start a job, or to report on one, and follows each job through. Setup creates the first. Add or remove others any time:

```bash
mind orchestrator add --answers bruce.json   # {"name": "Bruce", "role": "triage incoming issues", "channel": "telegram"}
mind orchestrator list
mind orchestrator remove bruce               # undoes what it added; its workspace is kept
```

Each orchestrator has its own workspace, OpenClaw agent, tools, model and channel. A WhatsApp account routes to one agent, so a second orchestrator on WhatsApp needs its own linked account (`"account": "<id>"`) or another channel. Jobs run from a copy of the `mind` CLI that setup bundles into `<MIND home>/runtime`, so the Gateway never needs to read this checkout.

## Watching jobs work

Each agent a job runs is a Claude Code session named `MIND: <job title> (<agent>)`, and OpenClaw lists it with your other Claude Code sessions. For who is working on what, ask the orchestrator in chat, or run:

```bash
mind job status <id>
```

## Hearing from MIND

When an orchestrator has a WhatsApp or Telegram channel, the orchestrator that started a job tells you in that chat when the job needs you, an approval is waiting, a phase stalls for 90 minutes or an agent dies, and when it ends. MIND runs the orchestrator's own turn with delivery, so the message is in its voice and lands in the session you chat in, and your reply has context. It settles what it can itself and asks you only when it must. Each message ends with a question and how to reply, and your reply can be in your own words. The address is the first `allowFrom` entry of the channel in OpenClaw, which for WhatsApp in self-chat mode is your own number; set `notifyTarget` in the setup answers to use another. `notify` in `mind.config.json` is `orchestrator` (the default for those channels), `direct` (plain text through `openclaw message send`, with no agent turn) or `none`. If an orchestrator's turn fails, the plain text is sent instead.

```bash
mind notify test --dry-run   # print what would run, deliver nothing
mind notify test             # send one test message to yourself
mind watch --install-service # write the watcher's user service: a launchd agent on macOS, a systemd unit on Linux
```

Messages from a job come from the process that runs it. Stalls, dead agents and approvals come from the watcher, which `--install-service` sets up to run at login. It only writes the file. To start it, and to stop it, on macOS:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.mind.watcher.plist
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.mind.watcher.plist
```

and on Linux (it writes `~/.config/systemd/user/mind-watcher.service`):

```bash
systemctl --user daemon-reload && systemctl --user enable --now mind-watcher.service
systemctl --user disable --now mind-watcher.service
loginctl enable-linger "$USER"   # once, so it keeps running after you log out
```

Register a repository as a project with `mind project add <name> --repo <path>`, so jobs started there belong to it. `mind projects` lists them.

## Running a project's jobs on another machine

A project can run its jobs on a worker: another Mac or Linux machine that holds the repository and the Claude Code login. The worker connects out to your machine, so it needs no open port and gives you no shell on it. The worker needs Node, git and the Claude Code CLI, and no checkout of MIND or OpenClaw ([ADR-0019](docs/adr/0019-remote-workers-connect-out-over-a-small-mind-protocol.md) says why it is not OpenClaw's node host).

```bash
# on your machine (the coordinator)
mind worker add build1 --token-file ~/build1.token   # shows the token once, or writes it to a file (mode 600)
mind worker serve --bind <an address build1 can reach>   # loopback unless you say; add --tls-cert and --tls-key for HTTPS
mind project add app --worker build1                     # app's jobs now run on build1

# on build1: unpack the runtime built here by `node scripts/build-worker-runtime.mjs <dir>` into ~/mind-home/runtime
mind project add app --repo ~/src/app
mind worker connect --url http://<that address>:4710 --token-file ~/build1.token   # saved; later runs need no flags
mind worker status                                       # checks Claude Code, the Linux sandbox, the address and the token
```

Then start jobs as usual (`mind job new --project app --title "..."`, or ask the orchestrator). They run on `build1`, in its own MIND home and checkout. `mind job status`, the tools and the office show them here, you hear about them through the orchestrator, and your answers, approvals and cancels reach the job. Branches stay in the repository on `build1`. Use plain HTTP only on loopback, a private network or a tunnel; the worker and `mind worker serve` warn otherwise. `mind worker list` and `mind doctor` show which workers are connected. `scripts/worker-e2e.sh` runs the whole path against a second MIND home on this machine, or against a Multipass VM with `scripts/worker-e2e.sh vm`.

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) describes the design.
- [docs/adr](docs/adr) records the decisions behind it.

## Licence

MIND is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [ADR-0020](docs/adr/0020-apache-2-0-licence.md).

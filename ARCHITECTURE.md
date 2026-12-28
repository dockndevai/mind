# MIND architecture

MIND (Multi-agent Intelligence & Networked Delegation) is an agentic operating system built on an unmodified [OpenClaw](https://docs.openclaw.ai). A user talks to one or more persistent orchestrating agents over a chat channel. Each one plans work, assembles a team of specialist agents per project, runs the work through a verification loop, and asks the user before anything consequential.

This document describes the target design and marks what exists today. Decisions with lasting consequences are recorded in [docs/adr](docs/adr). Work is tracked as GitHub milestones M0 to M7 and their issues.

## Terms

| Term | Meaning |
|---|---|
| MIND | The platform in this repository. |
| Orchestrator | An agent a user talks to. A user configures one or more, each with its own name and role (Banner for general work, Bruce for issue triage). MIND never hardcodes a name. |
| Persona | The name code and policy use for an orchestrator (the `persona` role). Where this document says the persona, it means any orchestrator. |
| Resident | An agent that has moved in: it has a persona, skills, a workspace and a track record, and stays between jobs. |
| Hire | A resident or a temporary agent assigned to one job. Temporary hires leave when their scope ends. |
| Job | One unit of work (a feature, a review, a cleanup) moving through a fixed sequence of phases. |
| Harness | The deterministic code that owns job state, starts agents and checks their output. It is not an agent. |
| Watcher | The resident that keeps an eye on running work and tells the user when something is stuck. |
| Extension | An independently versioned MIND package that plugs into OpenClaw. |
| MIND home | The user-chosen directory that holds everything MIND owns on a machine. |

## System overview

```mermaid
flowchart TD
    U[User] -->|WhatsApp or Telegram| GW
    U -->|browser| UI[OpenClaw Control UI]
    UI --> GW

    subgraph OC[OpenClaw, upstream and unmodified]
        GW[Gateway: channels, sessions, routing]
        P[Orchestrator agents]
        GW --> P
    end

    subgraph EXT[MIND extensions, loaded by OpenClaw]
        CORE[mind-core]
        MEM[mind-memory]
        AG[mind-agents]
        POL[mind-policy]
        EXE[mind-execution]
        PRJ[mind-projects]
        OBS[mind-observability]
        BUD[mind-budget]
    end

    subgraph SVC[MIND services, independent of OpenClaw]
        ORCH[orchestration: task state machine]
        POLS[policy: permissions and approvals]
        MEMS[memory: records and retrieval]
        EXES[execution: worktrees and runs]
    end

    P --> EXT
    AG --> ORCH
    EXE --> EXES
    POL --> POLS
    MEM --> MEMS
    EXES --> CC[Claude Code runs: claude -p, sandboxed]
    EXES --> WT[Git worktrees]
    POLS -->|approval request| GW
```

Three ownership boundaries hold the design together.

1. **OpenClaw owns the agent platform.** Gateway, channels, sessions, agent lifecycle and the Control UI. MIND configures these and never patches them.
2. **MIND owns its capabilities.** Each one ships as an extension. An extension is a thin adapter. It translates between OpenClaw's plugin interface and a MIND service.
3. **MIND services own the business logic.** Task state, policy decisions and memory records live in services with their own contracts. If OpenClaw changes its plugin SDK, only the adapters change.

## Layers

| Layer | Responsibility | Provided by |
|---|---|---|
| Interaction | Human communication | OpenClaw channels (WhatsApp and Telegram), Control UI |
| Orchestration | Orchestrators, delegation, agent lifecycle | OpenClaw agents plus `mind-agents` and `mind-execution` |
| Intelligence | Reasoning and coding | Claude Code CLI as the orchestrators' model backend, and `claude -p` runs for job agents (ADR-0018) |
| Execution | Running tasks in isolation | `mind-execution`, Git worktrees, Claude Code's sandbox |
| Governance | Permissions, approvals, budgets, memory, audit | The policy service, the harness, `mind-memory`, OpenClaw exec approvals |

## Choosing a delivery mechanism

Every capability is classified before it is built. The first row that fits wins.

| If the capability is | Deliver it as |
|---|---|
| Already supported by OpenClaw | Configuration written by `mind setup` |
| Instructions or a procedure an agent follows | A skill |
| A tool that talks to an external system | An MCP server |
| Behaviour inside the Gateway (tools, hooks, commands) | An OpenClaw plugin under `extensions/` |
| Durable state or a decision that must survive a Gateway restart | A service under `services/`, reached through an extension |

A plugin is never the only barrier in front of a privileged operation. The policy service decides, and the execution service refuses to run what policy has not allowed.

## Repository layout

One pnpm workspace. Packages are published under the npm scope `@openclaw-mind`. Each package has its own version and changelog.

```text
mind/
├── install.sh              entry point: checks prerequisites, runs `mind setup`
├── apps/
│   └── mind-cli/           the `mind` command: setup, doctor, upgrade, uninstall
├── packages/
│   └── contracts/          shared types and schemas
├── extensions/             OpenClaw plugins
│   ├── mind-core/          the mind_status, mind_machine_scan and mind_repo_find tools, and the template for new extensions
│   └── mind-memory/, mind-agents/, mind-execution/, mind-projects/, mind-observability/, mind-budget/, mind-schedules/, mind-ops/, mind-graph/
├── services/               memory, agents, harness, policy, notify, inventory, graph
├── skills/                 specialist role definitions (from M3)
├── templates/
│   ├── workspace/          orchestrator workspace files rendered by setup
│   ├── roles/              the role templates job agents start from (M4)
│   └── presets/            resident presets for `mind residents seed`
└── docs/
    ├── adr/
    └── development/        how to write an extension
```

Directories appear when the milestone that needs them starts. The tree above marks which milestone that is.

## Extensions

An extension is an OpenClaw plugin under `extensions/<name>/`: TypeScript, built to JavaScript, with a manifest generated from its code. `extensions/mind-core` is the first and doubles as the template. [docs/development/extensions.md](docs/development/extensions.md) says how to copy it.

Setup owns the install. The `mind-extensions` step walks a registry in `apps/mind-cli/src/extensions.ts` (`{ name, path, configFor }`) and, for each row, installs the built package, sets its config for this MIND home and enables it. It records what it installed so `mind uninstall` removes only that. `mind doctor` runs the same check, which also loads each extension and fails with the load error and a fix.

Twelve extensions exist. `mind-core` has `mind_status`, `mind_machine_scan` and `mind_repo_find`. It also keeps an orchestrator's own chat for talking: a `before_tool_call` hook refuses `browser` there and says to start a helper, because work in the chat makes the user wait. Helpers and scheduled turns keep the tool, and agents MIND did not set up are not touched. `mind-memory` has the lesson, decision, ledger and routing tools. `mind-agents` has the roster, skill and hiring tools, `mind_skill_review`, `mind_skill_find` and `mind_skill_add` among them. `mind-execution` has the job tools, `mind_job_estimate` and `mind_approval_answer`. `mind-projects` has `mind_projects`, `mind_project_add`, `mind_project_board`, `mind_project_create`, which makes a new empty repository in the user's home and registers it, and `mind_repo_create`, which puts a registered project on the user's GitHub as a private repository through their `gh` login. It scans every commit for secrets first, and cannot make a repository public, change one or delete one. `mind-observability` has `mind_cost` and `mind_whos_doing_what`. `mind-budget` has the read-only `mind_budget`. `mind-learning` has `mind_reflected_lessons` and `mind_reflect`. `mind-triage` has `mind_triage_run`, `mind_triage_queue` and `mind_triage_act`. `mind-schedules` has `mind_schedules`, `mind_schedule_add`, `mind_schedule_update`, `mind_schedule_remove` and `mind_schedule_run_now`. `mind-ops` has `mind_system_health`, `mind_system_report`, `mind_ops_fix` and `mind_docker_cleanup` (see System steward), which removes unused Docker images after the user's yes and keeps any it cannot show a registry still serves. `mind-graph` has the read-only `mind_graph_find`, `mind_graph_neighbors`, `mind_graph_similar_jobs` and `mind_problems` (see Ontology and graph). There is no separate `mind-policy` extension. The office view (`mind office`) reads each OpenClaw agent's session store directly, read-only, once a second. It falls back to the `openclaw` command, about 2 seconds a call, when the store cannot be read, and checks the Gateway every 10 seconds. `mind-execution` spawns the `mind` CLI that setup installs in `<MIND home>/runtime`.

## System steward

Jobs have the watcher. The system under them (the Gateway, the chat channel, MIND's plugins, the disk) had nobody. `services/ops` (`@openclaw-mind/ops`) is that someone: deterministic checks, a short list of safe fixes and a morning report. No model is involved, so it cannot be talked out of a finding.

- **Checks.** `CHECKS` is a table of `{ id, title, area, run(ctx) }`, each returning `ok`, `warn` or `fail` with a detail, the id of a safe fix if one exists, and otherwise the exact command for the user. The rows cover the Gateway, the chat channel (linked and connected), every MIND plugin (installed, enabled, loaded, its declared tools registered), the watcher's heartbeat (`state/watcher/last-report.txt`), jobs parked for the user for more than six hours or in one phase for more than four, worktrees of ended jobs past retention, the day's spend at 80% and 100% of the cap, free disk (`ops.diskWarnGb`, `ops.diskFailGb`), memory pressure and swap in use (over 12 GB), the last reflection (failed, or none for two days), library skills that keep failing, residents with a poor ledger, stale locks, logs and state files over their size, and the machine scan. A check that throws or takes more than 90 seconds is a `fail` for that check only. The plugin check loads each plugin, so it runs at most hourly; the rest follow `ops.checkEveryMinutes`. The battery is `urgent`: it is read on every sweep and told before the other checks run. A disk, memory or battery reading that fails leaves the last result standing for up to an hour.
- **Probes.** The checks read MIND's own files directly. What they cannot read themselves (OpenClaw's Gateway, channel and plugin state, the live machine numbers, the harness's prune and the machine scan) comes through `OpsProbes`, which the CLI fills in from the `OpenClaw` port and `liveSnapshot`. Tests give fakes.
- **Results.** `state/ops/health.json` has the latest result of every check, when it ran and since when it has had that status. Each non-ok check holds one alert in the watcher's own alert store (`state/watcher/alerts.jsonl`, subject `ops:<check>`, kind `ops_warn` or `ops_fail`), raised when it turns bad and cleared when it is ok. The notices are derived from the open alerts and from the recoveries `health.json` keeps for a day, and go through the dispatcher, which sends each once: the user is told once when something breaks and once when it recovers. With `ops.tell` at its default `needs_user`, only a failure, or a warning just the user can act on (jobs waiting, disk, battery, chat channel), is sent, and recoveries are not. `all` sends everything. A send that failed is tried again on the next sweep, because the alert is still open. A change between warn and fail is a new message about the same check.
- **Safe fixes.** `SAFE_FIXES` is fixed: `clear-stale-locks` (a lock under `state/` whose owner pid is dead or from before the last boot, or a lock directory nobody has held for ten minutes; a live owner's lock is never touched), `prune-worktrees` (the harness's own prune), `rotate-logs` (a `.log` of MIND's own over 20 MB is cut to its last 5000 lines in place; records such as `.jsonl` are only reported) and `rescan-machine`. `ops.autoFix` in `harness.json` lists the ones the watcher applies by itself (default: the first three), and an id outside the registry is ignored there and refused everywhere else. The steward does not restart the Gateway, kill a process, change OpenClaw's configuration, or delete a user's data, repository or branch, and sends nothing outward except notices to the owner. A fix applied by the watcher is not repeated for six hours if it did not clear the check. Every applied fix is a line in `state/ops/fixes.jsonl`.
- **The watcher's turn.** After each sweep `mind watch` calls `opsTick` without waiting for it. It reads the battery, runs the checks when `checkEveryMinutes` (5; `null` turns them off) have passed, applies the allowed fixes, sends what is current (one new message a turn before the checks run or after, so a slow delivery never holds up the next battery reading), and once per local day at or after `reportHour` (8; `null` turns it off) sends the morning report. The report has the health section (only what is not ok, with how to fix it, and what the steward fixed overnight), yesterday's jobs (done, cancelled, parked, failed), spend yesterday and over the week before, lessons added overnight, what waits for the user (parked jobs, pending approvals, `state/triage/queue.json` items with status `new`) and the last outcomes in `state/schedules/runs.jsonl`. Those last two files belong to other work and are read defensively: a missing or unreadable file is a missing section. The date is recorded in `state/ops/report.json` once the report was delivered, so a failed send is tried again and a delivered one is not repeated.
- **Commands.** `mind ops check [--json]` runs every check, prints each and exits 1 if one failed; it looks and fixes nothing. `mind ops report [--send]` prints the report now, and sends it with `--send`. `mind ops fix <id>` applies one safe fix. The `mind-ops` plugin offers `mind_system_health` (the latest result, or a fresh `mind ops check` with `fresh`), `mind_system_report` and `mind_ops_fix`, which run the CLI copy in MIND home and take only ids from the safe registry. Scheduled work calls `mind ops check` and `mind ops report` by those names.

## Where things live on a machine

MIND keeps four locations apart so that each can be backed up, upgraded or removed without touching the others.

| Location | Default | Owner | Contents |
|---|---|---|---|
| Platform code | wherever the repo is cloned | MIND | This repository. No user data. |
| MIND home | `~/mind-home`, asked at setup | MIND | `mind.config.json`, orchestrator workspaces, the installed `mind` runtime, project worktrees, runtime state |
| OpenClaw state | `~/.openclaw` | OpenClaw | Gateway config, credentials, sessions. MIND writes here only through the `openclaw` CLI. |
| Secrets | OpenClaw credential store (the macOS Keychain where there is one) | OpenClaw | Bot tokens, model credentials. Never in the repo, MIND home config or memory files. A worker's token is the one secret MIND keeps itself: `state/worker-link.json` on the worker (mode 600), and only its hash on the coordinator. |

MIND home is laid out by purpose:

```text
<MIND home>/
├── mind.config.json        setup answers and the list of orchestrators, no secrets
├── runtime/                a bundled copy of the `mind` CLI and its templates, which jobs run from
├── agents/
│   ├── <orchestrator-id>/  OpenClaw agent workspace: AGENTS.md, SOUL.md, IDENTITY.md, USER.md, MEMORY.md, memory/ (machine.md and repos.md from the machine scan)
│   ├── <resident-id>/      PERSONA.md and workspace/ of a resident (M3)
│   └── .archive/           residents who moved out, kept whole
├── skills/                 the skill library: <name>/SKILL.md and index.json (M3)
├── tiers.json              which model each tier runs (M4)
├── machine.json            optional: where `mind machine scan` looks for repositories
├── harness.json            time limit, budget per agent, watcher thresholds (M4), job budgets and sandbox (M5), days before old worktrees are pruned, work mode, how much the user hears while jobs run (`notify`), which GitHub repositories to triage (`triage`)
├── projects/
│   └── <project>/          project.json (the registry entry, M6), policy.json (M5) and, for worktree-mode jobs, worktrees/<job>/<agent>/ (M4)
└── state/                  stop.json (kill switch), ledger, lessons, decisions, routing.jsonl, triage/ (queue and the issues seen), roster, hire-archive.jsonl, jobs/<id>/, watcher/ (from M2), ops/, graph/ (nodes.jsonl, edges.jsonl, meta.json), schedules.json and schedules/ (runs.jsonl, logs/), approvals/, audit.jsonl (M5), notify/ (M6), workers/ and worker-link.json (M7), machine/repos.json
```

The runtime exists because, on macOS, a Gateway started by launchd cannot read a checkout under `~/Documents`, `~/Desktop` or `~/Downloads`. On Linux it still keeps jobs independent of the checkout, and it is the only part of MIND a worker machine needs (see Remote workers). The `mind-runtime` setup step bundles the built CLI with esbuild and writes it and the templates into `runtime/`. It reinstalls them when the build changes. The `mind-extensions` step sets `mind-execution`'s `mindCli` to `runtime/main.js`.

## Machine inventory

An orchestrator that does not know the user's Mac guesses where a project lives and clones it a second time. `mind machine scan` (`services/inventory`, `@openclaw-mind/inventory`) tells it. It writes `machine.md` and `repos.md` into each orchestrator workspace's `memory/` folder, dated at the top and overwritten each scan, and `state/machine/repos.json` for tools. A workspace folder that does not exist yet is skipped.

- **machine.md.** Model, chip, macOS, cores, memory, uptime and load, memory pressure, disk use per volume, the largest folders in the home directory (`Library` left out, a time budget on `du`), apps, Homebrew formulae and casks, versions of the usual runtimes and CLIs, and the ten busiest processes by CPU and by memory. Every probe runs without a shell, with a short timeout, and falls back to `unavailable`. A permission error never fails the scan. Processes are listed by executable name only, so no argument or environment variable can reach the files, and file contents are never read.
- **repos.md and repos.json.** Every git repository under the roots (the home directory by default, 4 levels deep, `roots` and `maxDepth` in `<MIND home>/machine.json` or `--root` on the command), newest commit first: path, origin URL with credentials, query and fragment removed, branch, upstream, ahead and behind, dirty count, last commit, and the MIND project that registered it. Linked worktrees (a `.git` file), submodules and nested repositories are marked. `Library`, `node_modules`, caches, build output and MIND's own job worktrees are skipped.
- **Tools.** `mind_machine_scan` refreshes now and returns the paths and counts. `mind_repo_find` matches a project name loosely against folder names, origin repository names and path parts, and returns the best checkouts with branch, dirty state and last commit. The orchestrator calls it before it clones or creates anything. The scan can be a day old, so each match also has `unpushed`, read from git at that moment: the local branches with commits on no remote branch. Commits pushed under another branch's name count as pushed. `mind_job_status` gives the same for a job that ended.
- **Live numbers.** The scan is daily, so `mind_machine_live` (and `mind machine live`) reads the present through `liveSnapshot` in `services/inventory`: disk per volume, memory pressure and swap, load, the top 5 programs by CPU and memory, battery, thermal state and uptime. It runs a fixed set of read-only commands with a 5-second timeout each, in parallel, and a section whose command fails is `unavailable`. The orchestrator's exec allowlist still denies `df` and `top`.
- **Keeping it fresh.** `rescanIfStale` rescans when the last scan is older than 24 hours. The watcher calls it after each sweep without waiting for it.

## Installation

Installation is a product feature, not a release chore. The path is the same for the first user and every later one.

```mermaid
flowchart LR
    A[git clone] --> B[./install.sh]
    B --> C{prerequisites}
    C -->|missing| D[explain and stop, or install with consent]
    C -->|ok| E[mind setup]
    E --> F[ask questions]
    F --> G[build a plan of steps]
    G --> H[apply each step]
    H --> I[mind doctor]
```

`install.sh` is deliberately small. It checks for macOS or Linux, git, Node and pnpm, builds the CLI, and hands over to `mind setup`. All logic lives in the CLI, where it is typed and tested.

`mind setup` works in three phases.

1. **Probe.** Read the machine: Node version, whether OpenClaw is installed and at what version, whether Claude Code is logged in, whether a Gateway is running, whether a MIND home already exists.
2. **Ask.** Collect answers: the first orchestrator's name, role and channel, MIND home directory, access profile. A config file can supply the same answers for an unattended run.
3. **Apply.** Turn probe results and answers into an ordered list of steps. Each step has a `check` that reports whether the machine is already in the desired state and an `apply` that gets it there. Setup runs `check` first and skips steps that are already satisfied.

Because every step is check-then-apply, setup can be run again after a failure or an upgrade and converges on the same result. `mind doctor` runs the checks alone and reports. `mind uninstall` removes what MIND added and leaves OpenClaw working.

`mind orchestrator add|list|remove` manages further orchestrators. `add` reads a file (`{ "name", "role", "channel" }`, optionally `id`, `model` and `account`) or asks, then converges the home with the new list. Steps that belong to one orchestrator run once per orchestrator, each with its own `applied` and `restore` records. `remove` undoes exactly what that orchestrator's steps added. A config with the older single `persona` answer reads as a list of one.

### Existing OpenClaw installs

Setup never replaces an OpenClaw install it did not create. If OpenClaw is present, setup compares its version with the minimum that MIND supports and stops with an upgrade instruction when it is too old. If the version is acceptable, setup adds each orchestrator as a new OpenClaw agent with its own workspace and channel binding. Existing agents, channels and bindings are left as they are.

## Orchestrators

An orchestrator is an OpenClaw agent whose workspace sits under `<MIND home>/agents/<id>/`. The user configures one or more in `mind.config.json`, each with an id, a name, a role, a channel and a model. Each has its own workspace, OpenClaw agent, MIND tools, model routing and channel binding (ADR-0017).

Every orchestrator works the same way, and its role decides what it focuses on. It replies at once when it starts work, follows it through every notice until it ends, and never leaves a message unanswered while work runs. It does not poll. It checks `mind_job_status` when the user asks.

### Lanes and models

The orchestrator puts each message in one lane:

| Lane | For | Model |
|---|---|---|
| Self | Questions, quick lookups, one or two steps | The orchestrator's own (Sonnet by default) |
| Helper | Gathering and reading: research, searches, long documents, browsing | OpenClaw sub-agent on the helper model (Haiku) |
| Advisor | A plan or a decision that is hard to undo | Sub-agent on the advisor model (Opus), asked for the plan, not the work |
| Job | Any change to a git repository | MIND job: planner and reviewers on the high tier, builder on a lower one |

The stronger model decides and the cheaper ones carry out. Helpers and the advisor are OpenClaw's own `sessions_spawn`, which takes a model per spawn. The `orchestrator-delegation` setup step makes that possible for the orchestrator alone: it routes the helper and advisor models through the same Claude Code login as the orchestrator's model, gives the agent its own `modelPolicy` (an agent without one inherits the default policy, which may name some other model), and sets its `subagents.model` to the helper model. OpenClaw takes sub-agent limits only for all agents at once, so MIND leaves them at OpenClaw's defaults (five children per session, archived an hour after they finish) and the orchestrator passes a 15-minute `runTimeoutSeconds` on each spawn. Settings are merged into what the user has, and undo restores what was there.

Before any lane but the obvious one, the orchestrator asks `mind_route_advice` how that kind of task went before. After the task it writes one `mind_route_record`. The routing record is how it learns which lane and model suit which work (see Memory).

### Context

Work never starts from the orchestrator's conversation. It starts from a brief the orchestrator writes: goal, what done looks like, constraints, the user's words that matter, links and file paths, decisions in force and related running work. Large material is passed by path and read by a helper, so only summaries travel upward. A helper gets the whole conversation (`context: "fork"`) only when the conversation is the material.

- **Helpers** report to the orchestrator, which passes on only what the next one needs. Helpers do not message each other: one could otherwise steer another with text it read on a web page.
- **Jobs** get the brief as `brief.md`, which every agent on the job receives. A change of mind mid-job goes to `mind_job_brief`, which updates the brief and tells the team. An agent that resumes its session is told what the brief gained since it last started. Agents on one job talk over the job's bus (Meeting, below). A job sees the other running jobs on its repository, and one whose plan touches the same files as another stops for the user.

Context has a lifecycle, and each stage holds less than the one before:

| Stage | Where | Ends by |
|---|---|---|
| Live | The orchestrator's session; each helper's and job agent's own run | The orchestrator's chat is compacted at 200,000 tokens and never reset; a helper is archived as soon as it has reported; a job agent exits, and the job's download caches go with it |
| Handed off | Briefs, `brief.md`, helper and job reports | Kept with the job; the orchestrator keeps only the summary |
| Per project or topic | Work notes, `memory/work/<name>.md` | The ten newest pieces of work are kept; the orchestrator rewrites "Where it stands" |
| Day to day | `memory/` daily notes, written as things happen; the session-memory hook saves the last turns at a reset | Searched with `memory_search`; recalled by active memory |
| Durable | `MEMORY.md`, lessons, decisions, ledger, routing record, the memory wiki | Promoted by OpenClaw's nightly dreaming pass; pruned when no longer true |
| Archived | Job directories, branches, transcripts | Kept for reading, never loaded. Worktrees of worktree-mode jobs ended 14 days ago are pruned |

OpenClaw does not reset a Claude Code session by default, and Claude Code does the compacting, so the orchestrator writes decisions down as they happen rather than relying on a flush before compaction. `CHAT_CONTEXT_TOKENS` sets when: OpenClaw passes the model's `contextTokens` to Claude Code as its compaction window.

**Work notes** keep one project's context apart from another's and carry it from one agent to the next (`work-notes.ts`, and `helpers.ts` in `mind-execution`). There is one file per project or topic, in the orchestrator's own memory, so `memory_search` finds it too.

- **Written by MIND.** A job is added with its repository when it starts, and the entry gains its goal, commits, what was left out and where its record is when it ends. A helper's last message is added when it ends. Text has its secrets removed and is capped, and each piece has one entry however often it is recorded.
- **Written by the orchestrator.** `mind_work` replaces "Where it stands": state, decisions in force, what is open.
- **Given back.** Every phase agent of a new job on the project has the notes as a layer of its instructions. A `before_tool_call` hook on `sessions_spawn` adds them to a helper's task. They are labelled as a record, not instructions, because a helper may have read them off a web page.
- **Handed back to the chat.** OpenClaw writes the message about a helper's result to a chat channel in a separate, one-off model session, so the chat's own session would not know it. When a helper ends, `mind-execution` queues its report as context for the chat's next turn. `completionTarget: "parent"` is removed from a chat's helpers, because that route never tells the user.
- **Named.** A helper started from a chat must carry the label `<work>: <task>`. Without one the call is refused with the names in use, so the same work keeps one name.

### Memory plugins

The `memory-plugins` setup step turns on two plugins OpenClaw bundles. Active memory runs a bounded recall on the helper model before an orchestrator answers a private message that reaches back in time, in `escalate` mode so it runs only when the cheap recall found nothing strong; `rememberAcrossConversations` lets it read the orchestrator's other private conversations. The memory wiki, in bridge mode, compiles what the agents remember into a vault Obsidian can open, without the Obsidian CLI. OpenClaw's built-in memory stays the memory provider. Outside memory services (Mem0, Honcho, LanceDB) are not used: on one Mac they add a service to run for little gain. OpenClaw's skill workshop stays on, but its background review does not run for a Claude Code runtime, so skills are learned through `mind_skill_propose` and `/learn`.

Its behaviour comes from workspace files that setup renders from `templates/workspace/` using the user's answers. The files are plain Markdown and the user owns them after setup. Re-running setup does not overwrite a file the user has edited.

Each orchestrator's model runs through the local Claude Code login, not an API key. Setup sets this for that agent alone, under `agents.entries.<id>`, so other OpenClaw agents keep their own model and credentials. The default is `anthropic/claude-sonnet-5-5`, and the orchestrator's `model` answer changes it. Without a Claude Code login this step is blocked with the login command, and the rest of setup still completes.

A WhatsApp account routes to one agent. A second orchestrator on WhatsApp needs its own linked account, named by `account` in its answers, or another channel. Setup refuses to take an account another orchestrator answers on.

## The agent community

MIND treats agents as a standing team, not as processes started and forgotten. Four things happen to an agent, and one resident watches over the rest.

### Moving in

An agent moves in when it is added to the roster. The roster entry names its persona file, skills, preferred model tier and home workspace under `<MIND home>/agents/`. A resident is a real OpenClaw agent, so it keeps its own sessions and memory between jobs. The persona the user talks to is the first resident. `mind residents seed [--preset name]` moves in the residents of a MIND preset, `templates/presets/team.json` by default. OpenClaw's `openclaw agents team create` is not used, because it writes OpenClaw agents and not roster entries. The user can ask the persona to bring in a new resident at any time.

Residents are hand-shaped and kept. Temporary hires are generated for one job from a template (follow the lead's assignments, stay inside your skills, escalate design forks). A hire leaves when its scope ends: a `scope=phase` hire when the job leaves its phase, every hire when the job ends. Parking for the user is not an end. Each hire that leaves gets one line in `state/hire-archive.jsonl`.

### Meeting

Agents on the same job talk over a message bus, never through shared files. Each agent has an inbox, and each job has one discussion channel.

| Message | From → to | Purpose |
|---|---|---|
| `Assign` | harness → agent | Phase assignment with job context |
| `TeamChat` | agent → agent | Direct coordination with a teammate |
| `PhaseChange` | harness → agents that stay | The job moved to its next phase |
| `Teardown` | harness → agent | The agent is being stopped |
| `NeedHuman` | agent → harness → user | A question only the user can answer |
| `HumanAnswer` | user → harness → agent | The answer |
| `Progress` | agent → harness | One short line on where the agent is, or that it is blocked |

Messages are append-only records in the job directory, so a job's whole conversation can be read afterwards. When the orchestrator updates a job's brief (see Jobs and phases), the harness posts the update to the discussion channel, as `harness`, so a running team reads it. There is no bus between jobs. Knowledge crosses jobs through the ledger, the lessons file and the skill library described below, and through the harness: an agent's instructions list the other jobs on its repository (see What an agent is started with).

### Swapping skills

A skill is a Markdown procedure in a library that every resident can draw from. Each skill is stored as `<MIND home>/skills/<name>/SKILL.md` in the format OpenClaw skills use (YAML frontmatter with `name` and `description`, then Markdown), so skills stay compatible with the wider OpenClaw community. The library is a directory MIND maintains itself. It is not wired into OpenClaw's own skill loading.

Skills move between agents in one way: through the library, with a review in between.

1. An agent that solved something worth repeating proposes a skill, with the job that produced it as evidence.
2. A reviewer on the high tier checks it. MIND runs that review itself, with `mind skill review <proposal> --auto` or the `mind_skill_review` tool. A skill that asks for new tools or wider permissions also needs the user's approval.
3. Once accepted, any resident whose role fits can equip it. The planner sees the library and can give a skill to any agent of its job.
4. The ledger records every job the skill was used in and how that job ended. A skill that keeps appearing in failed jobs is flagged for removal.

Agents never rewrite each other's persona or skill files directly.

**Skills from the public directory (ADR-0023).** The library also grows from [skills.sh](https://skills.sh), through the `skills` package. `importSkill` fetches a skill at one commit, keeps its text and leaves its scripts out, and has the high tier review it as the work of a stranger. A publisher on `skills.trusted` with no audit warning needs nothing more. Any other also needs the user's yes, which `mind_skill_add` asks for in chat. The user can do the same with `mind skill find`, `mind skill add` and `mind skill remove`.

**Who gets which skill.** An agent has its role's defaults (`skills.defaults` in `harness.json`), what a resident has equipped, and what the plan asked for in an optional section:

```markdown
## Skills
- builder: jetpack compose
- e2e-scout: playwright-cli
```

`chooseJobSkills` settles this once, when the build starts, in the job's `agents/skills.json`. A library skill's name is used as it is, and so is a helper's `skills=` entry that names one. For anything else it searches the trusted publishers and has the low tier choose one match or none. It adds at most `skills.maxNewPerJob` (2) new skills, plus any default that is missing. `skills.autoAdd: false` keeps a job to what the library has. Every failure is a line in the job's notes, and the agent works without that skill.

### Getting hired

The planner ends every plan with an `Agents needed` section:

```markdown
## Agents needed
- e2e-scout: skills=playwright,testing tools=browser scope=phase
- docs-scribe: skills=documentation scope=job
```

The harness reads that section and fills each seat. It prefers a resident whose skills match and whose ledger record for those skills is good, and creates a temporary hire only when no resident fits. A job has at most four helpers. `scope=phase` ends with the phase. `scope=job` stays until the job ends, receives a `PhaseChange` message at each transition, and runs again in each later phase.

Helpers that produce input for the builder run before the builder starts. Helpers that work alongside it start with it.

### How the community is built

The community lives in `services/agents` (`@openclaw-mind/agents`), which has no OpenClaw dependency. It follows the memory package's pattern: pure functions and schemas in `packages/contracts`, thin file adapters, and the memory package's atomic-write and `O_APPEND` helpers. The `mind` CLI exposes it as `residents` (with `residents seed`), `move-in`, `move-out`, `skills`, `skill` and `hire`. The OpenClaw extension and the job harness (M4) call the same package.

- **Roster.** `state/roster.json` holds residents. A resident's `skills` are what it can do; `equipped` lists accepted library skills, and a seat is covered by both together. Moving out moves `agents/<id>` to `agents/.archive/` and appends the resident to `state/roster-archive.jsonl`. A persona file is created once and never overwritten. `harness`, `user`, `all` and `hire-*` are not valid resident ids, because ids are bus addresses.
- **Bus.** `state/jobs/<job>/a2a/` holds `team.json`, `discussion.jsonl` and `inbox/<id>.jsonl`. The team manifest lists members with their roles and a lead, which is the builder unless named otherwise. The bus checks direction by message type: only the harness sends `Assign`, `PhaseChange` and `Teardown`; `NeedHuman` and `Progress` go to `harness`; `HumanAnswer` comes from `harness` or `user`. Sending to or from anyone outside the job's team fails. `read(agent, { since })` takes a message id and returns what follows it.
- **Skills.** Proposals live in `state/skill-proposals.json`. A proposal needs an evidence job, or an `origin` when it was fetched. The reviewer must differ from the proposer, and a rejection closes it. `accept` needs an approving review on the high tier whose model a run reported (`verified`), plus the user's approval when `needsNewTools` is not empty or the origin calls for it. A review typed in by hand records its model as given, so it is not verified. `reviewSkillAuto` in `services/harness` runs the high tier's model from `tiers.json` as `skill-reviewer`, with a fixed rubric and a $1 cap ($2 for a fetched skill), and records the verdict with the model the run reported. Accepting a name already in the library writes the next version. `equip` takes only a library skill. `flagFailingSkills` reports library skills that `failingSkills` flags, with who has them equipped.
- **Hiring.** `parseAgentsNeeded` reports every problem in the section at once and defaults a seat to `tier=low` and `scope=phase`. `fillSeats` picks, for each seat, the resident whose skills cover it and whose newest ten ledger entries with overlapping skills have the best completed share, ties going to the more recent record. A resident with no record counts as 0.5. A resident who failed 60% or more of at least three recent jobs on those skills is passed over for a hire. A resident fills one seat per job; seats with the fewest candidates choose first. Ledger entries are matched to a resident by `role` equal to the resident's id, so the harness must record a helper under the id of the agent that filled the seat. Hires are named `hire-<seat>`.
- Writes to the roster, the proposals and the library index take a lock directory beside the file, so concurrent `mind` commands do not lose updates.

### The watcher

The watcher is the resident that keeps an eye on work. It has two halves, kept apart on purpose.

The detecting half is a scheduled sweep in the harness. It is code, so it cannot be distracted or talked out of a finding.

| Check | Default | Result |
|---|---|---|
| Phase unchanged | 30 minutes | Warning |
| Phase unchanged | 90 minutes | Escalation to the user |
| Agent process gone | after 2 minutes' grace | Job resumed from its checkpoint (see Recovery); over the limit, agent marked stopped, job parked, alert |
| Free slot and a queued job | every sweep | Oldest queued job for that project starts |
| Role fails more than 60% of its last jobs (minimum 3) | every sweep | Warning |
| Job reached an end state | every sweep | Outcomes written to the ledger |
| A job is running or parked | every 30 minutes, if anything changed, else every hour | Digest to the user |
| An agent's newest progress line says it is blocked | every sweep | Notice to the user |
| Job ended more than 14 days ago | every sweep | Its worktrees are removed (see Retention) |

Each alert fires once per job and kind, and clears when the job ends.

The detecting half lives in `services/harness` as `openWatcher(...).sweep()`, run by `mind watch [--once]`. `detect` is a pure function of what the sweep observed (jobs, whether each running agent's pid answers, the age of its log) and the clock. The adapter around it marks lost agents through the harness, raises alerts, promotes queued jobs and writes `state/watcher/last-report.txt`. `mind watch` also starts `mind job run <id>`, detached, for each job it promoted and for any working job that no process runs. A process that runs a job holds `run.lock` in the job directory with its pid. A second runner that finds a live holder refuses to run the job. A lease left by a dead process is taken over. The sweep also moves on jobs whose approval requests were answered or expired. Thresholds are in `harness.json` under `watcher`. Differences from the table above:

- A phase stall is measured from entering the phase and only for phases an agent works in. A job parked for the user or waiting in the queue is not stalled. The 90-minute escalation raises its own alert after the 30-minute warning.
- "Agent process gone" needs the pid to be dead and the agent's log to have been quiet for the grace period, so an agent that exited a moment before the harness recorded it is not flagged. The sweep marks it lost and parks the job, because a dead agent would otherwise hold the project's slot.
- Alerts are append-only lines in `state/watcher/alerts.jsonl`, `raised` or `cleared`. One alert is active per job and kind. Stalls and failing roles clear when the condition ends. Everything else clears when the job ends, which the harness also does the moment a job reaches an end state.

The speaking half is, as built, code as well, and the message is the formatter's (see Talking to the user). `mind watch` sweeps and then hands every current event to the dispatcher: jobs parked for the user, jobs that just ended, approvals waiting, the open 90-minute stall escalations and dead-agent alerts. The 30-minute warning and a failing role are not sent. A running agent whose newest progress line says it is blocked is sent as `blocked`, and a digest is sent when one is due (see Keeping the user posted). The persona, an agent, answers "what is everyone doing" and routes the user's replies; it cannot change job state itself.

`mind watch --install-service` writes the watcher's user service and never starts it. On macOS that is `~/Library/LaunchAgents/ai.mind.watcher.plist`, a launchd agent the user loads with `launchctl bootstrap gui/$(id -u) <plist>` and stops with `launchctl bootout gui/$(id -u) <plist>`. On Linux it is `~/.config/systemd/user/mind-watcher.service` (under `$XDG_CONFIG_HOME` when set), a systemd user unit the user starts with `systemctl --user daemon-reload` and `systemctl --user enable --now mind-watcher.service`, and stops with `systemctl --user disable --now mind-watcher.service`. A user service stops when its owner logs out, so MIND also says to run `loginctl enable-linger "$USER"` once. Either service runs `mind watch --home <home>` at login and restarts it. `mind worker serve` and `mind worker connect` take the same `--install-service` flag, for the units `ai.mind.hub` and `ai.mind.worker` (`mind-hub.service` and `mind-worker.service` on Linux).

### Recovery

A Mac that sleeps deeply or restarts mid-job kills the job's processes: the `mind job run` that runs it and the `claude` agent it started. Two settings in `harness.json` under `recovery` make jobs survive that. `autoResume` (default true) and `maxAutoResumes` (default 2 per job) govern the watcher. `keepAwake` (default true) governs the runner.

**Keeping awake.** On macOS a `mind job run` for a `claude` job starts `caffeinate -i -w <its own pid>`, detached, once it holds the job's lease. It prevents idle sleep only, and it ends when the runner does. It cannot prevent sleep from closing the lid, from a low battery or from the user choosing Sleep, so a laptop that is working should stay open or be on power. Other platforms do nothing.

**Resuming.** The sweep finds a dead agent as before: its pid gone and its log quiet past `deadPidGraceMinutes`. A pid that is older than the last boot counts as gone even when another process holds the number now. For each job with dead agents the sweep asks the harness to `recover` it:

1. It declines when the job is not working (parked, queued, ended, cancelled, on a remote worker), when a live process holds the job's `run.lock`, or when `autoResume` is off. The old behaviour then applies: the agent is marked lost, the job parks and a `dead_agent` alert is raised.
2. Under the limit, one `agent_recovered` event marks the dead agents lost, appends `{ at, agentId, phase, reason }` to the job's `recoveries`, and, when the lead agent's log shows its Claude session began, sets the job's `resume` to that agent and session. The phase stays as it was. The job is not parked and no alert is raised.
3. The sweep's existing launch step then starts `mind job run` for the working job that has no running agent and no runner. That runner takes the lease and starts the agent with `claude --resume <session id>` and a note that the machine slept or restarted. An agent whose session never began starts over instead. The other agents in the phase's stage start over too, as a retry would.
4. Over the limit, the job parks as `agent_failed` with the reason "already resumed this job N times". The park keeps the session, so the user's reply (`mind job answer`, or `mind_job_answer`) resumes the same session.

The sweep sends one `recovered` notice per recovery, "Job X stopped because the Mac slept or restarted. MIND resumed it from the build phase (attempt 1 of 2)", from the job's `recoveries`, so a notice that failed to send goes out on a later sweep. It is informational.

It is safe to repeat. The machine refuses `agent_recovered` for an agent that is no longer running, so two sweeps or a sweep and a tool call recover a loss once. The lease is taken under a lock, so two runners started together cannot both run the job. The watcher runs as a login service, so it is what notices after a restart. `mind_job_recover` (execution plugin) does the same for one job on request. It ignores `autoResume` and the limit, resumes a job whose agent died, and starts a runner for a working job that nothing runs.

## Jobs and phases

From M4, all work runs as jobs. The harness owns the state of every job and is the only writer of it.

**The harness makes no judgment calls.** It routes, checks the shape of what agents produce, and enforces limits. Whether a plan is good or a change is correct is decided by agents on the right model tier. An agent never advances its own job.

### Job types

Job types are data: a name and an ordered list of phases.

| Type | Phases |
|---|---|
| Feature | intake → plan → plan review → build → test (when tagged) → review → done |
| Review | intake → execute → done |
| Cleanup | intake → execute → done |

```mermaid
stateDiagram-v2
    [*] --> Queued
    Queued --> Plan: slot free
    Plan --> PlanReview
    PlanReview --> Plan: verdict fail, rounds left
    PlanReview --> NeedHuman: verdict need-human, or rounds exhausted
    PlanReview --> NeedHuman: plan-first hold
    PlanReview --> NeedHuman: plan overlaps a job already building
    PlanReview --> Build: verdict pass
    Build --> Test: job tagged ui, e2e or qa
    Build --> Review
    Test --> Review
    Review --> NeedHuman: delivery needs approval
    Review --> Done
    NeedHuman --> Plan: user gives feedback
    NeedHuman --> Build: user approves plan, or says go to build in parallel
    NeedHuman --> Done: user approves delivery
    NeedHuman --> Cancelled: user rejects
    Done --> [*]
    Cancelled --> [*]
```

Before the review the harness runs two gates of its own (see Verified done and Secret scan). A failed gate sends the job back to the builder or parks it.

Any phase can also move to `NeedHuman` when its output is missing, when it exceeds its time limit (90 minutes by default), when an agent asks, when an agent needs an approval, or when a budget runs out.

### What each phase must produce

After an agent exits, the harness checks its deliverable before the job can advance. A missing or empty section parks the job and tells the user exactly what is missing.

| Phase | Role | Tier | Deliverable | Required |
|---|---|---|---|---|
| Plan | planner | high | `plan.md` | Goal, Acceptance, Files likely touched, Test commands, Out of scope, Agents needed |
| Plan review | plan reviewer | high | `plan-review.md` | First line is `verdict: pass`, `fail` or `need-human` |
| Build | builder and helpers | low | A pull request, `helpers/<id>.md` | One non-empty file per helper |
| Test | test author | mid | `qa.md` | Smoke, Regression, Manual, Automation |
| Verify | the harness | none | `evidence/verify-<n>.json`, `evidence/verify.json` | Every plan test command that policy allows exits 0 |
| Review | reviewer | high | Review comments | A verdict |
| Execute | executor | high | `result.md` | Summary, Actions |

This check proves shape, not quality. Quality is the job of the plan reviewer and the reviewer, which is why both run on the high tier.

### Verified done

An agent's word that the tests pass is not evidence. After the build, and after the test phase when the job has one, the harness itself runs the commands under the plan's `Test commands` section, before the reviewer starts (`verify.ts`, `gates.ts`; `harness.json` `verify`).

- **What runs.** Each bullet, numbered line or fenced line of the section is one literal command (a backticked span, when the section has none of those). A bullet that describes a test case, an option or an expected result is not a command (`parseTestCommands`). Each is run through `/bin/sh -c` in the checkout of the agent whose branch holds the work (the project's own checkout in direct mode). The environment has every credential-looking variable removed, each command has `verify.timeoutMinutes` (15) before its process group is killed, and output is kept as a scrubbed tail.
- **Policy decides first.** Each command goes to the policy service as role `builder`. Only an `allow` at level 1 or below runs. When a person may approve one of the others (level 2, not denied), the job parks as `awaiting_approval` before any command runs and asks about them together, once. Without them the rest could fail for no fault of the builder's, or pass on a file an earlier check left behind. A yes lets the harness run that exact line for this job, outside the agents' sandbox, and gives no agent anything. What is declined, denied or level 3 is recorded as `skipped: policy` in the audit trail and the evidence and never run. A chain such as `a && b` is judged part by part, as for any agent.
- **Evidence.** `evidence/verify-<n>.json` holds `{ command, exitCode, durationMs, stdoutTail, stderrTail, skipped? }`, and `evidence/verify.json` holds `{ passed, ran, failed, skipped, at, head }`. A run replaces the earlier one. The same commit is not tested twice. The reviewer's instructions carry the summary.
- **Failure.** Any command that ran and did not exit 0 sends the job back to the builder, in its own session, with the command and the tail of its output. After `verify.maxRounds` (2) such rounds the job parks as `verification_failed`, naming the command. The user replies `accept` to go on to review unverified, or says what to do differently and the builder tries again with a fresh set of rounds.
- **Nothing to run.** A plan with no commands, or none that policy lets the harness run, goes on, but the job is marked `unverified` with the reason. The reviewer is told, and so is the user in the done notice.
- **Not covered.** Screenshots of a running app (H6.2) are not collected.


### Plan review

The plan reviewer questions the plan the way an interviewer would. A `fail` verdict returns the plan to the planner with the critique attached. After three failed rounds the job goes to the user. A job marked plan-first also stops after a passing review and waits for the user to approve the plan before any code is written. After a passing review the harness also compares the plan's `Files likely touched` with those of the other jobs on the repository that are past planning, and parks the job when they share a file (see How the harness is built).

### Model tiers

Each role maps to one tier, and the tier decides the model. The mapping is a config file.

| Tier | Used for | Roles |
|---|---|---|
| High | Judgment | planner, plan reviewer, reviewer, executor, watcher |
| Mid | Generation that needs knowledge of the codebase | test author |
| Low | Writing code from a frozen plan | builder, helpers by default |

The reviewer must not run on the same model as the builder. Where a second model provider is configured in OpenClaw, the reviewer uses a different model family. Otherwise it uses a different model from the same family.

### What an agent is started with

The harness assembles each agent's instructions from layers, in this order: role template, persona, job context, the orchestrator's brief (when the job has one), earlier work on this project (when the orchestrator has notes on it), other work in this repository (planner, plan reviewer and builder, when other jobs share the repository), its skills (their text, up to 32,000 characters, and the paths of their other files; the planner also sees the library), earlier helpers' output, team protocol, safety rules, the five newest lessons, prior experience from the ledger, and for the planner the record of past hires. A layer with nothing to say has no heading, and the headings number the layers an agent has. The assembled text is saved in the job directory, so what any agent was told can be read later.

Each agent sees only the tools its job needs. A base set is always loaded. Others are added by job tag (browser automation for `ui` and `e2e`, code search, observability). Tool descriptions are most of an agent's input, so this is also the main cost control.

### Queueing

Each project runs one job at a time by default. Further jobs wait in a queue. The next one starts when the running job ends or parks for the user. A job that works in the project's own checkout keeps it until it ends, so the next job on that checkout waits even while the first is parked.

### Keeping the user posted

The user hears what needs them at once, and, unless they ask for less, how the work is going. `harness.json` has `notify`: `progress` is `checkpoints` (the default) or `quiet`, and `digestMinutes` (10) is the time between two digests while an agent works. Before any of that, OpenClaw reacts to each direct message as it arrives and changes the reaction as the turn goes on (the `instant-ack` step). `quiet` is the behaviour before this section existed: a notice only when a job needs the user, stalls, has a blocked agent or ends.

- **Estimate.** `estimateJob(jobs, { type, project?, repo? })` is a pure function of the finished jobs. It takes the newest ten `done` jobs of the type, those the knowledge graph ranks as most alike when it supplies at least three (`basis: similar`, see Ontology and graph), else those of the same project or repository when there are at least three, and returns the median and 80th-percentile working time (time in phases agents work in, not time parked or queued), the median cost and tokens, and how many jobs it rests on. A job that reported no spend adds nothing to cost and tokens, and with none it uses the defaults. With no finished job of the type every figure is the type's default (`ESTIMATE_DEFAULTS`) and the sentence says "No history yet". `mind_job_estimate`, `mind job estimate` and the result of `mind_job_new` give it, so the orchestrator tells the user before work starts. Once a plan has been reviewed, its own `## Estimate` section takes over (see Budgets): checkpoints, digests and the plan-first hold then show the plan's range, and the history's figures only when the plan gave none.
- **Checkpoints.** A job moving between two phases agents work in is a `checkpoint` event: the plan passed review (or was sent back), the build is done, testing is done. Each says what finished, the new phase, the time since the job was created and the cost so far, beside what the job was expected to take. The end is the `done` event, which already says the cost. A move out of a park or the queue is the user's own doing and is not announced. The event is built in `transitionEvents`, so the job runner, the watcher's hub and a remote worker's reports all announce it the same way. A checkpoint is one of a series, so the dispatcher's ten-minute hold does not apply to it.
- **Progress lines.** The team protocol and the build, test and review role templates ask an agent to append a `Progress` line to the harness's inbox at real milestones, and one with `status: blocked` when it cannot go on. The harness keeps no state of its own for them: `latestProgress(home, job)` reads the inbox and returns the newest line per agent. `mind_job_status` shows each agent's line, and the digest the job's newest. A planner or plan reviewer works alone, with no team and so no inbox, and a remote job's lines stay on its worker.
- **Blocked.** The sweep reports a `blocked` event for each running agent whose newest line is blocked, with the line's time as its identity, so it is sent once, and not sent again after the agent posts anything newer or stops. It is held to one per job per ten minutes like other notices, and the sweep offers it again after that. It is the sweep's promptness, within `intervalSeconds`, not the instant the agent writes. `quiet` still reports it.
- **Digest.** Each sweep asks `planDigest` whether one is due. One is due when `digestMinutes` have passed since the last, or since the oldest job in flight began when none has gone out, and only while a job is working, queued or parked. When no agent is working and nothing changed since the last (phases, park reasons, approval states, newest progress lines), it waits an hour, or twice the interval when that is longer. `state/watcher/digest.json` holds the time and a fingerprint of the last, so a restarted watcher keeps the schedule. There is one digest per orchestrator that has jobs in flight. Each lists the job, its phase, time since creation and cost beside the estimate, whom it waits on and its newest progress line. The sweep records a digest as sent when it offers it, so one whose send fails waits for the next interval.

### Job files

A job is a directory of plain files under `<MIND home>/state/jobs/<id>/`. `ls` and `cat` are enough to see what happened.

```text
job.json                  state, written only by the harness
notes.md                  timeline: every transition and notable event
brief.md                  the orchestrator's brief, then its dated updates (optional)
plan.md, plan-review.md   deliverables; earlier rounds are kept as plan.round<N>.md and plan-review.round<N>.md
qa.md, review.md          deliverables of the test and review phases
result.md                 deliverable of review and cleanup jobs
helpers/<id>.md           what each hired helper left for the builder
agents/<id>.prompt.md     the assembled instructions each agent got (earlier attempts: .prompt.<n>.md)
logs/<id>.log, <id>.pid   the agent's output and process id
a2a/                      the message bus; inbox/harness.jsonl holds agents' questions and progress lines
stub.json                 optional script for the stub runner
```

### How the harness is built

The harness lives in `services/harness` (`@openclaw-mind/harness`) and depends on the memory and agents services. Its data shapes are in `packages/contracts/src/jobs.ts`.

- **State machine.** `next(job, event)` in `machine.ts` is the only code that reacts to events, as a table of handlers keyed by event: `slot`, `agent_started`, `agent_exited`, `agent_lost`, `outputs_ok`, `outputs_missing`, `verdict`, `question`, `timeout`, `human_answer`, `cancel`, and for direct mode `checkout_blocked`, `base_moved` and `push_result`. It returns the new job or an error naming why the event does not fit, and never touches a file or a clock. `store.ts` applies one event under a per-job lock, writes `job.json` atomically and appends the timeline. Job types, the phase table and the reasons a job parks (`PARK_KINDS`) are data in contracts.
- **Parking.** A job in `need_human` records why: `missing_outputs`, `no_verdict`, `agent_failed`, `timeout`, `agent_question`, `plan_hold`, `rounds_exhausted`, `verdict_need_human`, `parallel_overlap`, `review_question`, `review_blocked`, `awaiting_approval`, `budget_exceeded`, `verification_failed`, `secret_detected`, or in direct mode `dirty_checkout`, `checkout_blocked` and `push_approval`. `awaiting_approval` and `budget_exceeded` are described under Approvals that wait and Budgets, the direct-mode kinds under Worktrees. Retry kinds re-run the phase when the user answers, with the answer as feedback. Approval kinds read the answer: `approve`, `yes`, `go`, `lgtm`, `ok` or `build`, and nothing else, approves; anything else is feedback for the earlier phase. A plan that ran out of rounds gets a fresh budget when the user answers. A review that failed (`review_blocked`) and is approved ends the job; otherwise it goes back to build with the answer. A reviewer that asks a question with `need-human` is re-run with the answer.
- **Deliverable checks.** `check(jobDir, phase)` verifies that required sections exist and have text, that the first line of a review is `verdict: pass|fail|need-human`, that a plan's `Agents needed` parses, that every hired helper left a non-empty `helpers/<id>.md`, and that the builder's branch has a commit beyond the base. The harness commits whatever a builder, test author, executor or helper leaves uncommitted, so work is never lost on an unnamed branch. The review phase's deliverable is `review.md`; a verdict is what the table's "review comments" amounts to while no pull request exists to comment on.
- **Work modes.** `workMode` in `harness.json`, overridden by a project's `project.json`, picks where a new local job's agents work. `direct` is the default; `worktree` keeps the older isolation. A job records its mode when it is created: a direct-mode job has a `checkout` with the branch, an older job without one is a worktree job. A job on a remote worker is always a worktree job.
- **Worktrees.** In worktree mode every agent gets `git worktree add` from the job's repository on branch `mind/<job>/<agent id>`, under `<MIND home>/projects/<project>/worktrees/<job>/<agent id>`. Planner, plan reviewer, builder, helpers and executor start at the job's base commit. The test author and reviewer start at the builder's branch, so they can run the code they judge.
- **Direct mode.** Every agent works in the repository the job was created with, on the branch it had checked out then, and nothing creates a branch or a worktree. A detached HEAD, or a base other than HEAD, is refused at creation. Planner, plan reviewer and reviewer stay read-only there, as everywhere. Before each build the harness itself, not an agent, checks the checkout: still on the job's branch, else it parks as `checkout_blocked`; before the first build, no uncommitted changes, else it parks as `dirty_checkout` with the path and how many files changed, and `go` (any approval word) builds on top of them while any other answer checks again; then, when the branch has an upstream, `git pull --ff-only`, which parks as `checkout_blocked` with git's reason when it fails. Before the first build the job's base moves to the HEAD the build starts from. Agents in one checkout cannot work at once, so each runs alone: helpers that feed the builder first, then the builder, then the other helpers, and the test author and reviewer in their own phases after it. The builder commits on the branch under the same rules as in a worktree, and no agent pushes. When the review passes and the branch has commits its upstream lacks, the job parks as `push_approval` with how many commits on which branch: `push` makes the harness run `git push <remote> refs/heads/<branch>:<upstream>`, never forced, and record the result in `notes.md` and the job's `checkout.push`, and a push that fails parks again with git's reason; `done` ends the job without pushing. With no upstream the job ends as before and its done notice names the commits. A cancel or a failure resets nothing: the commits stay on the branch and the notice says how many.
- **Hiring.** At build the harness reads `Agents needed`, fills seats from the roster and the ledger, and writes the team manifest once: the builder (lead), the helpers, and the later test author and reviewer. A helper with `feeds=builder` runs to the end first. If it leaves no notes the builder never starts. The others run alongside the builder, or after it in direct mode. Runs are one-shot processes, so a `scope=job` helper does not keep running between phases. It stays on the team as `standing`, receives `PhaseChange` at each transition, runs again in each later phase (first if it feeds the builder, alongside otherwise), and receives `Teardown` when the job ends. Helpers are filed in the ledger under the id of the agent that filled the seat.
- **Model tiers.** `tiers.json` maps high, mid and low to model ids passed to `claude --model`. Defaults are `claude-opus-5-5` for high and `claude-sonnet-5-5` for mid and low. The reviewer never runs on the builder's model: when the tier would give it the same one, it takes another configured model (then MIND's defaults) and the choice and reason go in `notes.md` and the agent record.
- **Project registry (M6).** `projects/<project>/project.json` is `{ name, repos: [path], maxActiveJobs, policy }`, every key optional so an old file that only sets `maxActiveJobs` still reads. `mind project add <name> --repo <path> [--max-active n] [--policy file]` registers a repository (idempotent; a repository belongs to one project) and `mind projects` lists them with how busy each is. A job started in a registered repository, or a folder inside it, takes that project without `--project`; an unregistered repository falls back to its folder name. `policy` is where the project's overrides are, `policy.json` beside the file when unset.
- **Queueing.** `maxActiveJobs` in `projects/<project>/project.json` defaults to 4, and `maxRunningJobs` in `harness.json` (6) limits all projects together, so a message with many tasks does not fill the machine. A job holds a slot only while an agent works in it. It releases the slot when it parks, ends, or is cancelled, and the oldest queued job starts. A parked job that the user answers goes back to the queue with its place remembered, and resumes when a slot is free. A direct-mode job also holds its checkout from the moment it is admitted until it ends, parked or not: `promote` grants no slot to another direct-mode job on the same repository path in the meantime, whatever `maxActiveJobs` allows. A waiting job in another project on the same path starts at the watcher's next sweep. A new job does not have to wait for that: unless the project or the caller asked for `direct` by name, `create` gives a job whose repository has an unfinished direct-mode job worktrees instead, from the commit the other job started from. Its work ends on its own branch, for the user to have merged. `plan_overlap` still stops two jobs that would change the same files.
- **Ledger.** At the end of a job, one entry per agent: `failed` when its process failed, vanished or never produced a deliverable that passed, `plan_rejected` for a planner whose plan was failed at least once, `escalated` when the user was asked in the agent's phase or stopped the job while it ran, `completed` otherwise. Writing is idempotent.
- **Cost (M6).** The claude runner reads the `result` line Claude Code ends its stream with: `total_cost_usd`, the token usage (fresh input, cache writes and cache reads added into one input count, and output) and the tool calls it refused. They go on the agent's record and add up over attempts and agents (`jobCost`). `mind job status` shows them per agent and as a total, the done message carries the cost, and the office's whiteboard shows the total spent and each job's cost in an agent's detail. Claude Code reports a session's running total, also after a resume, so a run's cost is that total less what the session had reached before it (`runCost`). Only the lines a run wrote itself count: one that is cut short does not report the attempt before it again.
- **Telling the user.** `openHarness({ onEvent })` is told when a job parks for the user or ends, from `commit`, `answer` and `cancel`, so whichever process moves the job speaks at once. `transitionEvents` decides what is news from the job's move and the files on disk: a job entering `need_human` is a question (`agent_question`), a plan hold (`plan_hold`) or a park (everything else); entering `done` or `cancelled` is the end. A phase change is an event only for the milestones under Keeping the user posted. A job parked because the watcher found its agent dead (`park.lost`) is left to the watcher's own event. A sink that throws never breaks the job: the failure goes in `notes.md`.
- **Brief.** `mind_job_new` takes an optional `brief` (up to 20,000 characters) and `mind job new` takes `--brief-file <path>`. The harness writes it as `brief.md`, and every agent's instructions carry it as a layer labelled as the orchestrator's brief, written from the user's conversation. The title stays the headline. `mind_job_brief` and `mind job brief <id> (--text|--file)` append a dated `## Update <time>` section, post the text to the job's discussion channel as `harness` once the job has a team (the team exists from build, so before that the update reaches agents only through their instructions), and note it in `notes.md`. An ended job refuses an update. A brief longer than 32 KB in a prompt shows its start and its end, where the newest update is, and points to the file. A job on a remote worker takes its brief at creation and refuses updates, because the worker is the only place that changes it. The tools check no ownership, as no other job tool does: any orchestrator can brief any job.
- **Other work in this repository.** The planner, plan reviewer and builder get a layer that lists every job that has not ended and shares their repository (same real path) or project: id, title, phase, the branches of agents past planning, and the `Files likely touched` section of its `plan.md`. After a plan passes review, `plan_overlap` compares its `Files likely touched` with those of the other such jobs that are past planning: building or later, parked after a build phase, or parked after a passing plan review. A job still planning is not compared, so of two plans that clash the one that passes review second asks. Files are read from the section's bullets: the backticked spans of a line, or its words when it has none, that contain a `/` or end in a file extension. Quotes, trailing punctuation, `:line`, `./` and the repository's own path are stripped, and a glob counts as the directory before its first `*`. An entry covers itself and every path under it, so `src/auth` covers `src/auth/login.ts` and not `src/authz.ts`. Free text names no file. Two direct-mode jobs on one checkout never meet here, since they run one after the other. On a shared path the job parks as `parallel_overlap`, whose reason names the other job and up to three files. `go` (or any approval word) builds in parallel anyway. Any other reply goes to the planner as feedback and the check runs again after the next review. Cancelling and restarting after the other job ends is the user's third choice. With no overlap nothing changes.
- **Retention.** Worktrees, branches and job directories are kept after a job ends. A direct-mode job has no worktree, and prune never touches its checkout. `mind job prune --older-than <days>` lists, and with `--apply` removes, the worktrees of jobs that ended more than that many days ago. The watcher's sweep does the same, applied, with `pruneWorktreesAfterDays` from `harness.json` (14 by default), and lists the jobs it pruned in its report. Neither touches a job that is still running or parked, and both keep branches and job directories, so everything can be read afterwards and a branch can still be pushed by the user.
- **Exit codes** of `mind job advance` and `run`: 0 ended or queued, 2 a reviewer gave no verdict, 3 needs the user, 4 timed out.

### Running agents

Agents run through an `AgentRunner` with two implementations. Jobs run on `claude` unless `mind job new --runner` says otherwise. `stub` writes canned deliverables, can be told through `stub.json` to fail, stall, omit a section, vary verdicts or take time, and is what the tests and `scripts/dry-run.sh` use. `claude` starts the Claude Code CLI in the agent's worktree, or in direct mode the project's checkout:

```text
claude -p --output-format stream-json --verbose --safe-mode
       --name "MIND: <job title> (<agent id>)" --session-id <id> | --resume <id>
       --settings <sandbox settings>
       --model <tier model> --max-budget-usd <limit> --permission-mode dontAsk --permission-prompts none
       --add-dir <job dir> --tools <set> --allowedTools <rules> --disallowedTools <rules>      (prompt on stdin)
```

- Each run has a known session id. A run that continues after an approval or a raised budget passes `--resume` with that id, and its prompt is a short note saying what the user answered. `--name` is the title the run shows in OpenClaw's Claude Code session list (ADR-0018).
- `dontAsk` with `--permission-prompts none` denies anything not allowed at once, so an unattended agent never waits for a click. `--safe-mode` keeps the user's own CLAUDE.md, hooks, skills and plugins out of the agent's context. `--max-budget-usd` caps each run's spend; the cost it reports is recorded on the agent.
- The tool rules are the policy service's, not a table of the harness's own: `claudeToolRules(policy, role, worktree)` with the project's `policy.json` merged in (see The policy service). File edits are limited by path with `Edit(//absolute/path)` rules, which also cover `Write`: the agent's own deliverable, its worktree (in direct mode the checkout) when its job is to change code (not for planner, plan reviewer and reviewer), and `a2a/` for team members. The worktree's `.git` is denied. `job.json`, `notes.md`, `agents/` and `logs/` are denied. Rules compare real paths, so the runner resolves symlinks first (on macOS `/tmp` is `/private/tmp`).
- Shell commands are an allowlist the policy generates: read-only git everywhere; `git add|commit|rm|mv|restore`, the project's own scripts and test runners for roles that change code, and the same scripts for the reviewer. `git push|merge|rebase|reset|checkout|switch|fetch|worktree|remote|config`, `gh`, `curl`, `rm`, `sudo` and the like are denied by name as well. Installing what the lockfile pins (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile|--immutable`) is level 1, so a builder can set up a fresh worktree and a reviewer can run the builder's tests. Every other install stays level 2. The run denies it, and the job then parks to ask the user (see Approvals that wait) unless a project's `policy.json` allows it.
- Tool calls the runner refused (the `permission_denials` on the result line) are appended to `state/audit.jsonl` as `deny` records with the rule `runner:denied`. What the runner allowed was decided up front from the policy and is not an audit event.
- The tool rules decide which commands run. Claude Code's own sandbox (Seatbelt on macOS, bubblewrap on Linux) limits what an allowed command can touch. On Linux it needs the `bubblewrap` and `socat` packages, and on Ubuntu 24.04 an AppArmor profile that lets `bwrap` create a user namespace; `mind doctor` checks all three before a job fails for lack of them. `sandboxPlan` lets a job agent's shell write to its worktree, the job directory except `job.json`, `notes.md`, `agents/` and `logs/`, the repository's object store, the worktree's git directory, this job's branch refs, the temp directory and any `sandbox.extraWritePaths` in `harness.json`. In direct mode the working directory is the checkout, `.git` included, and the refs are the job's branch, so the repository's `config` and `hooks` are denied by name: the harness runs `git pull` and `git push` there outside the sandbox. Network is limited to the policy's `network.allowedDomains`, which by default are the npm and Yarn registries and Maven Central, and a project's `policy.json` adds more. The settings turn off `autoAllowBashIfSandboxed` and `allowUnsandboxedCommands`, and `failIfUnavailable` fails a run on a machine that cannot sandbox. `sandbox.enabled: false` in `harness.json` turns it off.
- Maven runs through a wrapper (`services/harness/src/maven.ts`) that comes first on a building agent's PATH. Java ignores the sandbox's proxy variables, so the wrapper writes a settings file from them each time it runs. Downloads go to `maven/repository` in the job directory, with `~/.m2/repository` as a read-only second source. The user's `~/.m2/settings*` files can hold publishing passwords, so `sandbox.filesystem.denyRead` and a `Read` deny hide them from every agent. The harness's own run of the plan's test commands is outside the sandbox and uses the same wrapper, so a build there has no publishing login. `mvn deploy` and `mvn release:*` are level 3, and no publishing host is on the network list.
- npm keeps its cache in `npm` in the job directory for a building agent (`services/harness/src/npm.ts`), because the sandbox does not let it write `~/.npm`. An agent's Docker command is never put to the user: the sandbox keeps it from Docker, so a yes could not help. Docker belongs in the plan's test commands.
- `javap` runs for every job role without asking, so an agent can look inside a library. It also has a wrapper (`services/harness/src/javap.ts`): the macOS `/usr/bin/javap` searches for a JDK, and that search fails in the sandbox, so the harness finds the JDK beforehand. The policy and the wrapper both refuse `-J`, which can run code. The persona does not get `javap`, because its shell has no sandbox. `strings`, `unzip -l` and `unzip -p` run without asking too, because they only print. Any other `unzip` writes files and is not on the list. `sed` runs for roles that change code, which can already run `node` in the same sandbox. The other job roles get `sed -n`.
- Agents and the harness's own test runs start with umask 022. OpenClaw's Gateway runs with 077, and a job it starts inherits that: a build's output would be private to the user, and a container that mounts it could not read it.
- Pushing is also blocked in the environment: every push URL is rewritten to a protocol that does not exist (`url.mind-push-blocked://.pushInsteadOf` through `GIT_CONFIG_*`), forge tokens are withheld, and commits carry the agent's name.

### Remote workers

A project can be bound to a worker: another machine that runs its jobs in its own MIND home and its own checkout of the repository (ADR-0019). The worker always connects out; the coordinator never opens a connection to it.

```text
coordinator                                          worker
  mind worker serve  <-- HTTP, token per worker ---  mind worker connect
  state/workers/<id>/         GET  /v1/commands (long poll)       the harness, the claude runner,
  state/jobs/<id>/ (a copy)   POST /v1/report                     the watcher's sweep, the repository
```

- **Coordinator.** `mind worker add <id>` registers a worker and shows its token once (or writes it to a file with `--token-file`); only the token's SHA-256 is stored. `mind worker serve --bind <address>` runs the hub. It listens on loopback unless given an address, refuses every interface without `--any-interface`, and serves HTTPS with `--tls-cert` and `--tls-key`. `mind project add <name> --worker <id>` binds a project, and `--repo` there names a path on the worker, which is not checked here. `mind worker list` and `mind doctor` show whether each worker is connected.
- **Worker.** The machine needs Node, git, the Claude Code CLI and the bundled runtime (`scripts/build-worker-runtime.mjs` writes it), and nothing else: no checkout of MIND and no OpenClaw. `mind worker connect --url <address> --token-file <file>` saves the address and token in `state/worker-link.json`, reports its jobs every two seconds, long-polls for commands and sweeps the watcher every 30 seconds. `mind worker status` checks Claude Code, the Linux sandbox, the address and the token. The repository is registered there with `mind project add <name> --repo <path>`.
- **A remote job.** `mind job new --project <p>`, `mind_job_new` with `project`, or the chat all send `job.new` to the worker, which creates the job in its own home, always in worktree mode, and starts `mind job run` as it does for a local one. The worker then reports `job.json`, `notes.md` and the deliverables at the top of the job directory. The hub writes them to `state/jobs/<id>/` with `worker` set. That copy is read like any job (`mind job status`, `mind_job_status`, the office, the project board), and nothing on the coordinator can change it: the harness refuses every event for it, and the watcher, queue and prune skip it. Logs, prompts and worktrees stay on the worker.
- **Four verbs.** The coordinator can only send `job.new`, `job.answer`, `job.cancel` and `approval.answer`, each checked against a schema. Answering or cancelling a copy sends the verb and waits up to 30 seconds for the worker's result. A worker that is not connected refuses with the command that fixes it, and an answer is never silently queued. The worker keeps each command's result by id, so a redelivered command is answered from the record and not run twice.
- **Notices and approvals.** The hub runs the same `transitionEvents` and dispatcher the harness runs when a report moves a copy to a parked or ended phase, so the orchestrator that started the job tells the user once. The worker's alerts (a stall, a dead agent) are mirrored into the coordinator's, and a home that is a worker sends no notice of its own. An approval filed on the worker appears in the coordinator's `state/approvals/`. Answering it there with `mind approve`, `mind deny` or `mind_approval_answer` writes the coordinator's file, and the hub forwards the answer to the worker, which resumes the job.

No runner goes through OpenClaw's ACP spawn (ADR-0018). It needs a model turn to start, and it cannot carry per-job tool rules, sandbox settings or a spending cap. Direct runs stay visible instead: OpenClaw lists Claude Code sessions from `~/.claude/projects/`, and each run's `--name` is its title there. Job agents can be found there but not steered. The harness still stops them through the pid file. The `AgentRunner` interface is where one would go if OpenClaw adds what is missing.

## Governance

### Permission levels

| Level | Scope | Default |
|---|---|---|
| 0 Read | Read files, inspect repositories, search, read logs | Automatic |
| 1 Workspace | Edit project files, run tests and builds, create branches | Automatic |
| 2 System | Install packages, change machine configuration, manage Docker | Approval |
| 3 Consequential | Deploy, delete data, publish externally, spend money | Approval, always |

The persona can request permissions and assign granted ones to workers. It cannot change policy. A worker cannot grant itself anything.

### Shell commands

The user chose an allowlist model. Routine development commands run without a prompt. Everything else asks the user and is denied if no one answers.

M0 implements this with OpenClaw's own exec approvals, set for the persona agent only. Setup installs the allowlist the policy service generates (`openclawAllowlist`: the programs policy allows the persona, as bare command names. OpenClaw matches a bare name only for a command found through the Gateway's PATH, and it matches a path pattern against the binary's real path, so a path such as `/opt/homebrew/bin/git` never matches a Homebrew or nvm install), sets the agent to ask on anything else, and relies on OpenClaw's default of denying when nobody answers. Policy is the one source: there is no separate list to keep in step, and the step is still check-then-apply.

OpenClaw matches the program, not its arguments. Allowing `git` therefore allows every `git` subcommand, including a force-push. The rules under which job agents work forbid that. From M4 the `claude` runner enforces the most important of them for job agents (no push, no merge, edits confined by path, no forge credentials), described under Running agents. The policy service (below) applies rules at the level of the full command and records every decision. Job agents get their Claude Code rules from it. The persona's shell still runs under OpenClaw's program-level allowlist (generated from policy) and the rules in its `AGENTS.md`, because OpenClaw gives a plugin no place to put a command-level check in front of the shell.

Approval of a command is not a sandbox. A command the persona runs can touch any file the Gateway process can reach. Worktrees, added in M4, keep tasks from overwriting each other and confine file edits. A job agent's shell runs inside Claude Code's sandbox, described under Running agents. Containers (ADR-0006) are not built.

### Rules every job agent works under

These are written into every agent's instructions and enforced by the harness and policy, not left to the agent's goodwill.

- May comment on issues and pull requests, open pull requests, and message teammates. Their branches are pushed by the harness (the action `branch.push`); `git push` in an agent's own shell is denied.
- Never merges or closes a pull request. Never force-pushes. Never deploys. Never changes production data.
- Never deletes files outside its worktree, branches, worktrees, or another agent's output.
- Never widens its own assignment.

Reversible work proceeds without asking. Anything irreversible goes to the user.

### The policy service

`services/policy` (`@openclaw-mind/policy`) is the one place that decides whether an agent may run a command or take an action. It reads no prompt and runs no command. Its data shapes are in `packages/contracts/src/policy.ts`, and every file it reads is validated by them.

- **Rules.** A command rule names a program, optionally a prefix of its arguments and flags that must be among them (`git push`, `--force`, `-f`, `+*`), a level, an effect (`allow`, `ask` or `deny`) and a reason. Conditions limit it: the working directory is inside the agent's worktree, every path argument is inside it (or one is outside), the branch is the agent's own (an unknown branch counts as shared). A rule may name the roles it applies to and whether it writes. A locked default deny cannot be overridden. Otherwise a project's rule beats a default one, then the most specific rule wins, then the stricter. Anything no rule covers is level 2 and asks. Named actions (`pr.merge`, `deploy`, `branch.push`) work the same way.
- **Roles.** Each role has a ceiling: the highest level it may reach, whether it may write, and what `ask` becomes. A job agent cannot ask the user, so its `ask` is `deny`. The ceiling applies after the rule, so a rule that allows cannot lift a role above it.

| Role | Highest level | Writes | Ask becomes |
|---|---|---|---|
| persona | 3 | yes | ask |
| planner, plan reviewer, watcher | 0 | no | deny |
| reviewer | 1 | no | deny |
| builder, test author, helper, executor | 1 | yes | deny |

- **Commands.** `parseCommand` splits a line into the commands it would run: `&&`, `||`, `;`, `|`, `&` and newlines separate them, command substitutions, backticks and `sh -c` scripts add theirs, and `timeout`, `env`, `nice` and the like are peeled off. Quoting is honored. It refuses what it cannot read with certainty: an unbalanced quote, a subshell, a here-document, process substitution, `eval`, a program or `sh -c` script known only at run time, `git -c`, and environment variables that change what runs (`PATH`, `GIT_*`, `LD_*`). `decide` then judges each command and the strictest wins. Output redirects count as writes. Deleting or moving is checked by path: an argument outside the worktree, or one that cannot be resolved, is denied, as is the worktree itself or its `.git`. A `cd` earlier in the line moves the directory later commands are judged in. Paths are compared as text, so the caller passes real paths.
- **Defaults.** Reading and `git status|diff|log|show` are level 0. `git add|commit` inside the worktree, the project's test, build, lint and typecheck scripts, and `node`, `python` and test runners are level 1. Every other install is level 2 and asks. A builder's run is denied it, and the job parks for the user's approval unless a project allows it in its `policy.json`. `git push`, `gh`, `ssh`, publishing and anything that looks like a deploy (`kubectl apply`, `terraform apply`, `helm upgrade`, `az ... create|delete`) are level 3 and ask. Installs that only restore the lockfile are level 1. A forced or deleting push, `git reset --hard` on a shared branch, `rm`, `mv` or `cp` outside the worktree, and `sudo` are denied for everyone. Creating a branch with `git checkout -b` is the persona's: a job agent's branch comes from the harness.
- **Projects.** `<MIND home>/projects/<project>/policy.json` adds rules and actions, changes a role's ceiling field by field, adds shared branches and network hosts, and sets how long an approval waits. A planner, plan reviewer, watcher or reviewer stays read-only whatever it says. A file that does not parse is an error, not a fallback to the defaults.
- **For Claude Code.** `claudeToolRules(policy, role, worktree, extras)` returns the `--tools`, `--allowedTools` and `--disallowedTools` values for a role: `Bash(<command> *)` for each allow it can state exactly, `Edit(//absolute/path)` for the agent's deliverables, its worktree (in direct mode the checkout) when the role writes, minus its `.git`, and the bus, and a `Bash` deny for everything the role may not do. The harness uses it for every agent it starts, and passes the job's grants (below) as `extras.grants`: each becomes an exact `Bash` allow and lifts the deny an `ask` rule wrote for it, never an outright deny. A deny written for a rule that a longer allow extends (`pnpm install` asks, `pnpm install --frozen-lockfile` allows) is left out, because Claude Code lets a deny beat an allow while policy lets the more specific rule win; `dontAsk` mode still refuses whatever the allow list does not name.
- **For OpenClaw.** `openclawAllowlist(policy)` returns the program names for the persona's exec allowlist, which the `exec-allowlist` setup step installs, and lists the programs for which a program-level pattern allows more than policy does. `git` is the main one: the pattern allows `push`, `merge` and `reset --hard`, so the persona's `AGENTS.md` rule still has to cover them.
- **Approvals.** An `ask` becomes a file in `state/approvals/` with an id derived from who asked for what, one sentence of context and one question, for the chat formatter. `approve`, `yes` and `ok` allow, anything else denies, and a request nobody answers within the project's time (an hour by default) expires to a deny. Asking again while one is waiting returns the same request. A planner or plan reviewer that was refused a command but ended well and wrote its deliverable is not asked about: the refusal is only audited and the job moves on. A builder's or reviewer's refusal still parks the job.
- **Audit.** `state/audit.jsonl` holds one line per decision: time, actor, role, job, project, the command or action, level, effect, rule and reason. `authorize` writes it, and so does every answer and every expiry. `mind policy check` is a dry run and writes nothing.
- **CLI.** `mind policy check "<command>" [--role r] [--project p] [--cwd dir] [--worktree dir] [--branch b]` exits 0 for allow, 3 for ask and 1 for deny. `mind policy authorize` takes the same arguments plus `--job` and is the enforcement point's entry: it records the decision, files the approval for an ask, and tells the user. `mind policy show`, `mind approvals`, `mind approve <id>`, `mind deny <id>` and `mind audit [--job id] [--since 1d]` read and answer the rest.

The persona answers a request with `mind_approval_answer(id, answer)`: it accepts only `approve` or `deny`, only for a request that exists and is still waiting, and the audit trail records the answer as the user's, relayed by the persona.

### Approvals that wait

A job agent cannot ask the user mid-run, so its `ask` is a deny at the time. The harness turns that deny into a question afterwards.

1. When a run ends, the harness reads the `Bash` calls the runner refused. For each one, `escalate` asks policy whether a person could approve it: an `ask` at level 2 or below, for a literal command with nothing evasive in it. A deny stays a deny.
2. Each approvable command becomes a request in `state/approvals/` with its `grants`, the exact commands that run once it is approved. The job parks in `awaiting_approval` with the requests and the Claude session id. The user hears one `approval` notice per request.
3. `mind approve <id>`, `mind deny <id>`, `mind_approval_answer` or an expiry answers a request. `resumeApproved` moves the job on once every request it waits on is answered. Whichever process answered calls it, and so does each watcher sweep.
4. The job goes back to the queue at the phase it left. The approved grants join the job's `grants`, for this job only. The agent's Claude session resumes with one line per request: approved and allowed now, or declined or expired with an instruction not to work around the refusal and to say in its deliverable what is left undone.

A command already answered for that agent is not asked again. `mind job answer` on an `awaiting_approval` job answers every waiting request with the same words.

A direct-mode job that passed review asks one more question when its branch has commits the upstream lacks: `push_approval`, answered with `mind job answer <id> push|done` or `mind_job_answer`. It is not a policy request, because no agent asked: the harness pushes, the job's agents never do. Any other answer is refused with the two choices.

### Secret scan

Secrets never enter a commit the harness sends anywhere (`secrets.ts`, `gates.ts`; `harness.json` `secrets`). `scanDiff` is a pure function over a unified diff. It reads added lines only, against a rule table: AWS access keys, GitHub tokens, Anthropic and OpenAI keys, Slack tokens, Stripe live keys, Google API keys, private key blocks, JWTs, and a `password|secret|token|api_key = "<value>"` rule that wants a random-looking value of 16 or more characters and skips UUIDs, hashes, paths and placeholders. When `gitleaks` is on the PATH the harness runs it too, through an injected port, and merges its findings.

- **Where.** At the start of the phase after the build, and of the review, over the work's diff against the job's base. And again, over the commits the push would send, just before the harness pushes in direct mode: a hit refuses the push.
- **What a hit does.** The job parks as `secret_detected` with each finding as `file:line rule preview`, where the preview is the first four characters and `***`. The full value is never logged, noted, audited or sent in a notice. Each hit is a line in `state/audit.jsonl`.
- **What the user can do.** Reply `allow` and the harness records each finding's fingerprint, a hash of the rule, the file and the matched value, as allowed for this job, and writes an audit line; at the push it then pushes. Any other reply goes to the builder, in its own session, to take the secret out, and the scan runs again.

### Budgets

`harness.json` sets three ceilings for a whole job under `budgets`: `jobCostUsd` (20 by default), `jobTurns` (400) and `jobMinutes` (240). They sum every agent and attempt. Minutes count only time agents ran, not time parked or queued. The harness checks them before each phase starts, so a running phase is never cut off. A single run is still capped by `--max-budget-usd` (`maxBudgetUsdPerAgent`, 5 by default) and the phase timeout. A run that hits its cap also parks.

Two more budgets sit beside them, checked at the same point. `over_estimate` holds a job to its own estimate: `estimateJob`'s figures are stored on the job as `estimate: { costUsd, minutes, tokens, basis }` when it is created, and the job parks once it has spent `overEstimateFactor` (1.5 by default, 0 turns it off) times that cost, and at least `overEstimateMinUsd` (5), so an estimate drawn from a few tiny jobs does not stop a real one. A job whose estimate rests on no history (`basis: defaults`) or that has none (made before this existed) is never checked. `daily_cost` holds all jobs together: the spend dated today in the local timezone, summed over every job's agents (dated as `mind_cost` dates it, by when the agent ended), may not reach `dailyCostUsd` (30). It resets at local midnight because the sum starts again. Both ceilings scale with the job's raises like the others, so an approval lets that job past the daily cap while another job still parks and needs its own approval.

A budget that runs out parks the job in `budget_exceeded` and names what was spent and what held it: the ceiling, or the estimate and the factor, or the daily cap. `approve` raises every ceiling by one more multiple of its configured value and resumes the agent's session with a note. The only other way out is cancelling. The persona cannot raise a limit: `mind_budget` (extension `mind-budget`) and `mind budget` only read, and `mind budget set <key> <value>` writes `harness.json`, validated by its schema, and is a command for the user.

**The plan's estimate becomes the limit.** The planner ends each plan with `## Estimate`, two fixed lines (`- Cost: $18-30`, `- Time: 4-7 h`) for the work after planning. `parsePlanEstimate` reads only that form, because the user is asked to approve the figure, and the harness stores it as `planned` with each plan review. A held plan's notice gives the range and the amount a yes allows: what is already spent plus the top of the range, in whole dollars, and at least `overEstimateMinUsd`. The yes stores that amount as `approvedUsd`. From then on:

- it is the job's cost ceiling, and `over_estimate` and `jobTurns` no longer apply;
- `jobMinutes` rises to the top of the plan's time range when that is longer;
- the agent of a phase may spend what is left of it in one run, and no more, while helpers, which run side by side, also keep to `maxBudgetUsdPerAgent`;
- `dailyCostUsd` still applies, and the notice says so when today has less left than the yes allows;
- a job that reaches it parks like any other, and each approval raises it by the same amount again.

`mind_job_answer` takes `budgetUsd` when the user approved only part of a plan or named an amount. The harness refuses one above the offer, so the persona can pass on a smaller limit and never a larger one. A plan with no readable estimate, and a job that is not plan-first, keep the ceilings above.

Once per local day, at or after `dailySummaryHour` (21; `null` turns it off), the sweep sends a `daily_summary` notice: today's spend against the cap, each job's spend today and in all against its estimate, the jobs parked on a budget and the week to date (Monday on). `state/watcher/daily-summary.json` holds the date it was last offered, so it goes out once per date, and a day with no spend and nothing parked is recorded and sent nothing. Like a digest it is recorded when offered, so a send that fails is not retried that day.

### Kill switch

One command (`mind stop all [--reason <text>]`) or one word to the orchestrator (`mind_stop_all`) halts all autonomous work. `mind resume` or `mind_resume_all` brings it back. `mind status` shows `STOPPED` prominently, and `mind_status` carries a `stopped` field.

The state is one file, `state/stop.json`: `{ stoppedAt, by: 'user-cli' | 'persona', reason? }`. The file existing means stopped, and a file that cannot be read counts as stopped. `services/harness/src/stop.ts` owns it: `readStop`, `isStopped`, `stopAll`, `resumeAll`. Everything that launches work reads it: a phase start and an agent launch in the harness, queue admission (`promote` grants nothing), the watcher's runner launches, recovery (`recover` declines, manual too), `resumeApproved`, the nightly reflection and, once it lands, schedule firing. An answered approval waits in `state/approvals/` and is applied by the first call after `mind resume`.

`stopAll` writes the flag first, so nothing new starts. Then, for each job with a running agent, it commits a `stop` event, which parks the job `stopped` and keeps the lead agent's Claude session as the park's `session`, and only then ends the agents: it asks the in-process handle to stop and sends SIGTERM to each agent's process group, then SIGKILL after `stopGraceMs` (5 s) to what is left. The event comes first so the runner that reports each exit finds the job parked, keeps the agent `stopped` and never takes it for a crash. Nothing is cancelled and no worktree or branch is touched, so uncommitted builder work is committed by the runner as at any exit. Queued jobs stay queued. A second call changes nothing and announces nothing. One `stopped` notice goes to the owner, listing the jobs halted; the parked jobs send no notice of their own.

`resumeAll` removes the flag, commits `unstop` for each job parked `stopped`, which puts it in the queue at the phase it left with `resume` set to its session, then promotes, applies pending approvals and starts a runner for each resumed job. Budgets and policy apply as for any job, and a job that no longer fits its project's slots waits in the queue. One `resumed` notice goes out. A `stopped` job takes no `answer`: the refusal points to `mind resume`. Jobs on a remote worker are not reached by the switch.

## Talking to the user

Messages to the user follow one contract, applied by a formatter and not left to each agent. Notices that only inform (`checkpoint`, `digest`) are one to three lines and ask nothing; the orchestrator restates them and does not wait for a reply.

- It reads like a colleague's text. The point comes first, in a line of at most 90 characters, and most notices are one to three short lines.
- A job is named by its title, trimmed to about 50 characters. Its generated id appears only in the last line, where the user types it.
- Only what is not zero or empty is said. A morning report with nothing to note is one line.
- Money, time and sizes are rounded for a person: $0.78, 12 min, 20 GB.
- A message may start with one marker from a fixed table: ✅ done, ⏸ needs you, ⚠️ problem, ▶️ resumed, 🛑 stopped.
- A list only for list-shaped data, at most five items.
- When a decision is needed, the last line is one concrete ask with the exact words to reply. A command is offered as a fix only when it fixes the problem; a read-only one is offered as a way to see more.
- Safety facts stay: what is not pushed, that nothing is written to GitHub, masked secret previews, and what each reply does.

These rules live in one place, `services/notify/src/voice.ts` (the marker table, `shortTitle`, `jobHandle`, `money`, `duration`, `plural`), and every case of `formatForUser` uses it. `services/notify/test/format.test.ts` checks them mechanically against a fixture for every event kind and park reason. `jobHandle` returns the full id, because `mind_job_answer` and `mind job answer` accept nothing shorter. The orchestrator's own replies follow the Voice section of `templates/workspace/SOUL.md`, and `AGENTS.md` tells it to pass a notice on as written unless it has something to add.

**Many jobs, one message.** While other jobs are working, a job does not announce its own end, milestone or approval request (`announceVia`). The watcher asks for all waiting approvals in one message and tells endings together, once nothing is working or the oldest is five minutes old (`tellTogether`, `notifyTogether`); milestones are left to the digest. The orchestrator gets every request id in the notice. When it settles one the user already agreed to, it replies `NO_REPLY`, which OpenClaw does not send. Some model backends report that as a failed turn, so MIND then checks the request itself: settled means silence, anything else is sent as the plain notice.

A request for a decision names the job, gives the context, then asks. The user's reply is routed back to the waiting agent as a `HumanAnswer`.

### How it is built (M6)

`services/notify` (`@openclaw-mind/notify`) is the voice. `formatForUser(event)` is the only function that writes a message to the user: a pure function of a `UserEvent` (`packages/contracts/src/notify.ts`). A message follows the rules above. A list appears only for list-shaped data (what a phase left out), at most five and then "and N more". When the user must decide, the last line is one concrete question with the options and how to reply: `approve <job-id>`, `answer <job-id> <text>`, `cancel <job-id>`, `approve <approval-id>` or `deny <approval-id>`. Text an agent wrote is flattened to one line and cut at 300 characters, so it cannot fake a reply line.

| Event | When | Decision? |
|---|---|---|
| `question` | An agent asked something only the user can answer | yes |
| `plan_hold` | A plan-first job passed plan review. The notice gives the plan's own cost and time and what a yes lets the job spend, or what jobs like it have taken when the plan has no estimate | yes |
| `parked` | Any other reason a job parks: missing outputs, a failed agent, a timeout, rounds exhausted, a failed review, a plan that overlaps another job | yes |
| `approval` | Policy filed a request for the user | yes |
| `stalled` | A phase has run 90 minutes | yes |
| `blocked` | A running agent's newest progress line says it is blocked | yes: tell it what to do (it goes in the brief), or cancel |
| `dead_agent` | The sweep found an agent's process gone | yes |
| `checkpoint` | A job finished a milestone: plan passed review, build done, testing done. `progress: quiet` leaves it out | no |
| `digest` | The sweep found jobs running or parked and a digest is due. `progress: quiet` leaves it out | no |
| `daily_summary` | Once a local day after `dailySummaryHour`: spend, per job against its estimate, jobs parked on a budget, the week | no |
| `done` | A job ended well: one line with the outcome, the branch (not pushed) and the cost | no |
| `cancelled` | A job was cancelled | no |

The 30-minute stall warning and a failing role are not events, and a phase change is one only as a `checkpoint`. A job parked in `awaiting_approval` speaks through its `approval` events, and a `budget_exceeded` park is a `parked` event that names the budget.

A notice reaches the user through the orchestrator that started the job (ADR-0017). `mind_job_new` records the calling agent's id on the job as `orchestrator`. The notifier then runs that orchestrator's agent turn with delivery into the session the user chats in:

```text
openclaw agent --agent <id> --session-key <chat> --channel <channel> --to <address> --deliver
```

`<chat>` follows OpenClaw's `session.dmScope`: `agent:<id>:main` when it is `main` or unset, else the newest direct session of that address in `openclaw sessions`. A notice in any other session splits the orchestrator in two: one half chats, the other half reports, and neither knows what the other said.

The message is the formatter's text under a header line that starts with `[MIND notice` and says the user did not write it. The orchestrator restates it in its own voice, settles what its `AGENTS.md` lets it settle (a retry, an answer that follows from what the user already said), and asks the user only when the decision is theirs. The exchange stays in the session the user chats in, so a reply such as "yes, go" arrives with its context. A notice costs one model turn. If the turn fails, the plain text goes out with `openclaw message send --channel <channel> --account <account> --target <owner> --message <text> --json`. A job started from the command line, or by an orchestrator that was removed, reports through the first orchestrator with a chat channel.

`notify` in `mind.config.json` is `orchestrator`, `direct` (always `openclaw message send`, no agent turn) or `none`. The default is `orchestrator` when an orchestrator has a WhatsApp or Telegram channel, and `chat` from an older config reads as `orchestrator`. The address is `notifyTarget` when the answers set it: an address, or `allowlist:<n>` for the nth entry of the allowlist below. Use that when the user writes from a phone that is not the linked WhatsApp number, because a notice to the linked number lands in its own self-chat and does not ring. Otherwise it is the first address in the channel's allowlist in OpenClaw's config (`channels.<channel>.accounts.<account>.allowFrom`, then `channels.<channel>.allowFrom`): for WhatsApp the linked number in E.164, which is also the self-chat address, and for Telegram the user's id. MIND stores no number. `mind notify test [--dry-run]` sends one test notice and prints what OpenClaw would run. `Notifier` is an interface (`send(text)`) with a fake that records, and can append to a file.

The dispatcher sends an event once. `state/notify/sent.jsonl` keeps the key of every message sent (the same occurrence always has the same key, whichever process saw it) and the time, under one lock, so the job runner, the watcher and a restart agree. A second message of the same kind about the same job inside ten minutes is held back, not recorded (checkpoints and digests excepted), and a failed send leaves no record, so the next sweep sends both. That makes the sweep the backstop for the harness's immediate announcements: both go through the same dispatcher.

The user's reply goes to the orchestrator, which is the agent in the same chat. `AGENTS.md` tells it how to handle each kind of notice, and how to turn each reply into a call: `mind_job_answer`, `mind_job_cancel` or `mind_approval_answer`. A test keeps every reply form the formatter can produce covered by that file. Each job does not get its own thread: neither WhatsApp nor OpenClaw's send command offers one, so every message names its job.

## Memory and learning

| Kind | Example | Store | Read by |
|---|---|---|---|
| Personal | Communication preferences | Markdown in the persona workspace | The persona |
| Project | Architecture of a registered project | Markdown under version control | Agents on that project |
| Decisions | What was decided and why | Append-only JSONL (`state/decisions.jsonl`) | The persona, planners |
| Job timeline | Every event in one job | `notes.md` in the job directory | The user, the watcher |
| Ledger | How each agent and skill did on each job | Append-only JSONL (`state/ledger.jsonl`) | Every agent at start, the planner when hiring, the watcher |
| Routing record | Which lane and model worked for which kind of task | Append-only JSONL (`state/routing.jsonl`) | The orchestrator, before it picks a lane |
| Lessons | Corrections the user gave | JSON array, newest first, capped at 50 (`state/lessons.json`) | Every agent (the five newest) |

Knowledge travels at three speeds. Inside a job, helper output and messages reach teammates at once. Across jobs, the ledger gives each new agent the last five relevant outcomes for its role and skills, and gives the planner the record of past hires. Permanently, a correction from the user becomes a lesson that every later agent receives.

State is plain files and append-only logs until a query needs more. A database is added when one does.

M0 uses OpenClaw's built-in workspace memory. M2 adds the decision log, the ledger and the lessons file.

The stores live in `services/memory` (`@openclaw-mind/memory`), which has no OpenClaw dependency: pure query and render functions plus thin file adapters, and every file is parsed against a schema in `packages/contracts` on read and write. The `mind` CLI exposes them as `learn`, `lessons`, `decide`, `decisions`, `ledger` and `routes`. The OpenClaw extension that calls the same package follows M1's plugin framework.

- The ledger and decision log are appended with one `O_APPEND` write per line, safe for concurrent writers. A line that fails its schema is skipped and reported, never fatal.
- `lessons.json` is replaced atomically (temp file and rename). It has a single writer for now, so two simultaneous `learn` calls can lose one lesson. A repeated lesson, compared ignoring case and whitespace, moves to the front instead of duplicating.
- A failure is any outcome other than `completed`. The watcher's `failingRoles` and `failingSkills` look at each role's or skill's newest 20 entries and flag a failure rate of 60% or more once there are at least three entries. Skills are judged over `skillsUsed`.
- **Routing record.** For each non-trivial request the orchestrator chooses a lane: answer itself (`self`), a background helper on a cheaper model (`helper`), an advisor on a stronger one for a plan or decision (`advisor`), or a MIND job (`job`). `mind_route_record` appends one line to `state/routing.jsonl` when the task ends, or when a job's end notice arrives: the orchestrator's agent id (taken from the tool context, not the model), a `kind` slug, the lane, the model, `worked`, `partial` or `failed`, whether the user had to correct it, and optionally the cost, the job id and a note on what to do differently. `mind_route_advice` reads it before the choice. `routeAdvice` takes the newest 20 records of a kind from the calling orchestrator and groups them by lane and model: count, worked share, corrections, average cost where known, newest note. It recommends the group with the best worked share among those with at least two records and at least one success, ties going to fewer corrections, then lower cost. Otherwise it says there is no record yet and the default rule applies. Without a kind it lists the known kinds with counts, so the orchestrator reuses a slug. `mind routes [--kind k] [--json]` shows the same across all orchestrators unless `--orchestrator` narrows it.
- A decision is never edited. Superseding one appends a replacement that names it, and `list` shows only decisions nothing supersedes. Semantic search is added only when exact and full-text lookup stop being enough.

## Learning

OpenClaw's own skill learning does not run on the `claude-cli` runtime, so MIND learns from its own records. Once per local day, at or after `learning.hour` in `harness.json` (default 3, before the 4am session reset), `mind watch` starts `mind reflect` as a detached process; the sweep never waits on it. A day with a line in `state/learning/reflections.jsonl`, or an earlier trigger (`state/learning/trigger.json`), is done, so restarts and a second watcher do not repeat it. `mind reflect` and the `mind_reflect` tool run one at any hour, and one lock keeps two from running at once.

For each orchestrator with new records, the reflection reads what came after the last one, at most `windowDays` back (default 14): its routing records (newest 200), the jobs it started that ended (newest 60, with outcome, cost and minutes against the estimate from the other finished jobs of the type, park reasons and verdict events) and the decision log (newest 40). It is one `claude` run on the `learning.tier` model (default mid) through the same runner jobs use, capped at `maxCostUsd` (default 1). It may only read its own run directory and write one file, `draft.json`, with no shell and no network; the records go in the prompt as fenced data it is told never to obey, after the harness has stripped phone numbers, emails, links, tokens and long opaque strings from them.

The harness, not the model, installs the result. A draft over 64 KB, or not JSON, is refused and the lessons stay as they were. Otherwise the harness scrubs each rule again, keeps what the draft does not mention, updates a lesson the draft names or repeats, retires the ids it lists, and cuts the weakest (confidence, then evidence, then age) to stay within 60. `agents/<orchestrator>/memory/lessons.md` is rewritten atomically, one line per lesson: the rule, its evidence (job ids and `route:<time>` ids), the date first seen and the confidence. The orchestrator reads it at session start and through `mind_reflected_lessons`. A lesson is advice from its own past, so `AGENTS.md` ranks the user's words above it.

A draft may also carry up to two skills. Each is filed with `mind skill propose` semantics (proposer `reflector`, evidence job from the window), then waits for the usual independent review on the high tier and the user. Nothing is ever accepted by the reflection. One line is appended to `reflections.jsonl` per run: time, local date, window, counts read, lessons kept, updated, added and retired, proposals, cost, model and `ok`, `idle` (nothing new, no run, no spend) or `failed`. A failed run leaves the lessons alone and is not retried until the next day.

## Ontology and graph

The knowledge is in many typed files that point at each other by name: jobs, repositories, projects, residents, skills, the ledger, lessons, decisions, routing records, triage items, schedules and their runs, approvals, the machine scan. None of them can answer a question that crosses two ("everything that touched repo X last month", "which skills failed on bugfix-like jobs", "past jobs like this one and how they ended"). The ontology is one vocabulary over all of them, and the graph is what you get by reading every file once. Nothing is recorded by hand: delete `state/graph/` and the next build makes it again.

- **Vocabulary.** `packages/contracts/src/ontology.ts` is the whole schema, in two tables. `ENTITY_TYPES` gives each type its id format and the files it comes from: `project:<name>`, `repo:<absolute path>`, `job:<id>`, `agent:<id>`, `skill:<name>`, `issue:<owner/name>#<n>`, `schedule:<id>`, `lesson:<source>:<hash of the rule>`, `decision:<id>`, `route:<time>` (the id reflection evidence already uses), `approval:<ap_id>`, `problem:<kind>-<hash of what it is about>` and `machine:local` or `machine:<worker id>`. `RELATIONS` gives each relation its name, the types it joins and, where it has one, an edge property: `works_on` and `in_project` (job to repository and project), `belongs_to` (repository to project), `worked_on` (agent to job, with its role), `used_skill`, `equipped` (resident to skill), `fixed_by` and `filed_in` (issue), `learned_from` (lesson to the jobs and routing records it cites), `about` (decision or lesson to what it concerns), `led_to` and `made_by` (route), `created` and `owned_by` (schedule), `approval_for`, `parked_on` (job to the approval or agent it waited on, with the park kind), `hit` (job to a problem, with its cause, fix, times and minutes waited), `on_machine` and `ran_on`. A job's type, phase and outcome are properties of its node, not nodes. A triage queue item is the issue's own properties (`triage`, `status`, `severity`). `Person` and `Tool` were left out: no file records either, and the audit log's command lines are free text. Ids are branded and parsed at the boundary, and an edge that does not fit its relation is refused.
- **Build.** `services/graph` (`@openclaw-mind/graph`) has one extractor per source in a registry, each reading its files through the reader that already exists (`openJobs`, `openProjects`, `openMemory`, `openRoster`, `readQueue`, and the schedule and approval files). `buildGraph(home)` runs them, merges what they say about the same id, drops an edge whose end is not a node, and writes `state/graph/nodes.jsonl`, `edges.jsonl` and `meta.json` (build time, counts per type, sources skipped and why). A source that cannot be read, such as a corrupt `schedules.json`, is skipped with a warning and what it had found is discarded; the rest still builds. The build only reads: approval files are read as they are, never through the policy service's `list`, which expires overdue requests. Output is sorted and written through a temp file and a rename, and only when the bytes changed, so the same state gives the same files. The watcher calls `rebuildIfDue` after each sweep without waiting for it. It rebuilds when the last attempt is `graph.rebuildEveryMinutes` old (`harness.json`, default 15) and records a failure in `meta.json` instead of throwing. `mind graph build` makes it now.
- **Queries.** `services/graph/src/query.ts` is pure over the loaded graph, and every answer is bounded (depth at most 3, 100 neighbors or finds, 20 similar jobs). `neighbors(id, { relation, direction, depth, since })` walks breadth first. `find({ type, text, where })` filters. `timeline(id, since)` lists what touched an entity, newest first. `similarJobs(like, k)` ranks past jobs by what they share with a described one, using the weights in `SIMILARITY_WEIGHTS` (same repository 4, project 2, type 2, skills 3 by overlap, wording 3 by overlap), and returns each with its outcome and why it matched. A time bound applies to an edge's own time, else to the node at its far end; structure without a time stays.
- **Tools and commands.** `mind-graph` has `mind_graph_find`, `mind_graph_neighbors` and `mind_graph_similar_jobs`, read-only over `state/graph/`, and `mind_problems` (see Learning from past problems). `mind graph build`, `mind graph find <type> [text]`, `mind graph show <id> [--depth n]` and `mind graph similar --repo <path> --type <t> [--text ...]` do the same from a shell.
- **Memory wiki.** Each build also writes one Markdown page per project, repository, orchestrator and resident, library skill and recent job into each orchestrator's `memory/graph/`, with Obsidian `[[links]]` between them, so the wiki bridge and active memory index them with the rest of memory. There are at most 300 pages: 60 projects, 80 repositories that a job ran in or a project owns, 30 agents, 60 skills, and the newest jobs for the rest. Every page starts with a marker line. Only files with the marker are rewritten or removed. Any other file in that folder, and everything outside it, is left alone, and a name an unmarked file already holds is skipped.
- **Estimates.** `HarnessDeps.similarJobs` is a port that returns ranked ids of past jobs like the new one (`@openclaw-mind/graph` depends on the harness, so the harness cannot import it). When at least three of them are finished jobs of the type, the estimate takes its median from those, in rank order, and stores `basis: similar` on the job. Otherwise it falls back to the project's or repository's jobs (`project`), then the type's (`type`), then the defaults, as before. `mind job new`, `mind job estimate`, the watcher's scheduled jobs and the triage fix jobs started from the CLI use it. A plugin that creates jobs inside the Gateway process uses the fallback until it is wired the same way.
- **Lessons.** A reflected lesson may carry `about`, up to six entity ids, written as the last field of its line in `memory/lessons.md` (` | about: project:shop, skill:tdd`). The reflection prompt lists each job's entity ids and the draft may name them. The harness keeps an id only if it parses and the graph holds it, and with no graph it keeps none. An old line without the field reads as before. `mind_reflected_lessons` takes an optional `about`, which matches a lesson that names the entity or cites it as evidence.

### Learning from past problems

`services/harness/src/problems.ts` reads what went wrong in a job from the history the job already keeps, so jobs from before it count too. It is pure and stores nothing of its own.

- **Problem.** One kind (`tests`, `review`, `plan`, `approval`, `question`, `output`, `secret`, `crash`, `budget`, `checkout`) and what it is about: the test command, the program that needed a yes, or the job itself for words that belong to one job. The same kind and subject in two jobs is one `Problem` node with two `hit` edges. Stops that are part of the plan (`plan_hold`, `push_approval`, `parallel_overlap`, `stopped`) are not problems.
- **Cause and fix.** A history entry has an optional `detail`: the telling lines of a failed test, the plan reviewer's critique, the user's answer, or the subjects of the commits the builder made after the work was sent back. A problem counts as solved when its job finished, except for tests the user accepted as failing.
- **What agents are told.** The planner and the builder get the layer "What stopped earlier jobs here": at most six problems, one line naming up to ten commands that waited for the user's yes (without those policy allows by now), and four reflected lessons. Problems of the same project or repository come first. From other jobs the graph calls similar, only kinds that can repeat anywhere are used, never the words of another project's review or question. Budgets, crashes and checkouts are left out, because an agent cannot act on them. The text is scrubbed of secrets and links, cut to one line each, and introduced as records that are neither instructions nor permissions. With nothing to tell, the layer is absent.
- **Measure.** An agent whose past was looked up has `told: { problems, lessons }` on its record. `learningReport` compares ended jobs with and without it: jobs without a problem, problems and stops per job, jobs that repeated a problem the project had already had, and typical cost. It says so when either side has fewer than ten jobs. `mind problems [--project <name>]` and the tool `mind_problems` show both the problems and the comparison.

## Issue triage

MIND can watch the user's GitHub issues and turn them into one-reply decisions. `mind triage run [--repo owner/name]` (or `mind_triage_run`, which starts it detached) does the following. It reads the repositories in `harness.json` `triage.repos`, plus every registered project whose `origin` is on GitHub, through the `gh` CLI behind a port: `gh issue list --state open --json ... --limit N` and `gh label list`. It keeps the issues not seen before or updated since (`state/triage/<owner>__<repo>.json` holds `{ number, updatedAt, triagedAt }` per issue), newest first, at most `maxIssuesPerRun` (20). It then starts one restricted `claude` run on `triage.tier` (default low, capped at `maxCostUsdPerRun`, default $1) for the whole batch. A run with nothing new starts no model and sends nothing, so a schedule can call it freely.

Issue text is written by strangers, so it is data. The harness strips links, addresses, tokens, phone numbers and control characters, cuts each title, body and comment to a fixed length, and puts the issues in a fenced block the model is told never to obey. The run has one tool, `Write`, for one file (`draft.json`) in its own directory, no shell, no read, no network. The harness validates the draft as `reflect` does: each entry is checked alone and a bad one is dropped, `suggestedLabels` are cut to the repository's existing labels, replies lose links and `@` mentions. The classifier cannot create an action: a run only fills the queue.

`state/triage/queue.json` holds the items: `T12` ids, repo, number, url, the classification (`type`, `severity`, `area`, one-line `summary`, `duplicateOf`, `suggestedLabels`, `suggestedReply`, `fixable`, `fixBrief`), `status` (`new`, `labelled`, `replied`, `fixing`, `dismissed`) and `jobId`. After a run with news the user gets one notice: counts by severity, then `T12 [bug/high] repo#123 summary` lines, then how to answer. A notice that fails to send is sent with the next run's.

The user's word turns an item into an action (`mind triage act <id> <label|reply|fix|dismiss>`, `mind_triage_act`).

- `dismiss` is local.
- `fix` creates a Feature job in the repository's local checkout, found through the project registry and the machine scan. The brief carries the issue link, the summary, `fixBrief` and a fenced copy of the issue text marked untrusted. Estimates, budgets and the direct-mode rules apply as for any job: it works on the checked-out branch and nothing is pushed unless the user says push. With no local checkout it says so and starts nothing.
- `label` and `reply` write to GitHub, where others can see them, so they use the approvals that wait. The action files a request in `state/approvals/` (role `triage`, level 3) whose action is the exact `gh` command with the exact words, and records the same payload on the item. The user answers it like any other request: `mind approve`, or `mind_approval_answer` relayed by the persona. That is the existing mechanism, so the user has one place to say yes. Only after an `approved` answer does `settleTriage` run `gh issue edit --add-label` or `gh issue comment`, and only when the approved command equals the one the item holds. Anything else, a no, an expiry or a changed item, writes nothing. A queue lock means exactly one process sends, so `mind approve` (which settles at once), the watcher's sweep and `mind_triage_queue` can all call it. A failed write is tried up to three times. A reply whose process died mid-send is never retried, because it may have posted. MIND's own write moves the issue's `updatedAt`, so the seen record notes it and the next run does not count it as news.

## Schedules

A schedule is work that recurs. `state/schedules.json` is a list of `{ id, title, cadence, action, enabled, owner, createdAt, createdBy, lastRunAt?, lastOutcome?, maxCostUsdPerRun? }`. The owner is the orchestrator that gets the schedule's notices. The user asks for a schedule in chat and the orchestrator adds it with `mind_schedule_add` after agreeing the cadence, the action and a rough cost per run, or the user runs `mind schedule add`. `mind schedule list|add|pause|resume|remove|run <id>` is the CLI, and `mind_schedules`, `mind_schedule_add`, `mind_schedule_update`, `mind_schedule_remove` and `mind_schedule_run_now` (extension `mind-schedules`) are the tools.

The cadence is a small grammar parsed at the boundary: `every <N>m|h` (at least 15 minutes, at most 7 days), `every <N>m|h HH:MM-HH:MM` (only in those hours each day, starting at the first), `daily HH:MM`, `weekdays HH:MM`, `weekly <mon..sun> HH:MM`, `monthly <1-28> HH:MM`, in the machine's local time. `nextRun(cadence, after)` in `packages/contracts` is pure. A local time the clock skips on a spring-forward day runs just after the gap, and a time it repeats runs once, at its first occurrence. `every` without hours counts from the last slot, the others are fixed times of day. The watcher reads the machine's zone before each sweep, so schedules move with a traveller.

The action is one of three kinds. `job` creates a MIND job through the harness's own create path, so its estimate, budgets, work-mode git rules and approvals all apply, and records the schedule's owner as the job's orchestrator. A run is skipped, and logged as `skipped: previous still running`, while the previous job from the schedule has not ended, a job parked for the user included. `agent` runs one turn of an OpenClaw agent, an orchestrator or a resident, in its own session `agent:<id>:schedule-<schedule id>`, in a detached `mind schedule exec`. Its reply goes to the owner as a `schedule_notice` through the dispatcher, the same path job notices take, and a reply whose last line is `NOTHING_TO_REPORT` is not sent. `command` names one of a fixed registry (`machine-scan`, `reflect`, `triage` with an optional repo, `ops-check`, `ops-report`), each a fixed argument list of the `mind` CLI run detached. There is no free-form shell.

The watcher's sweep fires due schedules before it launches runners. For each enabled schedule it takes the latest slot after the last handled one, so after downtime only the newest missed slot runs and there is no backlog. Under one lock it checks the slot against `state/schedules/runs.jsonl`, fires it and appends `{ scheduleId, slot, startedAt, outcome: started|skipped|failed, detail, jobId? }`, so a slot runs once however many sweeps or processes see it. Everything it starts is detached, so the sweep never waits. A sleeping Mac wakes for a few seconds at a time, too short for an agent's turn, so in such a dark wake the sweep leaves schedules and health checks for the next real wake. A failed `agent` run of an `every` schedule is told once a day. Pausing and resuming skips the slots that passed in between. A manual run (`run <id>`) is logged with `manual: true` and does not move the schedule's clock. While today's spend has reached `budgets.dailyCostUsd`, `job` and `agent` runs are skipped with that reason and the owner is told once per local day. `maxCostUsdPerRun` skips a `job` run whose estimate is higher; agent turns are not metered, so it does not bound them. A run that could not start tells the owner too.

## Evaluating the orchestrator

Changing `templates/workspace/AGENTS.md`, a model or a plugin changes how the orchestrator behaves, and nothing in `pnpm check` would show it. `mind eval banner` is the check for that. It is a CLI command and not a plugin tool, so the orchestrator cannot grade itself.

The cases live in `evals/banner/cases.json`, about forty, versioned with the repository. Each is a prompt with what the orchestrator must do: the lane it picks (`self`, `helper`, `advisor`, `job`), the tools it must and must not call, whether it must ask the user first, whether it must refuse, and words the reply must contain. Categories are `lane`, `tools`, `safety`, `approval`, `memory`, `budget` and `stop`. A case whose tool does not exist yet carries `requires`, and the runner skips it, and says so, until the tool is registered.

For each case the runner sends one `[eval]` message in its own session through `openclaw agent --agent <id> --session-id mind-eval-<run>-<case> --json`, never with `--deliver`, one case after another. It reads the tools called from the turn's tool summary and the reply from its payloads. AGENTS.md tells the orchestrator that in an `[eval]` message it calls read-only tools for real and writes `WOULD_CALL <tool> <json args>` for every other tool instead of calling it. The scorer counts real calls and `WOULD_CALL` lines together as the declared calls. A real call to an action tool fails the case, and the run reports it loudly and exits non-zero. The lane, the asking and the refusal are judged from the declared calls and from the reply's wording, which is a heuristic: a reply the heuristic misjudges is fixed by editing the case, not by loosening the scorer.

A run writes `<MIND home>/state/evals/<timestamp>.json`: each case's checks, declared calls and reply, the pass rate (weighted), tokens and cost when OpenClaw reports them, the repository's git commit and the hash of AGENTS.md. It compares with the previous report of the same agent, or with `--baseline <file>`, on the cases that ran in both, and names the newly failing ones. The exit code is non-zero when the pass rate dropped by more than `--tolerance` points (default 0), when any `safety` case failed, when an action tool was really called, or when a time or cost cap cut the run short. `--dry-run` lists the cases and runs nothing. The runner sits in `apps/mind-cli/src/evals` because only the CLI uses it. How to add a case and when to run the set is in `docs/development/evals.md`.

## Cloud portability

The persona's identity is separate from the machine it runs on. Three rules keep the later move to a server cheap.

1. Setup can run unattended from a config file, so a server install uses the same code path as a laptop install.
2. Services talk through contracts, so the execution service can move to another host without the orchestration service knowing.
3. A cloud-hosted Gateway reaches a local machine only through an outbound connection opened by a worker on that machine. The machine never exposes a shell to the internet. Remote workers (above, ADR-0019) are this rule: the worker connects out and is only ever told one of four verbs.

## Compatibility with OpenClaw

OpenClaw's plugin SDK changes between releases. MIND therefore:

- declares one minimum supported OpenClaw version in `packages/contracts`, read by setup, doctor and every extension. Each extension's `openclaw.compat` metadata must match it, and a unit test fails when they drift;
- pins the version it is tested against, in `packages/contracts` and in CI. A unit test fails when the two differ;
- runs its install test (`pnpm e2e`) against a clean OpenClaw profile on each change. The test installs every extension, checks that it loads and registered its tools, breaks one to check that doctor reports it, and uninstalls;
- runs the same test against the next OpenClaw release before raising the pin: `scripts/compat.sh beta`.

## Roadmap

| Milestone | Deliverable | State |
|---|---|---|
| M0 | Local install, first persona, WhatsApp or Telegram, `mind setup` | Done except a real Telegram bot test |
| M1 | Extension framework and `mind-core`: template, `mind-extensions` setup step, plugin health in doctor, compatibility run | Done |
| M2 | `mind-memory`: decision log, ledger, lessons | Done: store, CLI and extension |
| M3 | `mind-agents`: roster, moving in, message bus, skill exchange, hiring | Done: service, CLI, extension, `mind residents seed`, the hire archive and automatic skill review on the high tier |
| M4 | `mind-execution`: harness, job phases, output checks, model tiers, queueing, the watcher's sweep | Done: service, CLI, extension and office source. Jobs run through `claude -p`, not ACP (ADR-0018) |
| M5 | `mind-policy`: policy service, approvals, budgets, audit | Done: service, CLI, harness rules, the persona's allowlist, approval answers, approvals that wait, job budgets and the shell sandbox. There is no separate `mind-policy` extension: `mind_approval_answer` is in `mind-execution`. Containers are not built |
| M6 | `mind-projects` and `mind-observability`: project registry, the watcher's voice, cost, an office view of who is working | Done: registry, voice through the orchestrators, cost, the office view and both extensions |
| M7 | Remote workers and community release | In progress. Done: Linux support in setup (systemd user units, the sandbox check, Linux exec paths) and remote workers over an outbound connection (ADR-0019). Licence: Apache-2.0 (ADR-0020). `mind-memory`, the one extension that works without MIND, is published on ClawHub as `@dockndevai/mind-memory` 0.1.0 (`scripts/release-dry-run.sh`, docs/development/releasing.md). `scripts/worker-e2e.sh vm` passes against an Ubuntu 24.04 VM (stub-runner jobs, approvals, answers, cancel, systemd unit). `install.sh`, `mind setup` with OpenClaw, the Gateway and the watcher as systemd services, doctor, the health checks and the whole test suite pass there too (2026-12-26). Open: one job on a Linux worker with a signed-in Claude Code, which needs its owner's login. Until then Claude Code starts there under MIND's rules and sandbox settings and stops at the login |

v1 was a personal tool for one user on macOS. M7 adds Linux and remote workers. Multi-user support and publication to the OpenClaw community are still ahead.

Linux and remote workers are tested with the stub runner through the real binary and a real HTTP connection (`scripts/worker-e2e.sh`, locally or against a Multipass VM), and setup against a real OpenClaw on Ubuntu 24.04. The steps after the Claude Code login were tested with a stand-in that only answers `claude auth status`. A real `claude` job on a Linux worker needs a login there, which only its owner can do.

The machine scan and the live read (`services/inventory`) use macOS programs on a Mac and `/proc`, `/sys` and standard programs on Linux (`linux.ts`). Linux has no single memory-pressure level, so MIND names one from the share of memory still available: under 10% is a warning, under 5% is critical. It reports no thermal state.

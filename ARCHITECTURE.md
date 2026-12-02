# MIND architecture

MIND (Multi-agent Intelligence & Networked Delegation) is an agentic operating system built on an unmodified [OpenClaw](https://docs.openclaw.ai). A user talks to one persistent agent over a chat channel. That agent plans work, assembles a team of specialist agents per project, runs the work through a verification loop, and asks the user before anything consequential.

This document describes the target design and marks what exists today. Decisions with lasting consequences are recorded in [docs/adr](docs/adr). Work is tracked as GitHub milestones M0 to M7 and their issues.

## Terms

| Term | Meaning |
|---|---|
| MIND | The platform in this repository. |
| Persona | The agent a user talks to. Each user names their own (Banner, Jarvis, Vision). MIND never hardcodes a persona name. |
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
    U[User] -->|Telegram, later WhatsApp| GW
    U -->|browser| UI[OpenClaw Control UI]
    UI --> GW

    subgraph OC[OpenClaw, upstream and unmodified]
        GW[Gateway: channels, sessions, routing]
        P[Persona agent]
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
    EXES --> CC[Claude Code sessions over ACP]
    EXES --> WT[Git worktrees and Docker]
    POLS -->|approval request| GW
```

Three ownership boundaries hold the design together.

1. **OpenClaw owns the agent platform.** Gateway, channels, sessions, agent lifecycle, the Control UI and the ACP bridge to coding harnesses. MIND configures these and never patches them.
2. **MIND owns its capabilities.** Each one ships as an extension. An extension is a thin adapter. It translates between OpenClaw's plugin interface and a MIND service.
3. **MIND services own the business logic.** Task state, policy decisions and memory records live in services with their own contracts. If OpenClaw changes its plugin SDK, only the adapters change.

## Layers

| Layer | Responsibility | Provided by |
|---|---|---|
| Interaction | Human communication | OpenClaw channels (Telegram first), Control UI |
| Orchestration | Persona, delegation, agent lifecycle | OpenClaw agents plus `mind-agents` |
| Intelligence | Reasoning and coding | Claude Code CLI as model backend, ACP sessions for coding work |
| Execution | Running tasks in isolation | `mind-execution`, Git worktrees, Docker |
| Governance | Permissions, approvals, memory, audit | `mind-policy`, `mind-memory`, OpenClaw exec approvals |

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
│   └── mind-core/          the mind_status tool, and the template for new extensions
├── services/               memory, agents, harness, policy, notify
├── skills/                 specialist role definitions (from M3)
├── templates/
│   ├── workspace/          persona workspace files rendered by setup
│   └── roles/              the role templates job agents start from (M4)
└── docs/
    ├── adr/
    └── development/        how to write an extension
```

Directories appear when the milestone that needs them starts. The tree above marks which milestone that is.

## Extensions

An extension is an OpenClaw plugin under `extensions/<name>/`: TypeScript, built to JavaScript, with a manifest generated from its code. `extensions/mind-core` is the first and doubles as the template. [docs/development/extensions.md](docs/development/extensions.md) says how to copy it.

Setup owns the install. The `mind-extensions` step walks a registry in `apps/mind-cli/src/extensions.ts` (`{ name, path, configFor }`) and, for each row, installs the built package, sets its config for this MIND home and enables it. It records what it installed so `mind uninstall` removes only that. `mind doctor` runs the same check, which also loads each extension and fails with the load error and a fix.

## Where things live on a machine

MIND keeps four locations apart so that each can be backed up, upgraded or removed without touching the others.

| Location | Default | Owner | Contents |
|---|---|---|---|
| Platform code | wherever the repo is cloned | MIND | This repository. No user data. |
| MIND home | `~/mind-home`, asked at setup | MIND | `mind.config.json`, persona workspaces, project worktrees, runtime state |
| OpenClaw state | `~/.openclaw` | OpenClaw | Gateway config, credentials, sessions. MIND writes here only through the `openclaw` CLI. |
| Secrets | OpenClaw credential store, macOS Keychain | OpenClaw | Bot tokens, model credentials. Never in the repo, MIND home config or memory files. |

MIND home is laid out by purpose:

```text
<MIND home>/
├── mind.config.json        setup answers, no secrets
├── agents/
│   ├── <persona-id>/       OpenClaw agent workspace: AGENTS.md, SOUL.md, IDENTITY.md, USER.md, MEMORY.md, memory/
│   ├── <resident-id>/      PERSONA.md and workspace/ of a resident (M3)
│   └── .archive/           residents who moved out, kept whole
├── skills/                 the skill library: <name>/SKILL.md and index.json (M3)
├── tiers.json              which model each tier runs (M4)
├── harness.json            time limit, budget per agent, watcher thresholds (M4)
├── projects/
│   └── <project>/          project.json (the registry entry, M6), policy.json (M5) and worktrees/<job>/<agent>/ (M4)
└── state/                  ledger, lessons, decisions, roster, jobs/<id>/, watcher/ (from M2), approvals/, audit.jsonl (M5), notify/ (M6)
```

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

`install.sh` is deliberately small. It checks for macOS, Node and pnpm, builds the CLI, and hands over to `mind setup`. All logic lives in the CLI, where it is typed and tested.

`mind setup` works in three phases.

1. **Probe.** Read the machine: Node version, whether OpenClaw is installed and at what version, whether Claude Code is logged in, whether a Gateway is running, whether a MIND home already exists.
2. **Ask.** Collect answers: persona name and role, MIND home directory, channel, access profile. A config file can supply the same answers for an unattended run.
3. **Apply.** Turn probe results and answers into an ordered list of steps. Each step has a `check` that reports whether the machine is already in the desired state and an `apply` that gets it there. Setup runs `check` first and skips steps that are already satisfied.

Because every step is check-then-apply, setup can be run again after a failure or an upgrade and converges on the same result. `mind doctor` runs the checks alone and reports. `mind uninstall` removes what MIND added and leaves OpenClaw working.

### Existing OpenClaw installs

Setup never replaces an OpenClaw install it did not create. If OpenClaw is present, setup compares its version with the minimum that MIND supports and stops with an upgrade instruction when it is too old. If the version is acceptable, setup adds the persona as a new OpenClaw agent with its own workspace and channel binding. Existing agents, channels and bindings are left as they are.

## Persona

The persona is an OpenClaw agent whose workspace sits under MIND home. Its behaviour comes from workspace files that setup renders from `templates/workspace/` using the user's answers. The files are plain Markdown and the user owns them after setup. Re-running setup does not overwrite a file the user has edited.

The persona's model runs through the local Claude Code login, not an API key. Setup sets this for the persona agent alone, under `agents.entries.<id>`, so other OpenClaw agents keep their own model and credentials. The default is `anthropic/claude-sonnet-5-5`; the `model` answer changes it. Without a Claude Code login this step is blocked with the login command, and the rest of setup still completes.

## The agent community

MIND treats agents as a standing team, not as processes started and forgotten. Four things happen to an agent, and one resident watches over the rest.

### Moving in

An agent moves in when it is added to the roster. The roster entry names its persona file, skills, preferred model tier and home workspace under `<MIND home>/agents/`. A resident is a real OpenClaw agent, so it keeps its own sessions and memory between jobs. The persona the user talks to is the first resident. Setup can seed more from an OpenClaw team preset (`openclaw agents team create`), and the user can ask the persona to bring in a new one at any time.

Residents are hand-shaped and kept. Temporary hires are generated for one job from a template (follow the lead's assignments, stay inside your skills, escalate design forks) and removed when their scope ends.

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

Messages are append-only records in the job directory, so a job's whole conversation can be read afterwards. There is no bus between jobs. Knowledge crosses jobs only through the ledger, the lessons file and the skill library described below.

### Swapping skills

A skill is a Markdown procedure in a library that every resident can draw from. Each skill is stored as `<MIND home>/skills/<name>/SKILL.md` in the format OpenClaw skills use (YAML frontmatter with `name` and `description`, then Markdown), so skills stay compatible with the wider OpenClaw community. Until the extension exists, the library is a directory MIND maintains itself; wiring it into OpenClaw's skill loading and `openclaw skills library` comes with the extension.

Skills move between agents in one way: through the library, with a review in between.

1. An agent that solved something worth repeating proposes a skill, with the job that produced it as evidence.
2. A reviewer on the high tier checks it. A skill that asks for new tools or wider permissions also needs the user's approval.
3. Once accepted, any resident whose role fits can equip it. The planner sees it when deciding whom to hire.
4. The ledger records every job the skill was used in and how that job ended. A skill that keeps appearing in failed jobs is flagged for removal.

Agents never rewrite each other's persona or skill files directly.

### Getting hired

The planner ends every plan with an `Agents needed` section:

```markdown
## Agents needed
- e2e-scout: skills=playwright,testing tools=browser scope=phase
- docs-scribe: skills=documentation scope=job
```

The harness reads that section and fills each seat. It prefers a resident whose skills match and whose ledger record for those skills is good, and creates a temporary hire only when no resident fits. A job has at most four helpers. `scope=phase` ends with the phase. `scope=job` stays until the job ends and receives a `PhaseChange` message at each transition.

Helpers that produce input for the builder run before the builder starts. Helpers that work alongside it start with it.

### How the community is built

The community lives in `services/agents` (`@openclaw-mind/agents`), which has no OpenClaw dependency. It follows the memory package's pattern: pure functions and schemas in `packages/contracts`, thin file adapters, and the memory package's atomic-write and `O_APPEND` helpers. The `mind` CLI exposes it as `residents`, `move-in`, `move-out`, `skills`, `skill` and `hire`. The OpenClaw extension and the job harness (M4) call the same package.

- **Roster.** `state/roster.json` holds residents. A resident's `skills` are what it can do; `equipped` lists accepted library skills, and a seat is covered by both together. Moving out moves `agents/<id>` to `agents/.archive/` and appends the resident to `state/roster-archive.jsonl`. A persona file is created once and never overwritten. `harness`, `user`, `all` and `hire-*` are not valid resident ids, because ids are bus addresses.
- **Bus.** `state/jobs/<job>/a2a/` holds `team.json`, `discussion.jsonl` and `inbox/<id>.jsonl`. The team manifest lists members with their roles and a lead, which is the builder unless named otherwise. The bus checks direction by message type: only the harness sends `Assign`, `PhaseChange` and `Teardown`; `NeedHuman` goes to `harness`; `HumanAnswer` comes from `harness` or `user`. Sending to or from anyone outside the job's team fails. `read(agent, { since })` takes a message id and returns what follows it.
- **Skills.** Proposals live in `state/skill-proposals.json`. A proposal needs an evidence job. The reviewer must differ from the proposer, a rejection closes it, and `accept` needs an approving review plus the user's approval when `needsNewTools` is not empty. Accepting a name already in the library writes the next version. `equip` takes only a library skill. `flagFailingSkills` reports library skills that `failingSkills` flags, with who has them equipped.
- **Hiring.** `parseAgentsNeeded` reports every problem in the section at once and defaults a seat to `tier=low` and `scope=phase`. `fillSeats` picks, for each seat, the resident whose skills cover it and whose newest ten ledger entries with overlapping skills have the best completed share, ties going to the more recent record. A resident with no record counts as 0.5. A resident who failed 60% or more of at least three recent jobs on those skills is passed over for a hire. A resident fills one seat per job; seats with the fewest candidates choose first. Ledger entries are matched to a resident by `role` equal to the resident's id, so the harness must record a helper under the id of the agent that filled the seat. Hires are named `hire-<seat>`.
- Writes to the roster, the proposals and the library index take a lock directory beside the file, so concurrent `mind` commands do not lose updates.

### The watcher

The watcher is the resident that keeps an eye on work. It has two halves, kept apart on purpose.

The detecting half is a scheduled sweep in the harness. It is code, so it cannot be distracted or talked out of a finding.

| Check | Default | Result |
|---|---|---|
| Phase unchanged | 30 minutes | Warning |
| Phase unchanged | 90 minutes | Escalation to the user |
| Agent process gone | after 2 minutes' grace | Agent marked stopped, alert |
| Free slot and a queued job | every sweep | Oldest queued job for that project starts |
| Role fails more than 60% of its last jobs (minimum 3) | every sweep | Warning |
| Job reached an end state | every sweep | Outcomes written to the ledger |

Each alert fires once per job and kind, and clears when the job ends.

The detecting half lives in `services/harness` as `openWatcher(...).sweep()`, run by `mind watch [--once]`. `detect` is a pure function of what the sweep observed (jobs, whether each running agent's pid answers, the age of its log) and the clock. The adapter around it marks lost agents through the harness, raises alerts, promotes queued jobs and writes `state/watcher/last-report.txt`. Thresholds are in `harness.json` under `watcher`. Differences from the table above:

- A phase stall is measured from entering the phase and only for phases an agent works in. A job parked for the user or waiting in the queue is not stalled. The 90-minute escalation raises its own alert after the 30-minute warning.
- "Agent process gone" needs the pid to be dead and the agent's log to have been quiet for the grace period, so an agent that exited a moment before the harness recorded it is not flagged. The sweep marks it lost and parks the job, because a dead agent would otherwise hold the project's slot.
- Alerts are append-only lines in `state/watcher/alerts.jsonl`, `raised` or `cleared`. One alert is active per job and kind. Stalls and failing roles clear when the condition ends. Everything else clears when the job ends, which the harness also does the moment a job reaches an end state.

The speaking half is, as built, code as well, and the message is the formatter's (see Talking to the user). `mind watch` sweeps and then hands every current event to the dispatcher: jobs parked for the user, jobs that just ended, approvals waiting, the open 90-minute stall escalations and dead-agent alerts. The 30-minute warning and a failing role are not sent. The persona, an agent, answers "what is everyone doing" and routes the user's replies; it cannot change job state itself.

`mind watch --install-service` writes `~/Library/LaunchAgents/ai.mind.watcher.plist`, a user agent that runs `mind watch --home <home>` at login and restarts it. It never loads it. The user does, with `launchctl bootstrap gui/$(id -u) <plist>`, and stops it with `launchctl bootout gui/$(id -u) <plist>`.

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
    PlanReview --> Build: verdict pass
    Build --> Test: job tagged ui, e2e or qa
    Build --> Review
    Test --> Review
    Review --> NeedHuman: delivery needs approval
    Review --> Done
    NeedHuman --> Plan: user gives feedback
    NeedHuman --> Build: user approves plan
    NeedHuman --> Done: user approves delivery
    NeedHuman --> Cancelled: user rejects
    Done --> [*]
    Cancelled --> [*]
```

Any phase can also move to `NeedHuman` when its output is missing, when it exceeds its time limit (90 minutes by default), or when an agent asks.

### What each phase must produce

After an agent exits, the harness checks its deliverable before the job can advance. A missing or empty section parks the job and tells the user exactly what is missing.

| Phase | Role | Tier | Deliverable | Required |
|---|---|---|---|---|
| Plan | planner | high | `plan.md` | Goal, Acceptance, Files likely touched, Test commands, Out of scope, Agents needed |
| Plan review | plan reviewer | high | `plan-review.md` | First line is `verdict: pass`, `fail` or `need-human` |
| Build | builder and helpers | low | A pull request, `helpers/<id>.md` | One non-empty file per helper |
| Test | test author | mid | `qa.md` | Smoke, Regression, Manual, Automation |
| Review | reviewer | high | Review comments | A verdict |
| Execute | executor | high | `result.md` | Summary, Actions |

This check proves shape, not quality. Quality is the job of the plan reviewer and the reviewer, which is why both run on the high tier.

### Plan review

The plan reviewer questions the plan the way an interviewer would. A `fail` verdict returns the plan to the planner with the critique attached. After three failed rounds the job goes to the user. A job marked plan-first also stops after a passing review and waits for the user to approve the plan before any code is written.

### Model tiers

Each role maps to one tier, and the tier decides the model. The mapping is a config file.

| Tier | Used for | Roles |
|---|---|---|
| High | Judgment | planner, plan reviewer, reviewer, executor, watcher |
| Mid | Generation that needs knowledge of the codebase | test author |
| Low | Writing code from a frozen plan | builder, helpers by default |

The reviewer must not run on the same model as the builder. Where a second model provider is configured in OpenClaw, the reviewer uses a different model family. Otherwise it uses a different model from the same family.

### What an agent is started with

The harness assembles each agent's instructions from layers, in this order: role template, persona, job context, earlier helpers' output, team protocol, safety rules, the five newest lessons, prior experience from the ledger, and for the planner the record of past hires. The assembled text is saved in the job directory, so what any agent was told can be read later.

Each agent sees only the tools its job needs. A base set is always loaded. Others are added by job tag (browser automation for `ui` and `e2e`, code search, observability). Tool descriptions are most of an agent's input, so this is also the main cost control.

### Queueing

Each project runs one job at a time by default. Further jobs wait in a queue. The next one starts when the running job ends or parks for the user.

### Job files

A job is a directory of plain files under `<MIND home>/state/jobs/<id>/`. `ls` and `cat` are enough to see what happened.

```text
job.json                  state, written only by the harness
notes.md                  timeline: every transition and notable event
plan.md, plan-review.md   deliverables; earlier rounds are kept as plan.round<N>.md and plan-review.round<N>.md
qa.md, review.md          deliverables of the test and review phases
result.md                 deliverable of review and cleanup jobs
helpers/<id>.md           what each hired helper left for the builder
agents/<id>.prompt.md     the assembled instructions each agent got (earlier attempts: .prompt.<n>.md)
logs/<id>.log, <id>.pid   the agent's output and process id
a2a/                      the message bus
stub.json                 optional script for the stub runner
```

### How the harness is built

The harness lives in `services/harness` (`@openclaw-mind/harness`) and depends on the memory and agents services. Its data shapes are in `packages/contracts/src/jobs.ts`.

- **State machine.** `next(job, event)` in `machine.ts` is the only code that reacts to events, as a table of handlers keyed by event: `slot`, `agent_started`, `agent_exited`, `agent_lost`, `outputs_ok`, `outputs_missing`, `verdict`, `question`, `timeout`, `human_answer`, `cancel`. It returns the new job or an error naming why the event does not fit, and never touches a file or a clock. `store.ts` applies one event under a per-job lock, writes `job.json` atomically and appends the timeline. Job types, the phase table and the reasons a job parks (`PARK_KINDS`) are data in contracts.
- **Parking.** A job in `need_human` records why: `missing_outputs`, `no_verdict`, `agent_failed`, `timeout`, `agent_question`, `plan_hold`, `rounds_exhausted`, `verdict_need_human`, `review_question` or `review_blocked`. Retry kinds re-run the phase when the user answers, with the answer as feedback. Approval kinds read the answer: `approve`, `yes`, `go`, `lgtm`, `ok` or `build`, and nothing else, approves; anything else is feedback for the earlier phase. A plan that ran out of rounds gets a fresh budget when the user answers. A review that failed (`review_blocked`) and is approved ends the job; otherwise it goes back to build with the answer. A reviewer that asks a question with `need-human` is re-run with the answer.
- **Deliverable checks.** `check(jobDir, phase)` verifies that required sections exist and have text, that the first line of a review is `verdict: pass|fail|need-human`, that a plan's `Agents needed` parses, that every hired helper left a non-empty `helpers/<id>.md`, and that the builder's branch has a commit beyond the base. The harness commits whatever a builder, test author, executor or helper leaves uncommitted, so work is never lost on an unnamed branch. The review phase's deliverable is `review.md`; a verdict is what the table's "review comments" amounts to while no pull request exists to comment on.
- **Worktrees.** Every agent gets `git worktree add` from the job's repository on branch `mind/<job>/<agent id>`, under `<MIND home>/projects/<project>/worktrees/<job>/<agent id>`. Planner, plan reviewer, builder, helpers and executor start at the job's base commit. The test author and reviewer start at the builder's branch, so they can run the code they judge.
- **Hiring.** At build the harness reads `Agents needed`, fills seats from the roster and the ledger, and writes the team manifest once: the builder (lead), the helpers, and the later test author and reviewer. A helper with `feeds=builder` runs to the end first. If it leaves no notes the builder never starts. The others run alongside the builder. Runs are one-shot processes, so a `scope=job` helper does not keep running: it stays on the team as `standing`, receives `PhaseChange` at each transition and `Teardown` when the job ends. Helpers are filed in the ledger under the id of the agent that filled the seat.
- **Model tiers.** `tiers.json` maps high, mid and low to model ids passed to `claude --model`. Defaults are `claude-opus-5-5` for high and `claude-sonnet-5-5` for mid and low. The reviewer never runs on the builder's model: when the tier would give it the same one, it takes another configured model (then MIND's defaults) and the choice and reason go in `notes.md` and the agent record.
- **Project registry (M6).** `projects/<project>/project.json` is `{ name, repos: [path], maxActiveJobs, policy }`, every key optional so an old file that only sets `maxActiveJobs` still reads. `mind project add <name> --repo <path> [--max-active n] [--policy file]` registers a repository (idempotent; a repository belongs to one project) and `mind projects` lists them with how busy each is. A job started in a registered repository, or a folder inside it, takes that project without `--project`; an unregistered repository falls back to its folder name. `policy` is where the project's overrides are, `policy.json` beside the file when unset.
- **Queueing.** `maxActiveJobs` in `projects/<project>/project.json` defaults to 1. A job holds a slot only while an agent works in it. It releases the slot when it parks, ends, or is cancelled, and the oldest queued job starts. A parked job that the user answers goes back to the queue with its place remembered, and resumes when a slot is free.
- **Ledger.** At the end of a job, one entry per agent: `failed` when its process failed, vanished or never produced a deliverable that passed, `plan_rejected` for a planner whose plan was failed at least once, `escalated` when the user was asked in the agent's phase or stopped the job while it ran, `completed` otherwise. Writing is idempotent.
- **Cost (M6).** The claude runner reads the `result` line Claude Code ends its stream with: `total_cost_usd`, the token usage (fresh input, cache writes and cache reads added into one input count, and output) and the tool calls it refused. They go on the agent's record and add up over attempts and agents (`jobCost`). `mind job status` shows them per agent and as a total, the done message carries the cost, and the office's whiteboard shows the total spent and each job's cost in an agent's detail.
- **Telling the user.** `openHarness({ onEvent })` is told when a job parks for the user or ends, from `commit`, `answer` and `cancel`, so whichever process moves the job speaks at once. `transitionEvents` is the pure part: a job entering `need_human` is a question (`agent_question`), a plan hold (`plan_hold`) or a park (everything else); entering `done` or `cancelled` is the end. Phase changes are not events. A job parked because the watcher found its agent dead (`park.lost`) is left to the watcher's own event. A sink that throws never breaks the job: the failure goes in `notes.md`.
- **Retention.** Worktrees, branches and job directories are kept after a job ends. `mind job prune --older-than <days>` lists, and with `--apply` removes, the worktrees of jobs that ended more than that many days ago. It never touches a job that is still running or parked, and it keeps branches and job directories, so everything can be read afterwards and a branch can still be pushed by the user.
- **Exit codes** of `mind job advance` and `run`: 0 ended or queued, 2 a reviewer gave no verdict, 3 needs the user, 4 timed out.

### Running agents

Agents run through an `AgentRunner` with two implementations, chosen per job (`--runner`). `stub` writes canned deliverables, can be told through `stub.json` to fail, stall, omit a section, vary verdicts or take time, and is what the tests and `scripts/dry-run.sh` use. `claude` starts the Claude Code CLI in the agent's worktree:

```text
claude -p --output-format stream-json --verbose --safe-mode --no-session-persistence
       --model <tier model> --max-budget-usd <limit> --permission-mode dontAsk --permission-prompts none
       --add-dir <job dir> --tools <set> --allowedTools <rules> --disallowedTools <rules>      (prompt on stdin)
```

- `dontAsk` with `--permission-prompts none` denies anything not allowed at once, so an unattended agent never waits for a click. `--safe-mode` keeps the user's own CLAUDE.md, hooks, skills and plugins out of the agent's context. `--max-budget-usd` caps each run's spend; the cost it reports is recorded on the agent.
- The tool rules are the policy service's, not a table of the harness's own: `claudeToolRules(policy, role, worktree)` with the project's `policy.json` merged in (see The policy service). File edits are limited by path with `Edit(//absolute/path)` rules, which also cover `Write`: the agent's own deliverable, its worktree when its job is to change code (not for planner, plan reviewer and reviewer), and `a2a/` for team members. `job.json`, `notes.md`, `agents/` and `logs/` are denied. Rules compare real paths, so the runner resolves symlinks first (on macOS `/tmp` is `/private/tmp`).
- Shell commands are an allowlist the policy generates: read-only git everywhere; `git add|commit|rm|mv|restore`, the project's own scripts and test runners for roles that change code, and the same scripts for the reviewer. `git push|merge|rebase|reset|checkout|switch|fetch|worktree|remote|config`, `gh`, `curl`, `rm`, `sudo` and the like are denied by name as well. Installing what the lockfile pins (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile|--immutable`) is level 1, so a builder can set up a fresh worktree and a reviewer can run the builder's tests. Every other install stays level 2, which a job agent cannot ask for, so it is denied until a project's `policy.json` allows it.
- Tool calls the runner refused (the `permission_denials` on the result line) are appended to `state/audit.jsonl` as `deny` records with the rule `runner:denied`. What the runner allowed was decided up front from the policy and is not an audit event.
- The shell is not confined by those rules. A test command can write anywhere the user can. So pushing is also blocked in the environment: every push URL is rewritten to a protocol that does not exist (`url.mind-push-blocked://.pushInsteadOf` through `GIT_CONFIG_*`), forge tokens are withheld, and commits carry the agent's name. Containers (ADR-0006) are what will confine the shell.

ADR-0006 prefers OpenClaw's ACP bridge for coding sessions. M4 does not use it: see the ADR's consequences. The `AgentRunner` interface is where an ACP runner goes.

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

M0 implements this with OpenClaw's own exec approvals, set for the persona agent only. Setup installs the allowlist the policy service generates (`openclawAllowlist`: the programs policy allows the persona, as the paths OpenClaw matches), sets the agent to ask on anything else, and relies on OpenClaw's default of denying when nobody answers. Policy is the one source: there is no separate list to keep in step, and the step is still check-then-apply.

OpenClaw matches the program's path, not its arguments. Allowing `git` therefore allows every `git` subcommand, including a force-push. The rules under which job agents work forbid that. From M4 the `claude` runner enforces the most important of them for job agents (no push, no merge, edits confined by path, no forge credentials), described under Running agents. The policy service (below) applies rules at the level of the full command and records every decision. Job agents get their Claude Code rules from it. The persona's shell still runs under OpenClaw's program-level allowlist (generated from policy) and the rules in its `AGENTS.md`, because OpenClaw gives a plugin no place to put a command-level check in front of the shell.

Approval of a command is not a sandbox. An approved command can touch any file the Gateway process can reach. Worktrees, added in M4, keep tasks from overwriting each other and confine file edits. Containers are what will confine a task's shell.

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
- **Defaults.** Reading and `git status|diff|log|show` are level 0. `git add|commit` inside the worktree, the project's test, build, lint and typecheck scripts, and `node`, `python` and test runners are level 1. Every other install is level 2 and asks, so a builder is denied it until a project allows it in its `policy.json`. `git push`, `gh`, `ssh`, publishing and anything that looks like a deploy (`kubectl apply`, `terraform apply`, `helm upgrade`, `az ... create|delete`) are level 3 and ask. Installs that only restore the lockfile are level 1. A forced or deleting push, `git reset --hard` on a shared branch, `rm`, `mv` or `cp` outside the worktree, and `sudo` are denied for everyone. Creating a branch with `git checkout -b` is the persona's: a job agent's branch comes from the harness.
- **Projects.** `<MIND home>/projects/<project>/policy.json` adds rules and actions, changes a role's ceiling field by field, adds shared branches and sets how long an approval waits. A planner, plan reviewer, watcher or reviewer stays read-only whatever it says. A file that does not parse is an error, not a fallback to the defaults.
- **For Claude Code.** `claudeToolRules(policy, role, worktree, extras)` returns the `--tools`, `--allowedTools` and `--disallowedTools` values for a role: `Bash(<command> *)` for each allow it can state exactly, `Edit(//absolute/path)` for the agent's deliverables, its worktree when the role writes and the bus, and a `Bash` deny for everything the role may not do. The harness uses it for every agent it starts. A deny written for a rule that a longer allow extends (`pnpm install` asks, `pnpm install --frozen-lockfile` allows) is left out, because Claude Code lets a deny beat an allow while policy lets the more specific rule win; `dontAsk` mode still refuses whatever the allow list does not name.
- **For OpenClaw.** `openclawAllowlist(policy)` returns the program paths for the persona's exec allowlist, which the `exec-allowlist` setup step installs, and lists the programs for which a program-level pattern allows more than policy does. `git` is the main one: the pattern allows `push`, `merge` and `reset --hard`, so the persona's `AGENTS.md` rule still has to cover them.
- **Approvals.** An `ask` becomes a file in `state/approvals/` with an id derived from who asked for what, one sentence of context and one question, for the chat formatter. `approve`, `yes` and `ok` allow, anything else denies, and a request nobody answers within the project's time (an hour by default) expires to a deny. Asking again while one is waiting returns the same request.
- **Audit.** `state/audit.jsonl` holds one line per decision: time, actor, role, job, project, the command or action, level, effect, rule and reason. `authorize` writes it, and so does every answer and every expiry. `mind policy check` is a dry run and writes nothing.
- **CLI.** `mind policy check "<command>" [--role r] [--project p] [--cwd dir] [--worktree dir] [--branch b]` exits 0 for allow, 3 for ask and 1 for deny. `mind policy authorize` takes the same arguments plus `--job` and is the enforcement point's entry: it records the decision, files the approval for an ask, and tells the user. `mind policy show`, `mind approvals`, `mind approve <id>`, `mind deny <id>` and `mind audit [--job id] [--since 1d]` read and answer the rest.

The persona answers a request with `mind_approval_answer(id, answer)`: it accepts only `approve` or `deny`, only for a request that exists and is still waiting, and the audit trail records the answer as the user's, relayed by the persona. No enforcement point waits on an approval yet: a job agent that asks is denied, and the request is the user's record of what was wanted. Command approval is still not a sandbox. A command the policy allows can reach anything the user can; containers (ADR-0006) confine it. Budgets are not part of this service yet.

## Talking to the user

Messages to the user follow one contract, applied by a formatter and not left to each agent.

- Two to six short sentences. What happened comes first.
- A list only for list-shaped data, at most five items.
- When a decision is needed, the last line is one concrete question, with the options and how to reply.
- Each job has its own thread in the chat channel. Status, help and board answers are not threaded.

A request for a decision names the job, gives the context, then asks. The user's reply is routed back to the waiting agent as a `HumanAnswer`.

### How it is built (M6)

`services/notify` (`@openclaw-mind/notify`) is the voice. `formatForUser(event)` is the only function that writes a message to the user: a pure function of a `UserEvent` (`packages/contracts/src/notify.ts`). A message is two to six short sentences and what happened comes first. A list appears only for list-shaped data (what a phase left out), at most five and then "and N more". When the user must decide, the last line is one concrete question with the options and how to reply: `approve <job-id>`, `answer <job-id> <text>`, `cancel <job-id>`, `approve <approval-id>` or `deny <approval-id>`. Text an agent wrote is flattened to one line and cut at 300 characters, so it cannot fake a reply line.

| Event | When | Decision? |
|---|---|---|
| `question` | An agent asked something only the user can answer | yes |
| `plan_hold` | A plan-first job passed plan review | yes |
| `parked` | Any other reason a job parks: missing outputs, a failed agent, a timeout, rounds exhausted, a failed review | yes |
| `approval` | Policy filed a request for the user | yes |
| `stalled` | A phase has run 90 minutes | yes |
| `dead_agent` | The sweep found an agent's process gone | yes |
| `done` | A job ended well: one line with the outcome, the branch (not pushed) and the cost | no |
| `cancelled` | A job was cancelled | no |

Phase changes, the 30-minute stall warning and a failing role are not events. `Notifier` is an interface (`send(text)`) with a fake (records, and can append to a file) and the `openclaw` implementation in the CLI, which runs `openclaw message send --channel <channel> --account <account> --target <owner> --message <text> --json`. The target is the first address in the channel's allowlist in OpenClaw's config (`channels.<channel>.accounts.<account>.allowFrom`, then `channels.<channel>.allowFrom`), never written into MIND: for WhatsApp the linked number in E.164, which is also the self-chat address, and for Telegram the user's id. The account is `default` for WhatsApp and the persona's account for Telegram. Setup asks whether to message in chat (`notify: chat | none` in `mind.config.json`, chat by default on WhatsApp and Telegram), and `mind notify test [--dry-run]` sends one test message and prints what OpenClaw would send.

The dispatcher sends an event once. `state/notify/sent.jsonl` keeps the key of every message sent (the same occurrence always has the same key, whichever process saw it) and the time, under one lock, so the job runner, the watcher and a restart agree. A second message of the same kind about the same job inside ten minutes is held back, not recorded, and a failed send leaves no record, so the next sweep sends both. That makes the sweep the backstop for the harness's immediate announcements: both go through the same dispatcher.

The user's reply goes to the persona, which is an agent in the same chat. `AGENTS.md` tells it that MIND's messages are notices and not requests, and how to turn each reply into a call: `mind_job_answer`, `mind_job_cancel` or `mind_approval_answer`. A test keeps every reply form the formatter can produce covered by that file. Each job does not get its own thread: neither WhatsApp nor OpenClaw's send command offers one, so every message names its job.

## Memory and learning

| Kind | Example | Store | Read by |
|---|---|---|---|
| Personal | Communication preferences | Markdown in the persona workspace | The persona |
| Project | Architecture of a registered project | Markdown under version control | Agents on that project |
| Decisions | What was decided and why | Append-only JSONL (`state/decisions.jsonl`) | The persona, planners |
| Job timeline | Every event in one job | `notes.md` in the job directory | The user, the watcher |
| Ledger | How each agent and skill did on each job | Append-only JSONL (`state/ledger.jsonl`) | Every agent at start, the planner when hiring, the watcher |
| Lessons | Corrections the user gave | JSON array, newest first, capped at 50 (`state/lessons.json`) | Every agent (the five newest) |

Knowledge travels at three speeds. Inside a job, helper output and messages reach teammates at once. Across jobs, the ledger gives each new agent the last five relevant outcomes for its role and skills, and gives the planner the record of past hires. Permanently, a correction from the user becomes a lesson that every later agent receives.

State is plain files and append-only logs until a query needs more. A database is added when one does.

M0 uses OpenClaw's built-in workspace memory. M2 adds the decision log, the ledger and the lessons file.

The stores live in `services/memory` (`@openclaw-mind/memory`), which has no OpenClaw dependency: pure query and render functions plus thin file adapters, and every file is parsed against a schema in `packages/contracts` on read and write. The `mind` CLI exposes them as `learn`, `lessons`, `decide`, `decisions` and `ledger`. The OpenClaw extension that calls the same package follows M1's plugin framework.

- The ledger and decision log are appended with one `O_APPEND` write per line, safe for concurrent writers. A line that fails its schema is skipped and reported, never fatal.
- `lessons.json` is replaced atomically (temp file and rename). It has a single writer for now, so two simultaneous `learn` calls can lose one lesson. A repeated lesson, compared ignoring case and whitespace, moves to the front instead of duplicating.
- A failure is any outcome other than `completed`. The watcher's `failingRoles` and `failingSkills` look at each role's or skill's newest 20 entries and flag a failure rate of 60% or more once there are at least three entries. Skills are judged over `skillsUsed`.
- A decision is never edited. Superseding one appends a replacement that names it, and `list` shows only decisions nothing supersedes. Semantic search is added only when exact and full-text lookup stop being enough.

## Cloud portability

The persona's identity is separate from the machine it runs on. Three rules keep the later move to a server cheap.

1. Setup can run unattended from a config file, so a server install uses the same code path as a laptop install.
2. Services talk through contracts, so the execution service can move to another host without the orchestration service knowing.
3. A cloud-hosted Gateway reaches a local machine only through an outbound connection opened by a worker on that machine. The machine never exposes a shell to the internet.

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
| M2 | `mind-memory`: decision log, ledger, lessons | In progress: store and CLI done, extension pending |
| M3 | `mind-agents`: roster, moving in, message bus, skill exchange, hiring | In progress: core done, extension pending |
| M4 | `mind-execution`: harness, job phases, output checks, model tiers, queueing, the watcher's sweep | In progress: service, CLI and office source done, extension pending |
| M5 | `mind-policy`: policy service, approvals, budgets, audit | In progress: service, CLI, harness rules, the persona's allowlist and approval answers done. Budgets and an enforcement point that waits on an approval are not |
| M6 | `mind-projects` and `mind-observability`: project registry, the watcher's voice, cost, an office view of who is working | In progress: registry, voice, cost and the office view done. The `mind-projects` and `mind-observability` extensions are not |
| M7 | Remote workers and community release | Planned |

v1 is a personal tool for one user on macOS. Linux, multi-user support and publication to the OpenClaw community come with M7.

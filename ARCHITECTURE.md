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
├── services/               orchestration, policy, memory, execution (from M2)
├── skills/                 specialist role definitions (from M3)
├── templates/
│   └── workspace/          persona workspace files rendered by setup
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
├── projects/               registered projects and task worktrees (from M3)
└── state/                  task database, logs, artifacts (from M2)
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

The speaking half is an agent. It turns findings into a short message for the user, answers "what is everyone doing", and suggests what to do about a stuck job. It can ask the harness to pause or cancel. It cannot change job state itself.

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

A job is a directory of plain files under `<MIND home>/state/jobs/<id>/`: `job.json` for state, the deliverables, `notes.md` as a timeline, each agent's assembled instructions and log, helper output, and the message bus. `ls` and `cat` are enough to see what happened.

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

M0 implements this with OpenClaw's own exec approvals, set for the persona agent only. Setup installs a starter allowlist of programs (file inspection, `git`, `rg`, `node`, `npm`, `pnpm`), sets the agent to ask on anything else, and relies on OpenClaw's default of denying when nobody answers.

OpenClaw matches the program's path, not its arguments. Allowing `git` therefore allows every `git` subcommand, including a force-push. The rules under which job agents work forbid that, and until M5 nothing but those instructions enforces it. From M5 the policy service applies rules at the level of the full command and records every decision.

Approval of a command is not a sandbox. An approved command can touch any file the Gateway process can reach. Worktrees and containers, added in M4, are what confine a task.

### Rules every job agent works under

These are written into every agent's instructions and enforced by the harness and policy, not left to the agent's goodwill.

- May comment on issues and pull requests, open pull requests, push branches, and message teammates.
- Never merges or closes a pull request. Never force-pushes. Never deploys. Never changes production data.
- Never deletes files outside its worktree, branches, worktrees, or another agent's output.
- Never widens its own assignment.

Reversible work proceeds without asking. Anything irreversible goes to the user.

## Talking to the user

Messages to the user follow one contract, applied by a formatter and not left to each agent.

- Two to six short sentences. What happened comes first.
- A list only for list-shaped data, at most five items.
- When a decision is needed, the last line is one concrete question, with the options and how to reply.
- Each job has its own thread in the chat channel. Status, help and board answers are not threaded.

A request for a decision names the job, gives the context, then asks. The user's reply is routed back to the waiting agent as a `HumanAnswer`.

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
| M0 | Local install, first persona, Telegram, `mind setup` | In progress |
| M1 | Extension framework and `mind-core`: template, `mind-extensions` setup step, plugin health in doctor, compatibility run | Done |
| M2 | `mind-memory`: decision log, ledger, lessons | In progress: store and CLI done, extension pending |
| M3 | `mind-agents`: roster, moving in, message bus, skill exchange, hiring | In progress: core done, extension pending |
| M4 | `mind-execution`: harness, job phases, output checks, model tiers, queueing, the watcher's sweep | Planned |
| M5 | `mind-policy`: policy service, approvals, budgets, audit | Planned |
| M6 | `mind-projects` and `mind-observability`: project registry, the watcher's voice, cost, an office view of who is working | Planned |
| M7 | Remote workers and community release | Planned |

v1 is a personal tool for one user on macOS. Linux, multi-user support and publication to the OpenClaw community come with M7.

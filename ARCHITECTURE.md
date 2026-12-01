# MIND architecture

MIND (Multi-agent Intelligence & Networked Delegation) is an agentic operating system built on an unmodified [OpenClaw](https://docs.openclaw.ai). A user talks to one persistent agent over a chat channel. That agent plans work, assembles a team of specialist agents per project, runs the work through a verification loop, and asks the user before anything consequential.

This document describes the target design and marks what exists today. Decisions with lasting consequences are recorded in [docs/adr](docs/adr). Work is tracked as GitHub milestones M0 to M7 and their issues.

## Terms

| Term | Meaning |
|---|---|
| MIND | The platform in this repository. |
| Persona | The agent a user talks to. Each user names their own (Banner, Jarvis, Vision). MIND never hardcodes a persona name. |
| Specialist | A reusable role (architect, backend developer, security reviewer) defined by a skill and a permission set. |
| Worker | A short-lived agent session that executes one task in one worktree. |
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
├── extensions/             OpenClaw plugins (from M1)
├── services/               orchestration, policy, memory, execution (from M2)
├── skills/                 specialist role definitions (from M3)
├── templates/
│   └── workspace/          persona workspace files rendered by setup
└── docs/
    └── adr/
```

Directories appear when the milestone that needs them starts. The tree above marks which milestone that is.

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
│   └── <persona-id>/       OpenClaw agent workspace: AGENTS.md, SOUL.md, IDENTITY.md, USER.md, MEMORY.md, memory/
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

## Execution loop

From M4, every task moves through one state machine owned by the orchestration service.

```mermaid
stateDiagram-v2
    [*] --> Received
    Received --> Planning
    Planning --> WaitingApproval: plan needs approval
    Planning --> Assigned: auto-approved
    WaitingApproval --> Assigned: approved
    WaitingApproval --> Cancelled: rejected
    Assigned --> Executing
    Executing --> Verifying
    Verifying --> Repair: checks failed
    Repair --> Executing
    Verifying --> Reviewing: checks passed
    Reviewing --> Repair: review failed
    Reviewing --> WaitingApproval: merge or release needs approval
    Reviewing --> Completed
    Completed --> [*]
    Cancelled --> [*]
```

Each task carries a retry budget, a time limit and a token budget. Exhausting any of them ends the task with a report. A worker never marks its own task verified. The execution service runs the checks and records the evidence.

Agents exchange structured task contracts, not free conversation. The contract names the objective, acceptance criteria, workspace, permissions and whether human approval is required. Its schema lives in `packages/contracts`.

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

M0 implements this with OpenClaw's own exec approvals. Setup installs a starter allowlist (read-only inspection, Git read operations, package-manager test and build commands) and sets the fallback to deny. From M5 the policy service generates the allowlist from per-project rules and records every decision.

Approval of a command is not a sandbox. An approved command can touch any file the Gateway process can reach. Worktrees and containers, added in M4, are what confine a task.

## Memory

| Kind | Example | Store |
|---|---|---|
| Personal | Communication preferences | Markdown in the persona workspace |
| Project | Architecture of a registered project | Markdown under version control |
| Execution | Outcome of past tasks | SQLite under `state/` |
| Decisions | What was decided and why | Append-only decision log |

M0 uses OpenClaw's built-in workspace memory. `mind-memory` (M2) adds structured records and retrieval. Semantic search is added only when exact and full-text lookup stop being enough.

## Cloud portability

The persona's identity is separate from the machine it runs on. Three rules keep the later move to a server cheap.

1. Setup can run unattended from a config file, so a server install uses the same code path as a laptop install.
2. Services talk through contracts, so the execution service can move to another host without the orchestration service knowing.
3. A cloud-hosted Gateway reaches a local machine only through an outbound connection opened by a worker on that machine. The machine never exposes a shell to the internet.

## Compatibility with OpenClaw

OpenClaw's plugin SDK changes between releases. MIND therefore:

- declares one minimum supported OpenClaw version in `packages/contracts`, read by setup, doctor and every extension;
- pins the version it is tested against;
- runs its install test against a clean OpenClaw profile on each change, and against the next OpenClaw release before raising the pin.

## Roadmap

| Milestone | Deliverable | State |
|---|---|---|
| M0 | Local install, first persona, Telegram, `mind setup` | In progress |
| M1 | Extension framework and `mind-core` | Planned |
| M2 | `mind-memory` | Planned |
| M3 | `mind-agents`: registry, roles, team assembly | Planned |
| M4 | `mind-execution`: harness, worktrees, ACP coding sessions | Planned |
| M5 | `mind-policy`: policy service, approvals, budgets, audit | Planned |
| M6 | `mind-projects` and `mind-observability` | Planned |
| M7 | Remote workers and community release | Planned |

v1 is a personal tool for one user on macOS. Linux, multi-user support and publication to the OpenClaw community come with M7.

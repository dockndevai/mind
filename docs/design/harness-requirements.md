# MIND harness requirements

The model supplies the intelligence. The harness turns it into work that is done, checked and safe. This document lists what MIND's harness must do, grouped by the eight components of an agent harness. It says what MIND has today and what is still missing.

Source: the eight-component model of harness engineering (Krish Naik, "Harness Engineering", https://youtu.be/rAKtSB3c1AQ), as summarised by the user. The video itself was not watched for this document. Each requirement is checked against this repository as of 2026-12-05.

## How to read it

- **ID** is `H<component>.<n>`. Tests, issues and commits can cite it.
- **Priority:**
  - **Must:** MIND is not production-ready without it.
  - **Should:** wanted soon.
  - **Could:** later.
- **Status:**
  - **Done:** built and tested.
  - **Partial:** some of it exists. The note says what is missing.
  - **Building:** on a branch now.
  - **Gap:** not started.
- **Check** is how to prove the requirement holds. A requirement without a check is not done.

## Summary

| # | Component | Status | Biggest gap |
|---|---|---|---|
| 1 | Agent execution loop | Mostly done | No collected screenshots of a running app as evidence |
| 2 | Context management | Partial | Banner's own session rots within a day; there is no size-based rotation |
| 3 | Tools and skills | Mostly done | Library skills are not loaded into OpenClaw's skill system |
| 4 | Execution environment and sandboxing | Partial | No container or VM runner; direct mode works in the real checkout |
| 5 | Memory, state and checkpointing | Mostly done | No backup of MIND home; recovery not tested on a real reboot |
| 6 | Evaluation and feedback loops | Partial | No evaluation set for Banner's decisions; no job success metrics |
| 7 | Safety and security | Mostly done | No kill switch |
| 8 | Observability and cost | Partial | Cost is covered; there are no traces, error rates or dashboard |

## 1. Agent execution loop

The loop plans, acts, observes and retries until the task is done or a person must decide. MIND has two loops:

- **Banner's lane choice:** do it now, delegate to a helper, ask the advisor, or start a job.
- **The job phase machine:** plan → plan review → build → test → review → done.

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H1.1 | Every job runs as a typed phase machine with a required output per phase. A missing output parks the job and names what is missing. | Must | Done | `services/harness/src/checks.ts` and its tests |
| H1.2 | Every retry is bounded: plan-review rounds, phase timeout (90 min), auto-resume after a crash (2 per job), budgets. A job never loops without limit. | Must | Done | Harness, recovery and budget tests |
| H1.3 | A job reaches Done only on objective evidence. The harness itself runs the plan's test commands in the job's checkout and records the exit codes and output in the job directory, instead of trusting the agent's report. | Must | Done | The harness runs the plan's test commands before review (`verify.ts`, `gates.ts`); a failing command sends the builder back, then parks `verification_failed`. Tests in `gates.test.ts` |
| H1.4 | No-progress detection: two attempts that fail the same way, or a phase that changes no files, parks the job instead of retrying. | Should | Gap | Test with a stub runner that fails the same way twice |
| H1.5 | Job types match the work: `bugfix` (from triage: reproduce → fix → test → review) and `automation` (scheduled: execute → verify), next to `feature`, `review` and `cleanup`. | Should | Gap | Job type table and phase tests |
| H1.6 | Banner records every lane choice and its outcome, and checks past outcomes before choosing. | Must | Done | `mind_route_record`, `mind_route_advice`, `state/routing.jsonl` |
| H1.7 | Recurring work runs on a schedule, through the same job path, so it gets estimates, budgets and approvals. | Must | Building (`mind-schedules`) | Schedule tests: a due slot fires once; missed slots fire only the latest |

## 2. Context management

Each agent should see what it needs and nothing stale. That prevents context rot.

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H2.1 | Every job agent starts from a written brief and the job's files, not from a chat history. | Must | Done | `brief.md`, `mind_job_brief`, the instructions builder |
| H2.2 | Phases hand off through files (`plan.md`, `plan-review.md`, `qa.md`, `result.md`) and bus messages, so each phase starts clean. | Must | Done | ADR-0016; bus tests |
| H2.3 | Helpers get a fresh context (`context: isolated`) unless the task needs the conversation, and then they get a fork. | Must | Done | AGENTS.md lanes; `sessions_spawn` |
| H2.4 | Banner's own session is rotated when it grows past a size limit, not only at the 4am daily reset. Before rotation, open threads and decisions are written to memory, so nothing is lost. | Must | Gap | Session size is checked each sweep; a test rotation leaves a summary in memory |
| H2.5 | Content from outside (web pages, issues, emails, files from others) reaches a model only fenced as data and scrubbed of secrets. | Must | Partial | Done for reflection and triage. Required for every path that puts outside text into a prompt |
| H2.6 | The context each agent starts with is measured (tokens in the brief and instructions) and logged, so growth is visible. | Should | Gap | Per-run start-token count in the job directory |
| H2.7 | Past Claude Code sessions are searchable as short summaries, not raw transcripts. | Could | Gap | `memory_search` finds a decision from a past session |
| H2.8 | Memory stays relevant: active memory recalls on demand; the memory wiki and daily notes are indexed; lessons are bounded (≤ 60) and retired when wrong. | Must | Done | Active memory and wiki config; lessons merge tests |

## 3. Tools and skills

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H3.1 | Every tool has one owner, typed input and a declared contract. A tool name never appears in two plugins. | Must | Done | `extensions.test.ts` ("exactly one owner"); `plugin:validate` |
| H3.2 | Each role gets only the tools its job needs (`claudeToolRules`). Planners and reviewers cannot write. | Must | Done | Policy role ceilings and their tests |
| H3.3 | MCP servers imported from Claude Code pass a safety policy: dangerous tools are excluded, servers that act as the user are skipped, other agents cannot see them. | Must | Done | `data/mcp-policy.json`; MCP tests |
| H3.4 | Reusable procedures live in a reviewed skill library. A skill is accepted only after an independent high-tier review. | Must | Done | `skill-review.ts`; ADR-0013 |
| H3.7 | An agent is hired with the skills its work needs: its role's defaults, what it has equipped, and what the plan asks for, added from the public directory after the same review. | Should | Done | `job-skills.ts`, `skill-import.ts`; ADR-0023 |
| H3.5 | Accepted library skills are loaded into OpenClaw's own skill system, so residents use them without extra steps. | Should | Gap | ARCHITECTURE "Swapping skills" says this wiring is still to come |
| H3.6 | A skill that keeps appearing in failed jobs is flagged and, after the user agrees, retired. | Should | Partial | Flagging exists; the user retires one with `mind skill remove` |

## 4. Execution environment and sandboxing

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H4.1 | Job agents run inside Claude Code's sandbox: writes only to the job's checkout, the job directory and temp; network only to allowed domains. | Must | Done | `sandboxConfigSchema`; Running agents section |
| H4.2 | Jobs cannot overwrite each other: one job per checkout in direct mode, or a worktree each. | Must | Done | Direct-mode and parallel tests |
| H4.3 | Direct mode never starts on a checkout with uncommitted changes, and pulls fast-forward only. | Must | Done | `checkout.ts` tests (`dirty_checkout` park) |
| H4.4 | A container or micro-VM runner is available for untrusted repos, dependency installs and code from issues. It is chosen per project. | Should | Gap | ADR-0006 says containers are not built |
| H4.5 | Banner's own shell is an allowlist. Commands outside it ask the user, and the user's machine settings are never changed. | Must | Done | `exec-allowlist` setup step |
| H4.6 | In the user's real Chrome, Banner reads freely but never submits, posts, buys or sends without the user's yes. This is enforced in code, not only stated in instructions. | Should | Partial | Today it is a rule in AGENTS.md only |

## 5. Memory, state and checkpointing

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H5.1 | All job state lives in files under MIND home, written atomically, and readable after the fact. | Must | Done | ADR-0016; store tests |
| H5.2 | Every phase change is a checkpoint. A job whose agent died resumes from its checkpoint in the same Claude session, at most twice, then asks the user. | Must | Done | `recovery.test.ts`. A real sleep or reboot has not been tested yet |
| H5.3 | The Mac stays awake while jobs run. Closing the lid still sleeps it, and the docs say so. | Should | Done | `awake.ts` tests |
| H5.4 | MIND home is backed up daily: state, memory, config. A restore is tested. | Must | Gap | Backup job plus a restore test into a temporary home |
| H5.5 | Logs and state files are rotated, and old worktrees pruned, so the disk never fills from MIND. | Must | Building (`mind-ops`) | Ops checks and safe fixes |
| H5.6 | Long-term memory has four separate records with clear owners: lessons (user-taught and reflected), decisions, routing, and the ledger of who did what. | Must | Done | `services/memory`; `reflect.ts` |
| H5.8 | One typed vocabulary links what MIND knows (jobs, repositories, projects, agents, skills, issues, schedules, lessons, decisions, routing records, approvals, machines), derived from existing state with nothing recorded by hand. Banner can ask cross-cutting questions of it, estimates and lessons use it, and the memory wiki shows it. | Should | Done | `services/graph`, `packages/contracts/src/ontology.ts`; `mind_graph_find`, `mind_graph_neighbors`, `mind_graph_similar_jobs`; `mind graph`; ARCHITECTURE.md, Ontology and graph |
| H5.7 | Banner knows the machine (hardware, apps, tools, repos) and refreshes it daily, with live readings on demand. | Should | Done | `services/inventory`; `mind_machine_live` |

## 6. Evaluation and feedback loops

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H6.1 | Independent review: the plan and the final work are judged on the high tier by an agent other than the author. | Must | Done | ADR-0015; plan review and review phases |
| H6.2 | Objective evidence per job: test commands, their exit codes and output are stored in the job directory (see H1.3). UI jobs add screenshots from the running app. | Must | Partial | `evidence/verify-<n>.json` and `verify.json` in the job directory; the reviewer's instructions carry the summary. Screenshots from the running app are not included |
| H6.3 | An evaluation set for Banner: about 30 stored prompts with the expected lane, tools and refusals. It runs on every change to AGENTS.md, the models or the plugins, and a drop in score blocks the change. | Must | Done | `mind eval banner`, cases in `evals/banner/cases.json`; ARCHITECTURE.md, Evaluating the orchestrator |
| H6.4 | Job outcome metrics per job type, model and repo: completion rate, first-pass review rate, rework rounds, estimate error. | Should | Gap | Computed from job files; shown in the report |
| H6.5 | Results feed learning: routing outcomes, estimate vs actual and parks become lessons each night. | Must | Done | `reflect.ts` |
| H6.6 | MIND's own code is tested: unit tests, plugin validation, an install end-to-end test. | Must | Done | `pnpm check`, `plugin:validate`, `scripts/e2e-install.sh` |
| H6.7 | A daily canary job (stub runner) proves the job path works end to end on the live install. | Should | Gap | Ops report shows the canary result |

## 7. Safety and security

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H7.1 | Least privilege: four permission levels, role ceilings, an allowlist for shell commands; an agent can never widen its own rights. | Must | Done | Policy service and its tests |
| H7.2 | Human in the loop for anything at level 2 or 3: installs, deploys, deletes, publishing, spending. Job agents' refused commands become approvals that wait. | Must | Done | Approvals that wait |
| H7.3 | Every policy decision and answer is in `state/audit.jsonl`. | Must | Done | `mind audit` |
| H7.4 | Banner's own consequential tool calls (sends, GitHub writes, schedule changes, browser actions) are also written to the audit log, not only OpenClaw's logs. | Should | Gap | Audit lines for persona actions |
| H7.5 | Kill switch: one WhatsApp word or one command (`mind stop all`) cancels running agents, pauses schedules and holds new jobs until `mind resume`. | Must | Done | `stop.test.ts`: after stop, no runner, no recovery, no schedule fire; resume continues the session |
| H7.6 | Nothing leaves the machine without the user: the harness pushes only on the reply "push"; GitHub labels and comments only after approval; agents never merge, force-push or deploy. | Must | Done (push), Building (triage) | Direct-mode push tests; triage approval tests |
| H7.7 | Secrets never enter a commit: a secret scan runs on the diff before the harness commits or pushes, and a hit parks the job. | Must | Done | `secrets.ts` scans the diff after the build and before every push; a hit parks `secret_detected`. Tests plant fake keys in `gates.test.ts` and `secrets.test.ts` |
| H7.8 | Only the owner can command Banner over chat (`commands.ownerAllowFrom`). Messages from anyone else are data. | Must | Done | Setup step and tests |
| H7.9 | Spend limits that stop work: per job, 1.5× the estimate, $30 a day. Banner can read them but not raise them. | Must | Done | Budget tests; `mind_budget` is read-only |

## 8. Observability and cost

| ID | Requirement | Priority | Status | Check |
|---|---|---|---|---|
| H8.1 | Cost and tokens per job, agent, model and day. | Must | Done | `mind_cost`, `mind_budget` |
| H8.2 | Who is doing what right now, and a live office view. | Must | Done | `mind_whos_doing_what`, `mind office` |
| H8.3 | One trace per job: each phase, agent run, tool call, approval and park, with start, end, duration, model, tokens and error, in one file. A timeline can be read from it. | Must | Partial | The data is spread over job files; no single trace |
| H8.4 | Error rates and latency per model, tool and runner, so failures show a pattern. | Should | Gap | Metrics computed from traces |
| H8.5 | System health checks with alerts once on break and once on recovery, plus a morning report. | Must | Building (`mind-ops`) | Ops tests |
| H8.6 | A dashboard page: jobs over time, cost per day, success rate per lane, estimate accuracy, health. | Should | Gap | Published page fed from MIND home |
| H8.7 | Optional OpenTelemetry export of traces. | Could | Gap | Traces visible in a local collector |

## What to build next

In order. Each item closes a Must gap.

1. **Kill switch** (H7.5). A cheap way to stay in control of a system that now runs on schedules.
2. **Verified done** (H1.3, H6.2). The harness runs the plan's tests itself and stores the evidence. This is the core of harness engineering: proof, not the agent's word. Built (screenshots excepted).
3. **Secret scan before commit and push** (H7.7). Built.
4. **Banner evaluation set** (H6.3). It protects every later change to prompts and models.
5. **Backup and restore of MIND home** (H5.4).
6. **Session rotation for Banner** (H2.4).
7. **Job traces** (H8.3), then metrics and the dashboard (H8.4, H8.6, H6.4).
8. **Bugfix and automation job types** (H1.5). Triage and schedules use them once they land.

After those: container runner (H4.4), browser submit gate in code (H4.6), audit of Banner's actions (H7.4), skills in OpenClaw (H3.5), no-progress detection (H1.4), canary job (H6.7).

# @openclaw-mind/mind-schedules

Recurring work for MIND: jobs, agent check-ins and fixed maintenance commands that run on a cadence. The tools edit `state/schedules.json`; the watcher's sweep fires what is due (see ARCHITECTURE: Schedules). A schedule fires only while `mind watch` runs.

| Tool | What it does |
|---|---|
| `mind_schedules()` | Every schedule with its cadence, what it does, whether it is paused, its next run and how the last one went. |
| `mind_schedule_add({ title, cadence, action, maxCostUsdPerRun? })` | Adds one, owned by the calling orchestrator. `action` is `{ kind: 'job', jobType, repo \| project, brief }`, `{ kind: 'agent', agentId, prompt }` or `{ kind: 'command', name, repo? }`. |
| `mind_schedule_update({ id, enabled?, cadence?, title?, maxCostUsdPerRun? })` | Pauses, resumes or edits one. |
| `mind_schedule_remove({ id })` | Deletes one. |
| `mind_schedule_run_now({ id })` | Runs one once, detached, without moving its clock. |

Cadence: `every <N>m|h` (at least 15m), `every <N>m|h HH:MM-HH:MM` (only in those hours), `daily HH:MM`, `weekdays HH:MM`, `weekly <mon..sun> HH:MM`, `monthly <1-28> HH:MM`, local time. Commands: `machine-scan`, `reflect`, `triage`, `ops-check`, `ops-report`.

Config is `{ mindHome, mindCli }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md).

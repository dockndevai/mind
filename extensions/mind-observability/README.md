# @openclaw-mind/mind-observability

Lets the persona answer "what does this cost" and "what is everyone doing". Both tools only read job records and the watcher's open alerts; the watcher's sweep stays in `mind watch`.

| Tool | What it does |
|---|---|
| `mind_cost(by?, sinceDays?, job?)` | Dollars and tokens grouped by `job` (default), `agent` role or UTC `day`, optionally for the last N days or one job. Spend is dated by the agent that made it. |
| `mind_whos_doing_what()` | Running agents with their phase and job, jobs waiting for the user and why, the queue, and open watcher alerts. |

Config is `{ mindHome }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md).

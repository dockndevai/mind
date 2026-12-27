# @openclaw-mind/mind-execution

Lets an orchestrator run MIND jobs from a conversation, and relay the user's answers to approval requests. All logic is in `services/harness`; this package validates input with zod and phrases results.

| Tool | What it does |
|---|---|
| `mind_job_new(repo, title, type?, tags?, planFirst?, brief?)` | Creates a job on the `claude` runner and starts `mind job run <id>` detached, so the tool returns the job id and an estimate at once. `brief` (up to 20,000 characters) is the orchestrator's account of what the user wants, which every agent on the job reads. |
| `mind_job_estimate(repo or project, type?)` | What a job like this has taken before: median and 80th-percentile working time, median cost and tokens, and how many finished jobs it rests on. With no history it gives a labelled default. `mind_job_new` returns the same estimate. |
| `mind_job_status(id?)` | One job in detail, or the newest jobs. Says which wait for the user and why, and for one job the newest progress line each agent posted. |
| `mind_job_answer(id, text)` | Hands a parked job the user's answer and runs it on in the background. |
| `mind_job_brief(id, text)` | Appends a dated update to the brief of a job that has not ended, and posts it to the running team's discussion. An ended job is refused. |
| `mind_job_cancel(id)` | Cancels a job and stops its agents. |
| `mind_work(work?, stands?)` | The orchestrator's notes on one project or topic: lists the names, reads one, or replaces its "Where it stands". Two hooks keep the notes: a helper is given them when it starts, and its report is added when it ends. |
| `mind_job_recover(id)` | Resumes a job whose agent died (the Mac slept or restarted), from its checkpoint, in the same Claude session. The watcher does this by itself; the tool is for when the user asks. It does nothing to a parked, queued, ended or running job, and says why. |
| `mind_approval_answer(id, answer)` | Records the user's `approve` or `deny` for a request the policy service filed for them. The request must exist and still be waiting; an answered or expired one is reported and left alone. The audit trail records the answer as the user's, relayed by the orchestrator. |

`repo` must be the absolute path of an existing local git repository. The schema is strict: there is no field for a command, a runner or any other option. The background process is `node <mindCli> job run <id> --home <home>` with a fixed argument array, and its output goes to `state/jobs/<id>/run.log`. A queued, parked or finished job is not started.

Config is `{ mindHome, mindCli }`. Setup sets `mindCli` to this checkout's `apps/mind-cli/dist/main.js`, so the CLI must be built (`pnpm build`). Creating or answering a job fails early, before anything is written, when it is missing.

See [docs/development/extensions.md](../../docs/development/extensions.md).

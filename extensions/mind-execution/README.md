# @openclaw-mind/mind-execution

Lets the persona run MIND jobs from a conversation. All logic is in `services/harness`; this package validates input with zod and phrases results.

| Tool | What it does |
|---|---|
| `mind_job_new(repo, title, type?, tags?, planFirst?)` | Creates a job on the `claude` runner and starts `mind job run <id>` detached, so the tool returns the job id at once. |
| `mind_job_status(id?)` | One job in detail, or the newest jobs. Says which wait for the user and why. |
| `mind_job_answer(id, text)` | Hands a parked job the user's answer and runs it on in the background. |
| `mind_job_cancel(id)` | Cancels a job and stops its agents. |

`repo` must be the absolute path of an existing local git repository. The schema is strict: there is no field for a command, a runner or any other option. The background process is `node <mindCli> job run <id> --home <home>` with a fixed argument array, and its output goes to `state/jobs/<id>/run.log`. A queued, parked or finished job is not started.

Config is `{ mindHome, mindCli }`. Setup sets `mindCli` to this checkout's `apps/mind-cli/dist/main.js`, so the CLI must be built (`pnpm build`). Creating or answering a job fails early, before anything is written, when it is missing.

See [docs/development/extensions.md](../../docs/development/extensions.md).

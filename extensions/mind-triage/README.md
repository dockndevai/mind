# @openclaw-mind/mind-triage

Lets the persona triage the user's GitHub issues. A run reads the open issues that are new or changed (through `gh`), classifies them in one restricted `claude` run, files them in a queue, and messages the user a short list. Nothing is written to GitHub without the user's yes. See ARCHITECTURE.md, "Issue triage".

| Tool | What it does |
|---|---|
| `mind_triage_run(repo?)` | Starts a triage run in the background (a detached `mind triage run`) and returns at once. |
| `mind_triage_queue(all?)` | The queue: `T12`, repo and number, type, severity, summary, suggested labels and reply, status. First carries out any write the user already approved. |
| `mind_triage_act(id, action)` | `label` and `reply` file an approval request and wait for the user's yes (answered with `mind_approval_answer`); `fix` starts a Feature job in the repository's local checkout; `dismiss` is local. |

Config is `{ mindHome, mindCli }`, set by `mind setup`. Repositories come from `harness.json` (`triage.repos`) and from registered projects whose origin is on GitHub. See [docs/development/extensions.md](../../docs/development/extensions.md).

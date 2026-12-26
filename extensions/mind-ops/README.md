# @openclaw-mind/mind-ops

Lets the persona say how the system is doing. The steward (`services/ops`, run by `mind watch`) checks the Gateway, the chat channel, MIND's plugins, the watcher, jobs, the budget, disk, memory, learning, agents, locks and logs with plain code, applies a few safe fixes, and sends a morning report. See ARCHITECTURE.md, "System steward".

| Tool | What it does |
|---|---|
| `mind_system_health(fresh?)` | The latest result of every check: each problem, since when, and its exact command or safe fix. `fresh` runs the checks now. |
| `mind_system_report()` | The morning report as MIND sends it, built now. Sends nothing. |
| `mind_ops_fix(fix)` | Applies one safe fix: `clear-stale-locks`, `prune-worktrees`, `rotate-logs` or `rescan-machine`. Any other id is refused. |
| `mind_docker_cleanup()` | Lists the Docker images nothing uses and files an approval request. Called again after the user's yes, it removes those images and nothing else. |

Config is `{ mindHome, mindCli }`, set by `mind setup`. `mindCli` is the copy of the CLI in MIND home, which runs a fresh check or a fix. See [docs/development/extensions.md](../../docs/development/extensions.md).

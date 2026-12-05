# @openclaw-mind/mind-budget

Lets the persona answer "what have I spent". The one tool only reads job records and `harness.json`; it has no way to change a limit. Limits change with `mind budget set`, or one job's ceilings rise when the user replies `approve` to its parked notice.

| Tool | What it does |
|---|---|
| `mind_budget()` | Spend today against the daily cap (local date), the week so far, each job in flight with its spend, estimate, over-estimate cap and ceilings, which jobs wait on a budget, and the configured limits. |

Config is `{ mindHome }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md).

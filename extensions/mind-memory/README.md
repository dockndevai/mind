# @openclaw-mind/mind-memory

Gives the persona the memory service as agent tools. All logic is in `services/memory`; this package validates input with zod and phrases results.

| Tool | What it does |
|---|---|
| `mind_learn(text)` | Records a lesson in `state/lessons.json`. A repeat moves to the front. |
| `mind_lessons()` | Lists the lessons, newest first. |
| `mind_decide(title, decision, why, project?)` | Appends a decision to `state/decisions.jsonl` and returns its id. |
| `mind_decisions(project?)` | Lists the decisions no later decision replaced. |
| `mind_ledger(role?, skills?, failing?)` | The newest ledger entries, those for a role or skills, or the roles and skills that keep failing. |

Every result carries a short `message` the persona can relay, plus the data.

Config is `{ mindHome }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md) for the layout and commands.

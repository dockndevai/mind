# @openclaw-mind/mind-memory

An OpenClaw plugin that gives an agent a small, durable memory: lessons it was taught, decisions with their reasons, and a read-only view of an agent ledger. It is part of [MIND](https://github.com/dockndevai/mind) and needs nothing else from MIND. Storage is plain files in a directory you choose.

| Tool | What it does |
|---|---|
| `mind_learn(text)` | Records a lesson in `state/lessons.json`. A repeat moves to the front. |
| `mind_lessons()` | Lists the lessons, newest first. |
| `mind_decide(title, decision, why, project?)` | Appends a decision to `state/decisions.jsonl` and returns its id. |
| `mind_decisions(project?)` | Lists the decisions no later decision replaced. |
| `mind_ledger(role?, skills?, failing?)` | Reads `state/ledger.jsonl`: the newest entries, those for a role or skills, or the roles and skills that keep failing. |

Every result carries a short `message` the agent can relay, plus the data.

`mind_ledger` reads a file that MIND's job harness writes. Without MIND it reports an empty ledger. The other four tools work on their own.

## Install

```bash
openclaw plugins install @openclaw-mind/mind-memory
openclaw config set plugins.entries.mind-memory.config '{"mindHome":"/absolute/path/to/a/directory"}' --strict-json
openclaw plugins enable mind-memory
```

`mindHome` is any directory you own. The plugin creates `state/` inside it on first write. The plugin needs OpenClaw 2026.11.13 or later.

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.

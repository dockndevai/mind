# @openclaw-mind/mind-learning

Lets an orchestrator use what MIND learns from its own record. A nightly reflection (started by `mind watch`, or `mind reflect`) reads the orchestrator's routing records, the jobs it started that ended, and the decision log, and rewrites `agents/<id>/memory/lessons.md`. See ARCHITECTURE.md, "Learning".

| Tool | What it does |
|---|---|
| `mind_reflected_lessons(filter?, about?)` | The caller's lessons, strongest first, each with evidence, confidence and, when the reflection set it, the graph entities it is about. `filter` keeps those containing every word. `about` (an id such as `project:<name>`, `repo:<abs path>`, `skill:<name>` or `job:<id>`) keeps those about it or citing it as evidence. |
| `mind_reflect()` | Starts a reflection for the caller now, in a detached `mind reflect`, and returns at once. |

Config is `{ mindHome, mindCli }`, set by `mind setup`. `mindCli` is the copy of the CLI in MIND home, which runs the reflection. See [docs/development/extensions.md](../../docs/development/extensions.md).

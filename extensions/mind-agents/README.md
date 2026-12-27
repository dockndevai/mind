# @openclaw-mind/mind-agents

Gives the persona the agent community as agent tools. All logic is in `services/agents`; this package validates input with zod and phrases results.

| Tool | What it does |
|---|---|
| `mind_residents()` | Lists residents with role, tier, skills and equipped library skills. |
| `mind_move_in(name, role, skills, tier?)` | Adds a resident. The tier defaults to mid. |
| `mind_skill_propose(name, text, evidenceJob)` | Files a skill proposal under the persona's id. |
| `mind_skill_review(proposal)` | Runs the high-tier model from `tiers.json` over a proposal and records its verdict with the model the run reported. The caller cannot name a model, tier or verdict. |
| `mind_skill_find(words)` | Searches the public skills directory, trusted publishers first. |
| `mind_skill_add(skill)` | Adds `owner/repo@skill` after the high tier's review. A publisher the user does not trust yet, or an audit warning, first files a question for the user (ADR-0023). |
| `mind_skills()` | The library, pending proposals and skills flagged for failing jobs. |
| `mind_hire_preview(planText)` | Dry run: who would fill each seat of a plan's `Agents needed` section. Writes nothing. |

Agents never approve their own changes (ADR-0013), so there is no tool to review, approve or accept a skill, to equip one, or to move a resident out. The user does those with `mind skill ...` and `mind move-out`. A test asserts the tool list.

The proposer is read from `<MIND home>/mind.config.json` (`answers.persona.id`), so a reviewer is never the proposer.

Config is `{ mindHome }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md).

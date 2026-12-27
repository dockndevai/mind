# 0023. Skills from the public directory pass the same review

Status: accepted (2026-12-27). Extends [ADR-0013](0013-skills-move-through-a-reviewed-library.md).

## Context

The library only grew from MIND's own jobs, so it was empty on a new machine. The user wants an agent to be hired with the skills its work needs: some always, others found when a job calls for them. [skills.sh](https://skills.sh) lists thousands, and the `skills` package ([vercel-labs/skills](https://github.com/vercel-labs/skills), MIT) searches and fetches them.

A skill is text that an agent obeys, and anyone can publish one. Install counts can be faked. The package can also link a skill straight into a project, where it would change without anyone looking.

There was a second gap. An equipped skill reached an agent only as a name. Its text was never in the agent's instructions.

## Decision

- **Use the package to search and fetch, not to install.** MIND calls its library functions, pins the commit, and copies the text into its own library. Nothing is written to a project or to `~/.claude`. Only the `mind` CLI loads the package. OpenClaw refuses to pack an extension that has it inside, so `mind_skill_find` and `mind_skill_add` ask the CLI.
- **Text only.** Scripts, links and other files are left out, and the reviewer is told which.
- **The same gate.** The high tier reviews every fetched skill, with a rubric that treats the author as a possible attacker. Only a review whose model a run reported counts.
- **The user decides about strangers.** A skill joins without the user only when its publisher is on `skills.trusted` and the directory's security audit has no warning. Any other needs the user's yes as well as the review.
- **The text goes into the agent's instructions.** The first real job only listed each skill's name and file, and the builder opened none of them. Up to 32,000 characters of skill text go in, the plan's picks first. A skill's other files, and a skill that does not fit, are named with their path. Agents still run with `--safe-mode`, so nothing else on the machine loads.
- **Agents get skills three ways.** Defaults by role (`skills.defaults`), what a resident has equipped, and what the plan's optional `## Skills` section asks for. For a need the library does not cover, MIND searches the trusted publishers, for the need as written and for its single words, and the low tier picks one match or none.
- **A skill never stops a job.** Anything that fails is a line in the job's notes, and the agent works without it.

## Consequences

- The first build on a new machine takes a little longer and costs a little more, because the default skills are fetched and reviewed. Reviews so far took about half a minute and cost $0.20 to $0.70 each. This spend is in the job's notes, not in its cost.
- The words of a need go to a public website. They are a few plain words, and a need that names the project or repository is not sent.
- A skill does not update by itself. Adding it again fetches the newest version and reviews it again when its text changed.
- A skill built around its scripts is refused or less useful here.

# Agents working in this repository

## Asked to install, set up, update or remove MIND

Read [ONBOARDING.md](ONBOARDING.md) in full, then follow it from step 0. It works for any coding agent with a shell: Claude Code, Cursor, Codex, Gemini CLI and others.

- You do the whole install: missing tools, build, OpenClaw, the Gateway, the chat channel, the watcher and the final checks.
- The person does only what a person must: answer one questionnaire, say yes, sign in, scan the WhatsApp QR code, and type their own passwords, tokens and phone number.
- Change nothing before the person says yes in step 2.
- You are finished only when every line of [the finish check](ONBOARDING.md#step-7-the-finish-check) passes, or you have told the person which one does not and why.

To update an existing install, go to [Updating MIND](ONBOARDING.md#updating-mind-on-this-mac). To remove it, go to [Removing MIND](ONBOARDING.md#removing-mind).

## Asked to change the code

- Install packages with `pnpm install`. Build and test with `pnpm build` and `pnpm check`.
- [ARCHITECTURE.md](ARCHITECTURE.md) describes the design, and `docs/adr` records the decisions.
- Never put a token, password or phone number in a file, a test or a commit.

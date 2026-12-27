# Onboarding a new Mac

This is a playbook for a coding agent that sets up MIND on a Mac. Any agent with a shell can follow it: Claude Code, Cursor, Codex, Gemini CLI and others. The agent works through the steps below. The person answers one short questionnaire (or replies "same" for the reference setup), says "yes", and does the steps only a person may do: sign-ins, passwords, tokens, their phone number and the WhatsApp QR code.

**For the person: how to start.** Paste this into your coding agent:

```text
Install MIND on this Mac for me. Clone https://github.com/dockndevai/mind.git into ~/code/mind
(use the clone if it is already there), read AGENTS.md and ONBOARDING.md in it, and follow
ONBOARDING.md from step 0 to the finish check. Ask me before you change anything.
If git is missing, have me run xcode-select --install first.
```

If the clone is already open, type `/onboard` in Claude Code, or ask your agent to "onboard this Mac".

Plan on 30 to 45 minutes. Most of it is the machine working: the first setup alone can take more than 10 minutes.

## Rules for the agent

- Stay read-only until the person agrees in step 2. Before that, run only the probe commands in step 1.
- Never ask for, type, print or store a password, API key, bot token, one-time code or phone number. The person enters each of these into its own prompt. Answers files must not hold them. `mind setup` refuses fields with names like `token` or `password`, but it cannot spot a secret or a phone number inside another field, so check the values yourself.
- Make no change to macOS privacy or security settings (Full Disk Access, Accessibility, firewall, FileVault, Gatekeeper). Tell the person what to grant and where. They grant it.
- Leave an existing `~/.openclaw` or `~/mind-home` alone until the person has seen what is in it and said what to do.
- Ask before each step that is hard to undo: installing a background service, registering a project, or restarting the OpenClaw Gateway.
- Show each file you write before you run anything that reads it.
- When a command needs a person (a password, a sign-in, a QR code, a secret), give them the exact command and ask them to run it in their own Terminal window. Your own shell usually cannot answer a prompt, and what they type there does not reach you. Wait for them to say it is done, then check it yourself.
- `install.sh` and `mind setup` are slow and can be quiet for minutes. Run them in the background with their output in a log file, or with the longest time limit your shell has. Do not start a second copy while one runs, and do not stop one because it is quiet.
- If a step fails, read its message and its `Fix:` line, use [When something goes wrong](#when-something-goes-wrong), and run the step again. Then repeat it. After the same failure twice, stop and show the person the message.

## Step 0: pick the coding agent

Ask:

> Which coding agent do you want on this Mac? **Claude Code**, **Cursor**, or **both**? If both, which is the default?

Say plainly what each one does:

- **Claude Code** is MIND's engine. Every job agent and the orchestrator's model run through the Claude Code CLI (`claude`), signed in to the person's Anthropic account. MIND does not work without it.
- **Cursor** can run this onboarding and is a good editor for the repository. It cannot run MIND's jobs yet.

So "Cursor only" still needs `claude` installed and signed in. The person can use Cursor every day and never open Claude Code themselves.

## Step 1: look at the machine (read-only)

Run these commands and keep the output:

```bash
sw_vers; uname -m
xcode-select -p; brew --version
sysctl -n hw.memsize | awk '{print $1/1073741824 " GB RAM"}'
df -h ~ | tail -1
git --version; node --version; pnpm --version
claude --version && claude auth status && claude mcp list
openclaw --version
ls -d ~/.openclaw* ~/mind-home 2>/dev/null
launchctl list | grep -i -e openclaw -e mind
```

A missing command is a finding, not a failure. Report the result as a short table: what is there, what is missing, and what each gap means. Call out these risks:

| Finding | Why it matters | What to do |
| --- | --- | --- |
| Node is not 24.22.1 to 24.x, or 26.12.1 or newer | `install.sh` stops. Older ones lack a certificate security fix that OpenClaw asks for. | [Step 5](#step-5-install-the-missing-tools) |
| `claude` is missing or signed out (`claude auth status`) | No job can run | [Step 5](#step-5-install-the-missing-tools) |
| `openclaw` is missing | Nothing to do | `install.sh` installs the tested version (`TESTED_OPENCLAW_VERSION` in `packages/contracts/src/versions.ts`) |
| `openclaw` is older than `MIN_OPENCLAW_VERSION`, or newer than `TESTED_OPENCLAW_VERSION` | `install.sh` upgrades an old one to the tested version, which changes an OpenClaw someone already uses; a newer one is untested | Tell the person before step 6. When the old config has keys the new OpenClaw rejects, `install.sh` runs `openclaw doctor --non-interactive`, which renames them and keeps a backup. |
| A work Mac managed by an employer (a security agent, MDM profile or company VPN) | Company policy may forbid personal chat channels, MCP servers or background agents | The person checks the policy before choosing a channel and MCP servers. Default to `channel: none` and no MCP servers until they confirm. |
| `~/.openclaw` already exists | Someone already uses OpenClaw here | Setup adds an agent and does not change the ones there, but it does change settings they share (step 2). Show the person `openclaw agents list` first. |
| WhatsApp, Telegram or Teams is already linked in OpenClaw (`openclaw channels status`, `openclaw agents bindings`) | **Setup moves that chat account to the new agent without asking.** The agent that answers it now stops getting its messages. The first `allowFrom` entry also gets owner rights and MIND's job notices. | Tell the person which agent has the chat now. Use that channel only if they agree to move it and say that the first `allowFrom` entry is their own. Otherwise use another channel, or `channel: none` |
| `~/mind-home` already exists | MIND was set up here before | Setup is safe to run again. It changes only what is missing. |
| Repositories, or this clone, under Documents, Desktop or Downloads | Job agents need Full Disk Access for `node` there | Move them to `~/code`, or the person grants access in System Settings |
| Less than 20 GB free, or less than 16 GB RAM | Several agents at once fill both | Lower `maxRunningJobs` (6) in `harness.json` |
| A repository's tests start containers, and Docker is missing or not running | The job's own agents cannot reach Docker. MIND runs the plan's test commands itself, and those need it. | The person installs Docker Desktop and keeps it open while such a job runs |
| Laptop on battery or with sleep on | Long jobs pause when the Mac sleeps | The person decides whether to keep it plugged in |

## Step 2: explain the repository and get agreement

Give the person this overview in your own words, in about ten lines:

- MIND is a pnpm monorepo that adds a team of agents to an unmodified OpenClaw.
- `apps/mind-cli` is the `mind` command: setup, doctor, jobs, the office view.
- `services/*` hold the harness (jobs, budgets), policy (what agents may run), agents (their message bus), memory, notify and ops.
- `extensions/*` are the OpenClaw plugins MIND installs.
- `templates/workspace` is the orchestrator's persona: `SOUL.md`, `IDENTITY.md`, `USER.md`, `AGENTS.md`, `MEMORY.md`.
- Everything MIND makes lives in MIND home (`~/mind-home`). OpenClaw keeps its own state in `~/.openclaw`.
- `./install.sh` checks the tools, builds, installs OpenClaw and, on a Mac, the voice-note tools (whisper.cpp, ffmpeg and a 148 MB speech model), then runs `mind setup`. Running it again is safe.
- `mind uninstall` undoes what setup added. `mind stop all` halts every agent at once.

Then list what the install will change: the missing tools from step 1, OpenClaw and its Gateway (a background service that starts at login), new folders in `~/mind-home`, one new OpenClaw agent, MIND's plugins and tools in OpenClaw's config, the chat channel route, a `mind` command, and the watcher (a second background service).

If OpenClaw is already in use, also say that setup changes settings all its agents share: web search, spoken replies, voice-note transcription, the 👀 reaction, conversation resets on the chosen channel, and webhooks (this Mac only). `mind uninstall` puts them back. Ask:

> OK to go ahead on these terms? Nothing changes until you say yes.

Stop until the person agrees.

## Step 3: the questionnaire

The defaults are the **reference setup**: the setup MIND's own author runs. Its files are in `onboarding/reference/`:

- `answers.json`: the agent Banner on WhatsApp, on Claude Sonnet, with every MCP server from Claude Code that the safety policy allows.
- `USER.md`: a working style and an always-do and never-do list, with nothing personal in it.
- Budgets, sandbox and protected branches are MIND's built-in defaults. The reference setup does not change them.

Ask everything in one message. Show each default in brackets. Say that the person can reply **"same"** to take the reference setup exactly, or change only the answers they want to change.

1. **Agent name** [Banner]. This is the name the person will chat with. Other ideas: Jarvis, Friday, Alfred, Ada, Atlas, Sage.
2. **Role, in one sentence** [personal AI chief of staff and technical peer: plans work, coordinates specialist agents, verifies results, and escalates consequential decisions].
3. **Chat channel**: WhatsApp, Telegram, Microsoft Teams or none [WhatsApp]. On a work Mac where the team already uses Teams, Teams keeps the chat inside the company's Entra ID tenant: see [Microsoft Teams](#microsoft-teams).
4. **Notices**: when a job needs you, stalls or ends, should the agent tell you in its own voice, send plain text, or stay quiet? [in its own voice]
5. **What is this Mac for?** One or two sentences: the work, the goals, a typical day. This goes into `USER.md`. [nothing yet; the agent learns as it goes]
6. **Repositories**: which repositories may agents work in, and where are they? [none for now]
7. **MCP servers**: show the names of the servers defined in `~/.claude.json` (names only, because the file can hold keys: `node -p 'Object.keys(require(os.homedir() + "/.claude.json").mcpServers ?? {})'`) and ask which ones the agent may use [all that the policy allows]. Setup cannot use the other servers that `claude mcp list` shows, such as claude.ai connectors and plugin servers. Say that `computer-use` and `linkedin` are always left out, and that `mac-control` is read-only for agents (see `apps/mind-cli/data/mcp-policy.json`).
8. **Always do / never do** [the lists in `onboarding/reference/USER.md`]. Show them and let the person add or remove items.
9. **More protected branches**: main, master, develop, trunk, release/*, production and prod always are. Any others? [none]
10. **Spend caps** [$20, 400 turns and 4 hours per job; $30 a day].
11. **Bundle from another Mac**: did you run `mind export` on another Mac? If yes, where is the folder? Its answers replace the reference defaults, and the questions above only confirm them.

On "same", use `onboarding/reference/answers.json` as it is, and go to step 4.

## Step 4: recommended guardrails

Show this table. Say which items are on already and which are the person's choice.

| Guardrail | Where it lives | Default |
| --- | --- | --- |
| Job agents cannot push, merge or deploy. Only you push, by replying "push". | policy service | On |
| Read-only roles (reviewers, researchers) cannot write | policy service | On |
| No force push, no `git reset --hard` on shared branches, no branch deletes | policy service | On |
| MCP tools that type, click, run commands or delete files are hidden | `mcp-policy.json` | On |
| Secret scan before anything leaves a job | harness | On |
| Spend per job and per day | `~/mind-home/harness.json` (`mind budget set`) | $20 per job, 400 turns, 4 hours; $30 a day |
| Skills for job agents | `harness.json` `skills` | Three public skills by default, more when a plan needs one. Every new skill is reviewed first, and an unknown publisher needs your yes |
| Job shells run in a sandbox | `harness.json` `sandbox` | On |
| Kill switch | `mind stop all`, then `mind resume` | Available |
| Protected branches for a project | `projects/<name>/policy.json` `sharedBranches` | Choose |
| Websites a project's jobs may reach | `projects/<name>/policy.json` `network.allowedDomains` | Choose |
| Things the agent must always or never do | `~/mind-home/agents/<id>/USER.md` | Choose |

Suggest these for the "never do" list. The person keeps the ones they want:

- Never send a message to anyone but me without asking.
- Never buy anything, accept terms, or change an account setting.
- Never touch production systems, cloud consoles or billing.
- Never put a phone number, address, password or ID number in a file or a message.

## Step 5: install the missing tools

Install only what step 1 found missing, in this order. Skip the rest.

| Tool | Who runs it | Command |
| --- | --- | --- |
| Apple command line tools (`git`) | The person, who clicks Install in the window | `xcode-select --install` |
| Homebrew | The person, because it asks for their password | The command on [brew.sh](https://brew.sh) |
| Node, with nvm on the Mac | The agent | `nvm install 24 && nvm alias default 24` |
| Node, without nvm | The agent | `brew install node` |
| pnpm | The agent | `npm install -g pnpm@11` |
| Claude Code | The agent | `curl -fsSL https://claude.ai/install.sh \| bash` |
| Claude Code sign-in | The person, in the browser | `claude auth login` |

A tool you just installed may not be on your shell's PATH. If it is not found, run this first, in the same command (on an Intel Mac, Homebrew is in `/usr/local/bin`), and add both lines to `~/.zprofile` for new Terminal windows:

```bash
eval "$(/opt/homebrew/bin/brew shellenv)"
export PATH="$HOME/.local/bin:$PATH"
```

nvm is a shell function. If your shell says it is not found, run `. "$HOME/.nvm/nvm.sh"` first, in the same command. Open a new shell after installing a tool, then check:

```bash
git --version && node --version && pnpm --version && claude auth status
```

Go on only when all four work, Node is in the range from step 1, and Claude Code says it is signed in.

If the repository is not cloned yet, clone it outside Documents, Desktop and Downloads:

```bash
git clone https://github.com/dockndevai/mind.git ~/code/mind && cd ~/code/mind
```

## Step 6: write the answers and install

### 6a. Write the answers

Write the answers to `~/mind-answers.json`, outside the repository. Start from `onboarding/reference/answers.json`, or from the bundle's `answers.json`, and apply the person's changes. Use `~/mind-home`, not an absolute path, so the file works on any Mac. For example, with two MCP servers chosen:

```json
{
  "mindHome": "~/mind-home",
  "mcp": "claude-code",
  "mcpOnly": ["context7", "obsidian"],
  "orchestrators": [
    {
      "name": "Banner",
      "role": "personal AI chief of staff and technical peer",
      "channel": "whatsapp",
      "model": "anthropic/claude-sonnet-5-5"
    }
  ]
}
```

- Leave out `mcpOnly` to use all MCP servers. A name in it that is not in `~/.claude.json` is ignored without a message. Use `"mcp": "none"` for none.
- `notify` is `orchestrator` (its own voice), `direct` (plain text) or `none`.

Show the file, then ask:

> This is what setup will use. Run it?

### 6b. First run

On "yes", run this from the clone. It installs the packages, builds, installs OpenClaw and the voice tools, adds the `mind` command, then runs setup. It takes 15 minutes or more the first time.

```bash
./install.sh --config ~/mind-answers.json > ~/mind-install.log 2>&1
```

Read the end of `~/mind-install.log`. With `channel: none` it should say "Setup complete". With a chat channel, the first run ends with "Setup is incomplete", because the channel is not linked yet. That is expected: 6c and 6d fix it. Fix any other `blocked` or `failed` step first, with the fix line it prints.

### 6c. Start the Gateway

The Gateway is OpenClaw's background service. Without it, no message arrives. Look first:

```bash
openclaw gateway status
```

If it is already installed and running, leave it. If it is not, tell the person that it starts at login and keeps running, and on their yes:

```bash
openclaw config set gateway.mode local
openclaw gateway install
```

### 6d. Link the chat channel

Skip this for `channel: none`, and for a channel that was already linked and works: its settings and sign-in are done. The `allowFrom` command below replaces the whole list, so never run it over a list that has entries without showing the person what it removes.

**WhatsApp**

1. The agent installs OpenClaw's WhatsApp plugin, which does not come with OpenClaw. Without it, the sign-in stops at a menu.

   ```bash
   openclaw plugins install @openclaw/whatsapp
   openclaw plugins enable whatsapp
   openclaw config set channels.whatsapp.selfChatMode true --strict-json
   openclaw config set channels.whatsapp.dmPolicy allowlist
   ```

2. The person runs this in Terminal, with their own number and country code. The orchestrator then answers only in their chat with themselves, and nobody else can reach it. The number goes into OpenClaw's config only, never into this repository or this chat.

   ```bash
   openclaw config set channels.whatsapp.allowFrom '["+<number with country code>"]' --strict-json
   ```

3. The person runs this in Terminal, makes the window tall enough to show the whole code, and scans it with the phone: WhatsApp > Settings > Linked devices > Link a device.

   ```bash
   openclaw channels login --channel whatsapp
   ```

**Telegram**

1. The person messages @BotFather in Telegram, sends `/newbot`, and copies the token.
2. The person runs this in Terminal, in the clone, and pastes the token at the hidden prompt. It runs setup with the token and does not save it in the shell's history.

   ```bash
   read -rs "MIND_TELEGRAM_TOKEN?Bot token: " && export MIND_TELEGRAM_TOKEN && mind setup --config ~/mind-answers.json; unset MIND_TELEGRAM_TOKEN
   ```

3. The person adds their own numeric Telegram user id, so that only they can reach the orchestrator:

   ```bash
   openclaw config set channels.telegram.allowFrom '["<numeric user id>"]' --strict-json
   ```

**Microsoft Teams**: follow [Microsoft Teams](#microsoft-teams).

### 6e. Second run

Run setup again. It changes only what is missing.

```bash
mind setup --config ~/mind-answers.json > ~/mind-install.log 2>&1
openclaw gateway restart
```

The log must end with "Setup complete". If a step is still blocked, use its fix line and run setup again.

### 6f. Projects, budgets and the watcher

1. **Projects.** For each repository from question 6, or each entry in the bundle's `projects.json`, ask, then run `mind project add <name> --repo <path>`. If question 9 named more branches, write them to that project's `policy.json` as `{"sharedBranches": ["<branch>"]}`; spend caps do not go in this file. Or copy it from the bundle's `projects-policy/<name>.json`.
2. **Budgets.** Run `mind budget set jobCostUsd <n>` and `mind budget set dailyCostUsd <n>`, or copy the bundle's `harness.json` to `~/mind-home/harness.json`. Skip this when the person kept the defaults.
3. **USER.md.** Add the answer to question 5, and the always-do and never-do lists from question 8 (`onboarding/reference/USER.md` when the person kept the defaults), to `~/mind-home/agents/<id>/USER.md`. Setup never overwrites a file the person has edited.
4. **Watcher.** It notices stalled jobs, runs the morning brief and check-ins, and warns about a low battery. Without it, none of those happen. Ask, then write the service and start it:

   ```bash
   mind watch --install-service
   launchctl bootout gui/$(id -u)/ai.mind.watcher 2>/dev/null
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.mind.watcher.plist
   ```

## Step 7: the finish check

Run each check yourself. Do not tell the person that MIND is ready until all of them pass.

| Check | Command | Pass |
| --- | --- | --- |
| Setup | `mind doctor` | No line says `FAIL`. Explain each `warn` to the person: a project in Documents, Desktop or Downloads always gets one |
| Gateway | `openclaw gateway status` | Running and reachable |
| Channel, if there is one | `openclaw channels status` | The channel is linked and connected |
| Watcher, if they wanted it | `launchctl print gui/$(id -u)/ai.mind.watcher` | `state = running` |
| Notices, if there is a channel | `mind notify test --dry-run` | It names the right channel |
| A real message, if there is a channel | Ask first, then `mind notify test` | The person sees the message on their phone |
| A real answer, if there is a channel | The person sends "hi" in that chat (on WhatsApp, their chat with themselves) | The orchestrator answers |

Do not print a phone number that one of these commands shows.

Then give the person a short summary: the agent's name and channel, the MCP servers it can use, the projects, the caps, and how to stop everything (`mind stop all`, then `mind resume`). Tell them that `mind office` opens a live view of the agents at work, and to keep `~/mind-answers.json` for updates.

## When something goes wrong

| What you see | What to do |
| --- | --- |
| `Node ... is too old` | Run the command it prints, open a new shell, and run `./install.sh` again |
| `npm install -g` says `EACCES` | Node came from the nodejs.org installer. Install Node with nvm or Homebrew, or the person runs the printed command with `sudo` |
| `brew`, `claude` or `node` is not found right after installing it | Use the PATH lines in step 5 |
| `mind: command not found` | Open a new shell. If it is still missing, use `node <clone>/apps/mind-cli/dist/main.js` in its place |
| `~/mind-home is already set up with ...` | MIND is already here with another agent name. Use that name in the answers, or ask the person whether to add a second one with `mind orchestrator add` |
| `Orchestrator model through Claude Code` is blocked | The person runs `claude auth login`. Then run setup again |
| `WhatsApp is not linked in OpenClaw` | Do 6d again. A QR code expires in under a minute: the person runs the login again for a new one |
| `Where job notices are delivered` is blocked | The channel's `allowFrom` is empty. The person sets it, as in 6d |
| The Gateway will not start | `openclaw gateway status` and `openclaw doctor` name the reason. `gateway.mode` must be `local` |
| The agent sees the message (👀) but does not answer | `claude auth status` must say signed in. Then `openclaw gateway restart` |
| `Operation not permitted` on a repository | macOS protects Documents, Desktop and Downloads. Move the repository to `~/code`, or the person grants access |
| Setup says nothing for minutes | Normal on a first run. `ps` shows `openclaw` commands coming and going |

## Microsoft Teams

OpenClaw talks to Teams as a Teams bot. MIND routes that bot to the orchestrator and sends job notices to the person's own Teams chat with it. The bot's secret stays in OpenClaw; MIND never reads or stores it.

The person needs three things. Most companies let only IT admins create the first and third, so check with IT first.

1. **An app registration in Microsoft Entra ID**, single tenant, with a client secret. A user account in Entra ID is not enough: Teams bots sign in as an app. Note the tenant id, the app (client) id and the secret.
2. **A public HTTPS address that reaches the Mac.** Teams sends each message from Microsoft's servers to `https://<address>/api/messages`, and the Gateway serves it on its port (18789 unless changed). Use a tunnel the company allows, such as Microsoft Dev Tunnels: `devtunnel host -p 18789 --allow-anonymous`. Set the address as the bot's messaging endpoint in the app registration.
3. **The Teams app installed for the person** in personal scope, so the bot can message them first.

Setup installs OpenClaw's Teams plugin (`@openclaw/msteams`) itself, then stops at "Microsoft Teams routed to the orchestrator" until the app settings are in. The person then runs these on the Mac. They paste the secret themselves; the agent never types it.

```bash
openclaw config set channels.msteams.enabled true --strict-json
openclaw config set channels.msteams.tenantId <tenant id>
openclaw config set channels.msteams.accounts.default.appId <app id>
read -rs "SECRET?Client secret: " && openclaw config set channels.msteams.accounts.default.appPassword "$SECRET"; unset SECRET
openclaw config set channels.msteams.dmPolicy allowlist
openclaw config set channels.msteams.allowFrom '["<your Entra object id>"]' --strict-json
```

The person's Entra object id is on their user page in the Entra admin center (Users, then their name, then "Object ID"). It is a GUID, not their email address. `allowFrom` holds only the people allowed to talk to the orchestrator, and its first entry is where MIND sends job notices.

Keep `allowFrom` to the person's own id. Anyone listed there can give the orchestrator work, including jobs that change code on this Mac.

## What setup turns on for the orchestrator

- **Acknowledgement and progress.** Each direct message gets a 👀 reaction as it arrives, which changes while the orchestrator works. When it starts a job it replies with the effort, time and cost to expect, then sends an update at each step and every 10 minutes while the job runs. Change that in `~/mind-home/harness.json`: `"notify": { "digestMinutes": 20 }`, or `"progress": "quiet"` for only what needs the person and the end.
- **Morning brief and check-ins.** An orchestrator with a chat channel gets three schedules: a brief at 08:30 every day, and check-ins at 13:00 and 18:00 on weekdays. A check-in with nothing to report sends nothing. Change them with `mind schedule pause|resume|remove <id>`. Setup does not add back one the person removed. For more frequent updates the person asks the orchestrator, for example "send me an update every 30 minutes from 8:45 to 21:45". Nothing is sent while the Mac sleeps: the latest missed update comes when it wakes.
- **Web search.** Search uses Parallel's free provider, which needs no key and has no quota to run out.
- **Watching jobs.** Each agent of a job is a Claude Code session named `MIND: <job title> (<agent>)`, and OpenClaw lists it. The orchestrator reports progress in chat, and `mind job status <id>` shows every agent.
- **Webhook triggers.** The Gateway accepts `POST http://127.0.0.1:18789/hooks/agent` with the hook token, and starts a turn of an orchestrator. It listens on this Mac only. The token is in OpenClaw's config, never in MIND's files. A script on this Mac reads it from `~/.openclaw/openclaw.json` (`hooks.token`). Send `{"message": "...", "name": "<source>", "agentId": "<orchestrator id>"}` with the header `Authorization: Bearer <token>`.
- **Voice notes.** A voice note gets a voice note back. The orchestrator writes a spoken version of its answer, short and in plain sentences, and macOS `say` speaks it with the most natural voice installed (an Indian-English Siri voice when there is one). `ffmpeg` converts it for WhatsApp. More voices are in System Settings > Accessibility > Spoken Content. Incoming voice notes are transcribed on this Mac by whisper.cpp. `./install.sh` installs it and `ffmpeg` with Homebrew when they are missing, and downloads its speech model (148 MB, checked against a known checksum) to `$MIND_HOME/models/whisper` (`~/mind-home` by default). If MIND home is somewhere else, run `MIND_HOME=<that folder> ./install.sh`. Without Homebrew, or if the download fails, the install warns and continues, and OpenClaw transcribes with whatever provider key it finds.

## Updating MIND on this Mac

Do this when no job is running, because it restarts the OpenClaw Gateway. Check with `mind job status`. Then, in the clone:

```bash
git pull
./install.sh --config ~/mind-answers.json
launchctl kickstart -k gui/$(id -u)/ai.mind.watcher
mind doctor
```

- The answers file is the one from step 6. If it is gone, `mind export ~/mind-bundle` writes a new one to `~/mind-bundle/answers.json`.
- Setup changes only what is different. It keeps the WhatsApp link, the projects, the budgets, the jobs and the files the person edited.
- `install.sh` also refreshes the `mind` command.
- The third command restarts the watcher, which keeps the old version until then. Skip it if the watcher was never installed.

**From a version that had OpenHands.** MIND no longer uses it: jobs run on Claude Code and show in OpenClaw. Setup removes it from MIND's settings and leaves `~/mind-home/openhands` (about 1 GB) in place, because it holds old conversations. If the person does not want them, they can delete that folder. An `openhands` line in an old answers file is ignored.

## Moving from another Mac

On the old Mac:

```bash
mind export ~/mind-bundle
```

Copy `~/mind-bundle` to the new Mac (AirDrop works), then run `/onboard` there and give the folder at question 11. The bundle holds the setup answers, budgets, sandbox settings, projects and their policies. It has no tokens, no phone number, no WhatsApp link and no Claude login: the new Mac sets those up itself.

## Removing MIND

Ask first, and say what stays. When no job is running:

```bash
launchctl bootout gui/$(id -u)/ai.mind.watcher
rm -f ~/Library/LaunchAgents/ai.mind.watcher.plist
mind uninstall
grep -q "written by install.sh" "$(npm prefix -g)/bin/mind" && rm "$(npm prefix -g)/bin/mind"
```

- `mind uninstall` takes MIND's agent, plugins and settings out of OpenClaw, and gives a chat channel back to the agent that had it before. It keeps `~/mind-home`, which holds the jobs, the memory and the files the person edited.
- `mind uninstall --purge` deletes `~/mind-home` too. That cannot be undone. Use it only when the person asks for it by name.
- OpenClaw, its Gateway, the WhatsApp link and Claude Code stay. They may be in use for other things.

import * as p from '@clack/prompts';
import type { Prompts } from './deps.js';

/** Interactive prompts. Every one returns null when the user cancels. */
export const clackPrompts: Prompts = {
  async askAnswers(defaults) {
    p.intro('MIND setup');
    const answers = await p.group(
      {
        name: () => p.text({ message: 'What do you want to name your orchestrator, the agent you talk to?', placeholder: 'Jarvis', validate: required }),
        role: () =>
          p.text({
            message: 'What is its role (it shapes what it focuses on)?',
            placeholder: 'chief of staff for my engineering work',
            validate: required,
          }),
        mindHome: () => p.text({ message: 'Where should MIND keep its files?', initialValue: defaults.mindHome }),
        channel: () =>
          p.select({
            message: 'How will you talk to it?',
            options: [
              { value: 'whatsapp', label: 'WhatsApp (the number already linked in OpenClaw)' },
              { value: 'telegram', label: 'Telegram' },
              { value: 'msteams', label: 'Microsoft Teams (a Teams app you registered in Entra ID)' },
              { value: 'none', label: 'Not yet (OpenClaw Control UI only)' },
            ],
          }),
        // Only asked when MIND has a chat to message on. The answer is `orchestrator` or `none`; unset means orchestrator there.
        notify: ({ results }) =>
          results.channel === 'whatsapp' || results.channel === 'telegram' || results.channel === 'msteams'
            ? p.confirm({ message: 'Should it tell you in chat when a job needs you, stalls or finishes?', initialValue: true })
            : Promise.resolve(undefined),
        mcp: () =>
          p.confirm({ message: 'Give it the MCP servers you use in Claude Code?', initialValue: true }),
        openhands: () => p.confirm({ message: 'Install OpenHands, to watch jobs work on this machine (about 1 GB)?', initialValue: true }),
      },
      { onCancel: () => p.cancel('Setup cancelled.') },
    ).catch(() => null);
    if (!answers || typeof answers.channel === 'symbol') return null;
    return {
      persona: { name: answers.name, role: answers.role },
      mindHome: answers.mindHome,
      channel: answers.channel,
      ...(typeof answers.notify === 'boolean' ? { notify: answers.notify ? 'orchestrator' : 'none' } : {}),
      mcp: answers.mcp === true ? 'claude-code' : 'none',
      openhands: answers.openhands === true,
    };
  },

  async askOrchestrator() {
    p.intro('Add an orchestrator');
    const answers = await p.group(
      {
        name: () => p.text({ message: 'What is its name?', placeholder: 'Bruce', validate: required }),
        role: () => p.text({ message: 'What is its role?', placeholder: 'triage incoming issues', validate: required }),
        channel: () =>
          p.select({
            message: 'How will you talk to it?',
            options: [
              { value: 'telegram', label: 'Telegram (its own bot)' },
              { value: 'whatsapp', label: 'WhatsApp (needs its own linked account)' },
              { value: 'msteams', label: 'Microsoft Teams (needs its own Teams app)' },
              { value: 'none', label: 'Not yet (OpenClaw Control UI only)' },
            ],
          }),
      },
      { onCancel: () => p.cancel('Cancelled.') },
    ).catch(() => null);
    if (!answers || typeof answers.channel === 'symbol') return null;
    return { name: answers.name, role: answers.role, channel: answers.channel };
  },

  async askToken() {
    p.note('Open Telegram, message @BotFather, send /newbot, and copy the token it gives you.', 'Telegram bot');
    const token = await p.password({ message: 'Paste the bot token (hidden)', validate: required });
    return typeof token === 'string' ? token : null;
  },

  async confirm(question) {
    const ok = await p.confirm({ message: question });
    return ok === true;
  },
};

function required(value: string | undefined): string | undefined {
  return value && value.trim() ? undefined : 'Required';
}

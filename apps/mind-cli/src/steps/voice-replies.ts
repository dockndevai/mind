import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { Step, StepContext } from '../step.js';
import { applySettings, type Setting, undoSettings, unmet } from './settings.js';

const RECORD = 'voice-replies';

/** Where setup looks for the Whisper model; ONBOARDING.md says how to put it there. */
export const whisperModel = (mindHome: string): string => join(mindHome, 'models', 'whisper', 'ggml-base.bin');

const exists = (path: string): Promise<boolean> => access(path, constants.R_OK).then(() => true, () => false);

async function onPath(command: string): Promise<string | undefined> {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, command);
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate;
  }
  return undefined;
}

/**
 * Voice notes are transcribed by whisper.cpp on this Mac once `whisper-cli` and the model are installed. Until then
 * OpenClaw picks a transcriber itself, which is any configured provider key first (Gemini on many Macs, and its quota
 * runs out). An explicit entry here wins over that choice.
 */
async function transcription(ctx: StepContext): Promise<Setting[]> {
  const cli = await onPath('whisper-cli');
  const model = whisperModel(ctx.answers.mindHome);
  if (cli === undefined || !(await exists(model))) return [];
  return [
    {
      path: 'tools.media',
      value: {
        models: [{ type: 'cli', command: cli, args: ['-m', model, '-l', 'auto', '-nt', '-np', '-f', '{{AttachmentPath}}'], timeoutSeconds: 90, capabilities: ['audio'] }],
        audio: { enabled: true },
      },
    },
  ];
}

/**
 * A voice note gets a voice note back (`auto: inbound`), spoken by macOS's own `say`, so the reply text never leaves the
 * Mac. OpenClaw turns the WAV into an Ogg/Opus voice note with ffmpeg for WhatsApp and Telegram. Text messages still
 * get text.
 */
const SPEECH: Setting[] = [
  {
    path: 'tts',
    value: {
      auto: 'inbound',
      provider: 'tts-local-cli',
      providers: {
        'tts-local-cli': {
          command: 'say',
          args: ['-o', '{{OutputPath}}', '--file-format=WAVE', '--data-format=LEI16@22050', '{{Text}}'],
          outputFormat: 'wav',
          timeoutMs: 60000,
        },
      },
    },
  },
];

export const voiceReplies: Step = {
  id: 'voice-replies',
  needs: ['orchestrator-delegation'],
  title: 'Voice replies to voice notes, spoken on this Mac',
  async check(ctx) {
    if (process.platform !== 'darwin') return { kind: 'satisfied' };
    const missing = await unmet(ctx.openclaw, [...SPEECH, ...(await transcription(ctx))]);
    return missing.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: missing.map((m) => (m.path === 'tts' ? 'voice notes are answered in text' : 'voice notes are not transcribed on this Mac')).join(', ') };
  },
  async apply(ctx) {
    await applySettings(ctx.openclaw, [...SPEECH, ...(await transcription(ctx))], ctx.restore, RECORD);
  },
  async undo(ctx) {
    await undoSettings(ctx.openclaw, ctx.restore, RECORD);
  },
};

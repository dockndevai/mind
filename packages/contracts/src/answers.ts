import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { NOTIFY_MODES } from './notify.js';
import { DEFAULT_PERSONA_MODEL } from './versions.js';

/** A lowercase slug that names an OpenClaw agent. Built only by `toPersonaId` or the schema. */
export type PersonaId = string & { readonly __brand: 'PersonaId' };

const RESERVED_IDS = new Set(['main', 'default']);
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export function toPersonaId(name: string): PersonaId {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return slug as PersonaId;
}

const personaIdSchema = z
  .string()
  .regex(SLUG, 'must be 1 to 32 lowercase letters, digits or hyphens')
  .refine((id) => !RESERVED_IDS.has(id), 'is reserved')
  .transform((id) => id as PersonaId);

const profileSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'must be a plain profile name');

const personaInputSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().trim().min(1, 'is required').max(60),
    role: z.string().trim().min(1, 'is required').max(200),
  })
  .strict()
  .transform((p, ctx) => {
    const id = personaIdSchema.safeParse(p.id ?? toPersonaId(p.name));
    if (!id.success) {
      for (const issue of id.error.issues) ctx.addIssue({ code: 'custom', path: ['id'], message: issue.message });
      return z.NEVER;
    }
    return { id: id.data, name: p.name, role: p.role };
  });

export const setupAnswersSchema = z
  .object({
    persona: personaInputSchema,
    mindHome: z.string().refine((p) => isAbsolute(p), 'must be an absolute path'),
    channel: z.enum(['telegram', 'whatsapp', 'none']),
    /** `claude-code` copies the MCP servers Claude Code has configured into OpenClaw for the persona. */
    mcp: z.enum(['claude-code', 'none']).default('none'),
    /** An Anthropic model ref. It is routed through Claude Code, so only Claude models work. */
    model: z
      .string()
      .regex(/^anthropic\/claude-[a-z0-9.-]+$/, 'must be an Anthropic model ref such as anthropic/claude-sonnet-5-5')
      .default(DEFAULT_PERSONA_MODEL),
    profile: profileSchema.optional(),
    /**
     * `chat` lets MIND message the user on their channel when a job needs them, something stalls or a job ends.
     * Unset means `chat` for WhatsApp and Telegram and `none` otherwise (`notifyMode`).
     */
    notify: z.enum(NOTIFY_MODES).optional(),
  })
  .strict();

export type SetupAnswers = z.output<typeof setupAnswersSchema>;

const SECRET_KEY = /token|secret|password|api[-_]?key/i;

function findSecretKey(value: unknown, path: string[] = []): string | null {
  if (typeof value !== 'object' || value === null) return null;
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) return [...path, key].join('.');
    const nested = findSecretKey(child, [...path, key]);
    if (nested) return nested;
  }
  return null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function describe(error: z.ZodError): string[] {
  return error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message));
}

/** The only entry point for untrusted answers (interactive or from a file). */
export function parseSetupAnswers(input: unknown): ParseResult<SetupAnswers> {
  const secret = findSecretKey(input);
  if (secret) {
    return {
      ok: false,
      errors: [
        `${secret}: secrets are never accepted in answers. Set MIND_TELEGRAM_TOKEN in the environment or enter the token when prompted.`,
      ],
    };
  }
  const r = setupAnswersSchema.safeParse(input);
  return r.success ? { ok: true, value: r.data } : { ok: false, errors: describe(r.error) };
}

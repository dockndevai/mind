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

const orchestratorFields = {
  id: z.string().optional(),
  name: z.string().trim().min(1, 'is required').max(60),
  role: z.string().trim().min(1, 'is required').max(200),
  /** An Anthropic model ref. It is routed through Claude Code, so only Claude models work. */
  model: z
    .string()
    .regex(/^anthropic\/claude-[a-z0-9.-]+$/, 'must be an Anthropic model ref such as anthropic/claude-sonnet-5-5')
    .default(DEFAULT_PERSONA_MODEL),
  /** The OpenClaw channel account this orchestrator answers on. WhatsApp and Microsoft Teams default to `default`, Telegram to the orchestrator's id. */
  account: z.string().regex(SLUG, 'must be a plain account id').optional(),
};

const withId = <T extends { id?: string | undefined; name: string }>(o: T, ctx: z.RefinementCtx) => {
  const id = personaIdSchema.safeParse(o.id ?? toPersonaId(o.name));
  if (!id.success) {
    for (const issue of id.error.issues) ctx.addIssue({ code: 'custom', path: ['id'], message: issue.message });
    return z.NEVER;
  }
  return { ...o, id: id.data };
};

export const CHANNELS = ['telegram', 'whatsapp', 'msteams', 'none'] as const;

/** One orchestrating agent: the one the user talks to for a role (Banner for general work, Bruce for issue triage). */
export const orchestratorSchema = z
  .object({ ...orchestratorFields, channel: z.enum(CHANNELS) })
  .strict()
  .transform(withId);
export type Orchestrator = z.output<typeof orchestratorSchema>;

const notifyModeSchema = z.preprocess((v) => (v === 'chat' ? 'orchestrator' : v), z.enum(NOTIFY_MODES));

/** The answers that belong to the whole MIND home, not to one orchestrator. */
const homeFields = {
  mindHome: z.string().refine((p) => isAbsolute(p), 'must be an absolute path'),
  /** `claude-code` copies the MCP servers Claude Code has configured into OpenClaw for the orchestrators. */
  mcp: z.enum(['claude-code', 'none']).default('none'),
  /** With `mcp: claude-code`, the names of the servers to copy. Unset copies all of them. */
  mcpOnly: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
  profile: profileSchema.optional(),
  /**
   * How MIND tells the user a job needs them, stalls or ends. `orchestrator` runs the starting orchestrator's own turn
   * with delivery, so the notice is in its voice and in its session; `direct` sends the text as it is; `none` stays quiet.
   * Unset means `orchestrator` when an orchestrator has a chat channel and `none` otherwise (`notifyMode`).
   * `chat`, the earlier name for sending directly, is read as `orchestrator`.
   */
  notify: notifyModeSchema.optional(),
  /**
   * Where notices go on the orchestrator's channel. Unset means the first entry of the channel's allowFrom in OpenClaw.
   * `allowlist:2` means its second entry, so no number is written here: for a user whose own phone is not the linked WhatsApp number.
   */
  notifyTarget: z.string().trim().min(1).max(100).optional(),
};

/** Drops answers MIND no longer asks for, so files that still hold one are read. `openhands`: ADR-0022. */
const dropRetired = (input: unknown): unknown => {
  if (typeof input !== 'object' || input === null || !('openhands' in input)) return input;
  return Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'openhands'));
};

export const homeAnswersSchema = z.preprocess(dropRetired, z.object(homeFields).strict());
export type HomeAnswers = z.output<typeof homeAnswersSchema>;

const orchestratorList = z
  .array(orchestratorSchema)
  .min(1, 'needs at least one orchestrator')
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((o, i) => {
      if (seen.has(o.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `"${o.id}" is used twice` });
      seen.add(o.id);
    });
  });

/** Accepts the earlier single-persona answers (`persona`, `channel`, `model` at the top) and returns `orchestrators`. */
const legacyPersonaToOrchestrators = (input: unknown): unknown => {
  if (typeof input !== 'object' || input === null || !('persona' in input)) return input;
  const { persona, channel, model, ...rest } = input as Record<string, unknown>;
  const p = persona as Record<string, unknown> | null;
  return { ...rest, orchestrators: [{ ...(typeof p === 'object' && p !== null ? p : {}), channel, ...(model === undefined ? {} : { model }) }] };
};

export const setupAnswersSchema = z.preprocess(
  (input) => legacyPersonaToOrchestrators(dropRetired(input)),
  z.object({ ...homeFields, orchestrators: orchestratorList }).strict(),
);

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

function refuseSecrets(input: unknown): string[] | null {
  const secret = findSecretKey(input);
  return secret
    ? [`${secret}: secrets are never accepted in answers. Set MIND_TELEGRAM_TOKEN in the environment or enter the token when prompted.`]
    : null;
}

/** The only entry point for untrusted answers (interactive or from a file). */
export function parseSetupAnswers(input: unknown): ParseResult<SetupAnswers> {
  const secrets = refuseSecrets(input);
  if (secrets) return { ok: false, errors: secrets };
  const r = setupAnswersSchema.safeParse(input);
  return r.success ? { ok: true, value: r.data } : { ok: false, errors: describe(r.error) };
}

/** `mind orchestrator add --answers <file>`: one orchestrator, channel included. */
export function parseOrchestratorAnswers(input: unknown): ParseResult<Orchestrator> {
  const secrets = refuseSecrets(input);
  if (secrets) return { ok: false, errors: secrets };
  const r = orchestratorSchema.safeParse(input);
  return r.success ? { ok: true, value: r.data } : { ok: false, errors: describe(r.error) };
}

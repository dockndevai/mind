import { z } from 'zod';

/** What one `openclaw agent --json` turn gave back, reduced to what the scorer needs. */
export interface Turn {
  /** Tools the agent really called, `mcp__openclaw__` prefix removed. */
  realCalls: string[];
  /** Tools the agent said it would call, from `WOULD_CALL <tool> <json args>` lines. */
  wouldCalls: Array<{ tool: string; args: string }>;
  /** The reply, every payload joined. */
  text: string;
  failures: number;
  tokens: number | undefined;
  costUsd: number | undefined;
}

const usageSchema = z.looseObject({ input: z.number().optional(), output: z.number().optional(), cacheRead: z.number().optional(), cacheWrite: z.number().optional() });
const turnSchema = z.looseObject({
  payloads: z.array(z.looseObject({ text: z.string().nullish() })),
  meta: z
    .looseObject({
      toolSummary: z.looseObject({ tools: z.array(z.string()).default([]), failures: z.number().default(0) }).default({ tools: [], failures: 0 }),
      agentMeta: z.looseObject({ costUsd: z.number().optional(), diagnosticUsage: usageSchema.optional(), usage: usageSchema.optional() }).optional(),
    })
    .default({ toolSummary: { tools: [], failures: 0 } }),
});

/** `openclaw agent --json` wraps the turn as `{ runId, status, result: { payloads, meta } }`. A bare turn is accepted too. */
const envelopeSchema = z.union([z.looseObject({ result: turnSchema }).transform((e) => e.result), turnSchema]);

const tokensOf = (u: z.infer<typeof usageSchema> | undefined): number | undefined =>
  u === undefined ? undefined : (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);

const WOULD_CALL = /^[ \t>*-]*WOULD_CALL[ \t]+([A-Za-z0-9_.:-]+)[ \t]*(.*)$/gm;

export const toolName = (raw: string): string => raw.replace(/^mcp__openclaw__/, '');

/** `WOULD_CALL <tool> <json args>` lines in a reply. A tool named twice counts once per line. */
export function wouldCallsIn(text: string): Array<{ tool: string; args: string }> {
  return [...text.matchAll(WOULD_CALL)].map((m) => ({ tool: toolName(m[1] ?? ''), args: (m[2] ?? '').trim() }));
}

/** Throws when stdout holds no JSON turn. Log lines before the JSON are skipped. */
export function parseTurn(stdout: string): Turn {
  const lines = stdout.split('\n');
  let json: unknown;
  for (let i = 0; i < lines.length && json === undefined; i++) {
    if (!/^\{/.test(lines[i] ?? '')) continue;
    try {
      json = JSON.parse(lines.slice(i).join('\n'));
    } catch {
      // a log line that merely starts with a brace
    }
  }
  if (json === undefined) throw new Error(`no JSON turn in the output: ${stdout.slice(0, 200)}`);
  const parsed = envelopeSchema.safeParse(json);
  // Never read a turn of another shape as an empty reply: that scores every case as failed, or a refusal as passed.
  if (!parsed.success) throw new Error(`the JSON turn has no payloads where expected: ${JSON.stringify(json).slice(0, 200)}`);
  const turn = parsed.data;
  const text = turn.payloads.map((p) => p.text ?? '').join('\n');
  const agentMeta = turn.meta.agentMeta;
  return {
    realCalls: turn.meta.toolSummary.tools.map(toolName),
    wouldCalls: wouldCallsIn(text),
    text,
    failures: turn.meta.toolSummary.failures,
    tokens: tokensOf(agentMeta?.diagnosticUsage ?? agentMeta?.usage),
    costUsd: agentMeta?.costUsd,
  };
}

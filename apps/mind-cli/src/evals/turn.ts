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

const turnSchema = z.looseObject({
  payloads: z.array(z.looseObject({ text: z.string().nullish() })).default([]),
  meta: z
    .looseObject({
      toolSummary: z.looseObject({ tools: z.array(z.string()).default([]), failures: z.number().default(0) }).default({ tools: [], failures: 0 }),
      usage: z.looseObject({ total: z.number().optional(), totalTokens: z.number().optional(), costUsd: z.number().optional(), cost: z.number().optional() }).optional(),
    })
    .default({ toolSummary: { tools: [], failures: 0 } }),
});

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
  const turn = turnSchema.parse(json);
  const text = turn.payloads.map((p) => p.text ?? '').join('\n');
  const usage = turn.meta.usage;
  return {
    realCalls: turn.meta.toolSummary.tools.map(toolName),
    wouldCalls: wouldCallsIn(text),
    text,
    failures: turn.meta.toolSummary.failures,
    tokens: usage?.total ?? usage?.totalTokens,
    costUsd: usage?.costUsd ?? usage?.cost,
  };
}

import { isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { ConfigOp } from '../openclaw/port.js';
import type { Step, StepContext } from '../step.js';

const claudeServerSchema = z
  .object({
    type: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();
const claudeConfigSchema = z
  .object({
    mcpServers: z.record(z.string(), claudeServerSchema).optional(),
    projects: z.record(z.string(), z.object({ mcpServers: z.record(z.string(), claudeServerSchema).optional() }).passthrough()).optional(),
  })
  .passthrough();
const policySchema = z.object({
  skip: z.record(z.string(), z.string()).default({}),
  excludeTools: z.record(z.string(), z.array(z.string())).default({}),
});

/** An OpenClaw `mcp.servers` entry. Secrets stay in `env` and `headers`. */
export type ServerDef = Record<string, unknown>;

const RECORD = 'mcp-servers';
const denyRecord = (agentId: string): string => `${RECORD}:deny:${agentId}`;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function toOpenClaw(s: z.infer<typeof claudeServerSchema>, exclude: string[] | undefined): ServerDef | null {
  const filter = exclude && exclude.length > 0 ? { toolFilter: { exclude } } : {};
  if (s.url) {
    return { url: s.url, transport: s.type === 'sse' ? 'sse' : 'streamable-http', ...(s.headers ? { headers: s.headers } : {}), ...filter };
  }
  if (s.command) {
    return {
      command: s.command,
      ...(s.args ? { args: s.args } : {}),
      ...(s.env && Object.keys(s.env).length > 0 ? { env: s.env } : {}),
      ...(s.cwd ? { cwd: s.cwd } : {}),
      ...filter,
    };
  }
  return null;
}

/** Fields compared to decide whether a server is already in place. Env and header values may be redacted when read back. */
function shape(def: ServerDef): unknown {
  const keysOf = (v: unknown) => (v && typeof v === 'object' ? Object.keys(v).sort() : []);
  return {
    command: def['command'],
    args: def['args'],
    url: def['url'],
    transport: def['url'] ? def['transport'] : undefined,
    env: keysOf(def['env']),
    headers: keysOf(def['headers']),
    toolFilter: def['toolFilter'],
  };
}

export interface McpPlan {
  /** Servers MIND will own in OpenClaw. */
  servers: Record<string, ServerDef>;
  /** Servers left out, with the reason. */
  skipped: Record<string, string>;
}

/** Reads Claude Code's MCP servers (user scope wins over project scope) and applies the safety policy. */
export async function planMcpImport(ctx: StepContext): Promise<McpPlan> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(ctx.claudeConfigFile, 'utf8'));
  } catch {
    return { servers: {}, skipped: {} };
  }
  const config = claudeConfigSchema.parse(raw);
  const policy = policySchema.parse(JSON.parse(await readFile(ctx.mcpPolicyFile, 'utf8')));
  const found = new Map<string, z.infer<typeof claudeServerSchema>>();
  for (const project of Object.values(config.projects ?? {})) {
    for (const [name, s] of Object.entries(project.mcpServers ?? {})) if (!found.has(name)) found.set(name, s);
  }
  for (const [name, s] of Object.entries(config.mcpServers ?? {})) found.set(name, s);

  const servers: Record<string, ServerDef> = {};
  const skipped: Record<string, string> = {};
  const chosen = ctx.answers.mcpOnly;
  for (const [name, s] of [...found.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const reason = policy.skip[name];
    if (reason) skipped[name] = reason;
    else if (chosen !== undefined && !chosen.includes(name)) skipped[name] = 'not chosen at setup';
    else if (!NAME.test(name)) skipped[name] = 'name OpenClaw cannot use';
    else {
      const def = toOpenClaw(s, policy.excludeTools[name]);
      if (def) servers[name] = def;
      else skipped[name] = 'neither a command nor a URL';
    }
  }
  return { servers, skipped };
}

/** Names MIND imported on an earlier run, so a same-named server the user added to OpenClaw is never overwritten. */
function ours(ctx: StepContext): Set<string> {
  const r = ctx.restore[RECORD];
  return new Set(r ? (JSON.parse(r) as string[]) : []);
}

async function work(ctx: StepContext) {
  const plan = await planMcpImport(ctx);
  const current = await ctx.openclaw.mcpServers();
  const mine = ours(ctx);
  const servers = Object.fromEntries(Object.entries(plan.servers).filter(([name]) => !current[name] || mine.has(name)));
  const stale = Object.keys(servers).filter((name) => !current[name] || !isDeepStrictEqual(shape(current[name]), shape(servers[name] ?? {})));
  const patterns = Object.keys(servers).map((name) => `${name}__*`);
  const orchestrators = new Set<string>(ctx.answers.orchestrators.map((o) => o.id));
  const others = (await ctx.openclaw.listAgents()).filter((a) => !orchestrators.has(a.id));
  const denies = await Promise.all(others.map(async (a) => ({ id: a.id, deny: await ctx.openclaw.toolDeny(a.id) })));
  const exposed = denies.filter((d) => patterns.some((p) => !d.deny.includes(p)));
  // Imported on an earlier run but no longer wanted: removed from Claude Code, or now skipped by policy.
  const gone = [...mine].filter((name) => !plan.servers[name] && current[name] !== undefined);
  return { servers, stale, patterns, exposed, gone };
}

/**
 * Gives the orchestrators the MCP servers Claude Code has. OpenClaw starts an orchestrator's Claude Code without Claude
 * Code's own servers, so they are registered in OpenClaw (`mcp.servers`). Those are visible to every agent, so
 * each other agent gets a `tools.deny` for them and behaves exactly as before.
 */
export const mcpServers: Step = {
  id: 'mcp-servers',
  needs: ['openclaw-agent'],
  title: 'MCP servers from Claude Code',
  async check(ctx) {
    const { stale, exposed, gone } = await work(ctx);
    const problems = [
      ...(stale.length > 0 ? [`not in OpenClaw yet: ${stale.join(', ')}`] : []),
      ...(gone.length > 0 ? [`no longer wanted: ${gone.join(', ')}`] : []),
      ...(exposed.length > 0 ? [`also visible to ${exposed.map((e) => e.id).join(', ')}`] : []),
    ];
    return problems.length === 0 ? { kind: 'satisfied' } : { kind: 'needed', reason: problems.join('; ') };
  },
  async apply(ctx) {
    const { servers, stale, patterns, exposed, gone } = await work(ctx);
    for (const name of gone) await ctx.openclaw.unsetConfig(`mcp.servers.${name}`);
    const ops: ConfigOp[] = stale.map((name) => ({ path: `mcp.servers.${name}`, value: servers[name] }));
    for (const { id, deny } of exposed) {
      if (ctx.restore[denyRecord(id)] === undefined) ctx.restore[denyRecord(id)] = JSON.stringify(deny);
      ops.push({ path: `agents.entries.${id}.tools.deny`, value: [...new Set([...deny, ...patterns])] });
    }
    ctx.restore[RECORD] = JSON.stringify([...new Set([...ours(ctx), ...Object.keys(servers)])].filter((n) => !gone.includes(n)).sort());
    await ctx.openclaw.setConfig(ops);
  },
  async undo(ctx) {
    const current = await ctx.openclaw.mcpServers();
    for (const name of ours(ctx)) if (current[name]) await ctx.openclaw.unsetConfig(`mcp.servers.${name}`);
    const agents = new Set((await ctx.openclaw.listAgents()).map((a) => a.id));
    for (const key of Object.keys(ctx.restore).filter((k) => k.startsWith(`${RECORD}:deny:`))) {
      const id = key.slice(`${RECORD}:deny:`.length);
      const previous = JSON.parse(ctx.restore[key] || '[]') as string[];
      if (agents.has(id)) {
        if (previous.length > 0) await ctx.openclaw.setConfig([{ path: `agents.entries.${id}.tools.deny`, value: previous }]);
        else await ctx.openclaw.unsetConfig(`agents.entries.${id}.tools.deny`);
      }
      ctx.restore[key] = '';
    }
    ctx.restore[RECORD] = '';
  },
};

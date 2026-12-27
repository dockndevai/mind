import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentInfo, AgentModel, Binding, ChannelStatus, ConfigOp, ExecPolicy, OpenClaw, PluginInfo, SessionInfo } from '../src/openclaw/port.js';

export type FakePlugin = PluginInfo;

/** Config paths the fake keeps as plain values, read back with `getConfig`. */
const SETTING_PATHS = /^(models\.providers\.anthropic\.models|agents\.defaults\.subagents|agents\.entries\.[^.]+\.(models|modelPolicy|subagents|memory|bootstrapMaxChars)|session\.resetByChannel|tools\.web\.search|tools\.media|tts|tts\.providers\.[^.]+|hooks\.(enabled|token|allowedAgentIds|allowRequestSessionKey)|commands\.ownerAllowFrom|messages\.(ackReaction|ackReactionScope|statusReactions\.enabled))$/;

/** In-memory OpenClaw. `mutations` records every call that changes state. */
export class FakeOpenClaw implements OpenClaw {
  installed: string | null;
  running = false;
  agents = new Map<string, AgentInfo>([['main', { id: 'main', name: undefined, workspace: '/fake/main' }]]);
  exec = new Map<string, { security: string; ask: string }>();
  allow = new Map<string, Set<string>>();
  models = new Map<string, AgentModel>();
  chat = new Map<string, string[]>();
  mcp: Record<string, Record<string, unknown>> = {};
  deny = new Map<string, string[]>();
  allowTools = new Map<string, { allow?: string[]; alsoAllow?: string[] }>();
  bound: Array<Binding & { agentId: string }> = [];
  plugins = new Map<string, FakePlugin>();
  /** Values at the paths in `SETTING_PATHS`. */
  config = new Map<string, unknown>();
  telegramAccounts = new Set<string>();
  tokens: string[] = [];
  mutations: string[] = [];
  sessions: SessionInfo[] = [];

  constructor(version: string | null = '2026.11.13') {
    this.installed = version;
    // Bundled with OpenClaw and off until enabled, like the real install.
    for (const id of ['active-memory', 'memory-wiki']) {
      this.plugins.set(id, { id, version: undefined, enabled: false, config: undefined, health: { loaded: false, declaredTools: [], registeredTools: [], errors: [] } });
    }
  }

  private mutate(call: string): void {
    this.mutations.push(call);
  }

  async version() {
    return this.installed;
  }
  async gatewayRunning() {
    return this.running;
  }
  async listAgents() {
    return [...this.agents.values()];
  }
  async listSessions() {
    return this.sessions;
  }
  async addAgent(id: string, workspace: string) {
    this.mutate(`addAgent ${id}`);
    this.agents.set(id, { id, name: id, workspace });
  }
  async setAgentName(id: string, name: string) {
    this.mutate(`setAgentName ${id}`);
    const a = this.agents.get(id);
    if (a) a.name = name;
  }
  /** Like the real CLI, deleting an agent trashes its workspace. */
  async deleteAgent(id: string) {
    this.mutate(`deleteAgent ${id}`);
    const a = this.agents.get(id);
    if (a) await rm(a.workspace, { recursive: true, force: true });
    this.agents.delete(id);
    this.allow.delete(id);
    this.exec.delete(id);
    this.models.delete(id);
    this.deny.delete(id);
    this.allowTools.delete(id);
    this.bound = this.bound.filter((b) => b.agentId !== id);
  }
  async agentModel(id: string) {
    if (!this.agents.has(id)) return null;
    return this.models.get(id) ?? { model: undefined, runtime: undefined };
  }
  async routeAgentThroughClaudeCode(id: string, model: string) {
    this.mutate(`routeAgentThroughClaudeCode ${id}`);
    this.models.set(id, { model, runtime: 'claude-cli' });
  }
  async clearAgentModel(id: string) {
    this.mutate(`clearAgentModel ${id}`);
    this.models.delete(id);
  }
  async execPolicy(agentId: string): Promise<ExecPolicy | null> {
    if (!this.agents.has(agentId)) return null;
    const e = this.exec.get(agentId);
    return { security: e?.security ?? 'full', ask: e?.ask ?? 'off', askFallback: 'deny' };
  }
  async setAgentExec(agentId: string, policy: { security: 'allowlist'; ask: 'on-miss' }) {
    this.mutate(`setAgentExec ${agentId}`);
    this.exec.set(agentId, policy);
  }
  async clearAgentExec(agentId: string) {
    this.mutate(`clearAgentExec ${agentId}`);
    this.exec.delete(agentId);
  }
  async allowlist(agentId: string) {
    return [...(this.allow.get(agentId) ?? [])];
  }
  async allowCommand(agentId: string, pattern: string) {
    this.mutate(`allowCommand ${agentId}`);
    this.allow.set(agentId, (this.allow.get(agentId) ?? new Set()).add(pattern));
  }
  async disallowCommand(agentId: string, pattern: string) {
    this.mutate(`disallowCommand ${agentId}`);
    this.allow.get(agentId)?.delete(pattern);
  }
  async bindings(agentId: string) {
    return this.bound.filter((b) => b.agentId === agentId);
  }
  async allBindings() {
    return this.bound.map((b) => ({ ...b }));
  }
  /** What `channels status` reports per channel. A channel with no entry is not listed. */
  channelStates = new Map<string, ChannelStatus>();
  async channelStatus(channel: string) {
    return this.channelStates.get(channel) ?? null;
  }
  async chatAccounts(channel: string) {
    return this.chat.get(channel) ?? [];
  }
  /** `<channel>:<account>` or `<channel>` to the allowlist's first address, like the real config. */
  owners = new Map<string, string>();
  /** `<channel>` to the allowlist's later entries. */
  otherOwners = new Map<string, string[]>();
  async chatOwner(channel: string, accountId: string, position = 1) {
    if (position > 1) return this.otherOwners.get(channel)?.[position - 2];
    return this.owners.get(`${channel}:${accountId}`) ?? this.owners.get(channel);
  }
  async mcpServers() {
    return structuredClone(this.mcp);
  }
  async toolDeny(agentId: string) {
    return [...(this.deny.get(agentId) ?? [])];
  }
  async toolAllow(agentId: string) {
    const t = this.allowTools.get(agentId) ?? {};
    return { allow: t.allow ? [...t.allow] : undefined, alsoAllow: t.alsoAllow ? [...t.alsoAllow] : undefined };
  }
  async getConfig(path: string) {
    const plugin = /^plugins\.entries\.([^.]+)\.(config|enabled)$/.exec(path);
    if (plugin?.[1] && plugin[2]) {
      const p = this.plugins.get(plugin[1]);
      return p === undefined ? undefined : structuredClone(plugin[2] === 'config' ? p.config : p.enabled);
    }
    return structuredClone(this.config.get(path));
  }
  async setConfig(ops: ConfigOp[]) {
    for (const { path, value } of ops) {
      this.mutate(`setConfig ${path}`);
      const server = /^mcp\.servers\.(.+)$/.exec(path);
      const deny = /^agents\.entries\.(.+)\.tools\.deny$/.exec(path);
      const allow = /^agents\.entries\.(.+)\.tools\.(allow|alsoAllow)$/.exec(path);
      const plugin = /^plugins\.entries\.([^.]+)\.(config|enabled)$/.exec(path);
      if (allow?.[1] && allow[2]) this.allowTools.set(allow[1], { ...this.allowTools.get(allow[1]), [allow[2]]: [...(value as string[])] });
      else if (server?.[1]) this.mcp[server[1]] = structuredClone(value) as Record<string, unknown>;
      else if (deny?.[1]) this.deny.set(deny[1], [...(value as string[])]);
      else if (plugin?.[1] && plugin[2]) {
        const p = this.plugins.get(plugin[1]);
        if (!p) throw new Error(`fake openclaw: no plugin ${plugin[1]}`);
        if (plugin[2] === 'config') p.config = structuredClone(value) as Record<string, unknown>;
        else p.enabled = value === true;
      } else if (SETTING_PATHS.test(path)) this.config.set(path, structuredClone(value));
      else throw new Error(`fake openclaw: unsupported config path ${path}`);
    }
  }
  async unsetConfig(path: string) {
    this.mutate(`unsetConfig ${path}`);
    const server = /^mcp\.servers\.(.+)$/.exec(path);
    const deny = /^agents\.entries\.(.+)\.tools\.deny$/.exec(path);
    const allow = /^agents\.entries\.(.+)\.tools\.(allow|alsoAllow)$/.exec(path);
    const plugin = /^plugins\.entries\.([^.]+)\.config$/.exec(path);
    if (plugin?.[1]) {
      const p = this.plugins.get(plugin[1]);
      if (p) p.config = undefined;
    } else if (SETTING_PATHS.test(path)) this.config.delete(path);
    else if (allow?.[1] && allow[2]) {
      const t = { ...this.allowTools.get(allow[1]) };
      delete t[allow[2] as 'allow' | 'alsoAllow'];
      this.allowTools.set(allow[1], t);
    } else if (server?.[1]) delete this.mcp[server[1]];
    else if (deny?.[1]) this.deny.delete(deny[1]);
    else throw new Error(`fake openclaw: unsupported config path ${path}`);
  }
  async addTelegramAccount(input: { accountId: string; agentId: string; token: string }) {
    this.mutate(`addTelegramAccount ${input.accountId}`);
    this.tokens.push(input.token);
    this.telegramAccounts.add(input.accountId);
  }
  async removeTelegramAccount(accountId: string) {
    this.mutate(`removeTelegramAccount ${accountId}`);
    this.telegramAccounts.delete(accountId);
  }
  async bind(agentId: string, channel: string, accountId: string) {
    this.mutate(`bind ${agentId}`);
    this.bound.push({ agentId, channel, accountId });
  }
  async unbind(agentId: string, channel: string, accountId: string) {
    this.mutate(`unbind ${agentId}`);
    this.bound = this.bound.filter((b) => !(b.agentId === agentId && b.channel === channel && b.accountId === accountId));
  }

  /**
   * Plugins `plugins inspect` reports as enabled while their config holds no `enabled: true`, as the real CLI does for a
   * bundled plugin another enabled plugin pulls in. `plugins doctor` still counts such a plugin as disabled.
   */
  pulledIn = new Set<string>();
  async plugin(id: string) {
    const p = this.plugins.get(id);
    return p ? { ...structuredClone(p), enabled: p.enabled || this.pulledIn.has(id) } : null;
  }
  /** Like the real CLI: replaces an install of the same id, and leaves a plugin that needs config disabled and unconfigured. */
  async installPlugin(dir: string) {
    const manifest = JSON.parse(await readFile(join(dir, 'openclaw.plugin.json'), 'utf8')) as {
      id: string;
      contracts?: { tools?: string[] };
      configSchema?: { required?: string[] };
    };
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { version: string };
    this.mutate(`installPlugin ${manifest.id}`);
    const tools = manifest.contracts?.tools ?? [];
    const previous = this.plugins.get(manifest.id);
    const needsConfig = (manifest.configSchema?.required ?? []).length > 0;
    this.plugins.set(manifest.id, {
      id: manifest.id,
      version: pkg.version,
      enabled: previous ? previous.enabled : !needsConfig,
      config: previous?.config,
      health: { loaded: true, declaredTools: tools, registeredTools: tools, errors: [] },
    });
  }
  async setPluginConfig(id: string, config: Record<string, unknown>) {
    this.mutate(`setPluginConfig ${id}`);
    const p = this.plugins.get(id);
    if (!p) throw new Error(`fake openclaw: no plugin ${id}`);
    p.config = structuredClone(config);
  }
  async enablePlugin(id: string) {
    this.mutate(`enablePlugin ${id}`);
    const p = this.plugins.get(id);
    if (!p) throw new Error(`fake openclaw: no plugin ${id}`);
    p.enabled = true;
  }
  async installPackage(spec: string) {
    this.mutate(`installPackage ${spec}`);
    // The real plugin id drops the package's `-plugin` suffix: `@openclaw/parallel-plugin` installs `parallel`.
    const id = (spec.split('/').pop() ?? spec).replace(/-plugin$/, '');
    this.plugins.set(id, { id, version: undefined, enabled: true, config: undefined, health: { loaded: true, declaredTools: [], registeredTools: [], errors: [] } });
  }
  async uninstallPlugin(id: string) {
    this.mutate(`uninstallPlugin ${id}`);
    this.plugins.delete(id);
  }
}

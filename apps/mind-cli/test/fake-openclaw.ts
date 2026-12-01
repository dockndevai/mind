import { rm } from 'node:fs/promises';
import type { AgentInfo, AgentModel, Binding, ExecPolicy, OpenClaw, SessionInfo } from '../src/openclaw/port.js';

/** In-memory OpenClaw. `mutations` records every call that changes state. */
export class FakeOpenClaw implements OpenClaw {
  installed: string | null;
  running = false;
  agents = new Map<string, AgentInfo>([['main', { id: 'main', name: undefined, workspace: '/fake/main' }]]);
  exec = new Map<string, { security: string; ask: string }>();
  allow = new Map<string, Set<string>>();
  models = new Map<string, AgentModel>();
  bound: Array<Binding & { agentId: string }> = [];
  telegramAccounts = new Set<string>();
  tokens: string[] = [];
  mutations: string[] = [];
  sessions: SessionInfo[] = [];

  constructor(version: string | null = '2026.11.13') {
    this.installed = version;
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
}

/**
 * Everything MIND does to OpenClaw goes through this interface (ADR-0001, ADR-0010).
 * Steps depend on it. Tests use a fake. The real one spawns the `openclaw` CLI.
 */
export interface AgentInfo {
  id: string;
  /** Display name from the agent's identity. */
  name: string | undefined;
  workspace: string;
}

/** The effective exec policy OpenClaw reports for one agent. */
export interface ExecPolicy {
  security: string;
  ask: string;
  askFallback: string;
}

/** The model an agent is pinned to and the runtime that model is set to use for that agent. */
export interface AgentModel {
  model: string | undefined;
  runtime: string | undefined;
}

export interface Binding {
  channel: string;
  accountId: string | undefined;
}

/** One `openclaw config set --batch-file` operation. Values may hold secrets, so they never go on a command line. */
export interface ConfigOp {
  path: string;
  value: unknown;
}

/** One conversation session OpenClaw stores for an agent. `status` is "running" while a run is in flight. */
export interface SessionInfo {
  key: string;
  agentId: string;
  status: string | undefined;
  /** Epoch milliseconds of the session's last update. */
  updatedAt: number;
}

export interface OpenClaw {
  /** The installed version, or null when the `openclaw` command is not found. */
  version(): Promise<string | null>;
  gatewayRunning(): Promise<boolean>;

  listAgents(): Promise<AgentInfo[]>;
  /** Read-only. Sessions of every agent updated within the last `activeMinutes`. */
  listSessions(activeMinutes: number): Promise<SessionInfo[]>;
  addAgent(id: string, workspace: string): Promise<void>;
  setAgentName(id: string, name: string): Promise<void>;
  deleteAgent(id: string): Promise<void>;

  /** null when OpenClaw does not know the agent. */
  agentModel(id: string): Promise<AgentModel | null>;
  /** Pins this agent to `model` and runs that model through the Claude Code CLI. Other agents are untouched. */
  routeAgentThroughClaudeCode(id: string, model: string): Promise<void>;
  clearAgentModel(id: string, model: string): Promise<void>;

  /** null when OpenClaw does not know the agent. */
  execPolicy(agentId: string): Promise<ExecPolicy | null>;
  /** Scoped to one agent. Never touches the host-wide policy. */
  setAgentExec(agentId: string, policy: { security: 'allowlist'; ask: 'on-miss' }): Promise<void>;
  clearAgentExec(agentId: string): Promise<void>;
  allowlist(agentId: string): Promise<string[]>;
  allowCommand(agentId: string, pattern: string): Promise<void>;
  disallowCommand(agentId: string, pattern: string): Promise<void>;

  bindings(agentId: string): Promise<Binding[]>;
  /** Every routing binding, with the agent that owns it. */
  allBindings(): Promise<Array<Binding & { agentId: string }>>;
  /** Account ids configured for a chat channel, for example `['default']` for a linked WhatsApp. */
  chatAccounts(channel: string): Promise<string[]>;

  /** OpenClaw-managed MCP servers (`mcp.servers`). Env and header values may come back redacted. */
  mcpServers(): Promise<Record<string, Record<string, unknown>>>;
  /** `agents.entries.<id>.tools.deny`, or [] when unset. */
  toolDeny(agentId: string): Promise<string[]>;
  /** Applies all operations in one write, through a private temporary file. */
  setConfig(ops: ConfigOp[]): Promise<void>;
  unsetConfig(path: string): Promise<void>;
  /** The token goes straight to OpenClaw's credential store and is never logged. */
  addTelegramAccount(input: { accountId: string; agentId: string; token: string }): Promise<void>;
  removeTelegramAccount(accountId: string): Promise<void>;
  bind(agentId: string, channel: string, accountId: string): Promise<void>;
  unbind(agentId: string, channel: string, accountId: string): Promise<void>;
}

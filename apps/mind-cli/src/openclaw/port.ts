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

/** What loading a plugin in OpenClaw showed. `errors` is empty when the plugin loaded cleanly. */
export interface PluginHealth {
  loaded: boolean;
  /** Tool names the manifest declares (`contracts.tools`). */
  declaredTools: string[];
  /** Tool names the plugin actually registered when loaded. */
  registeredTools: string[];
  errors: string[];
}

/** What OpenClaw knows about one installed plugin. */
export interface PluginInfo {
  id: string;
  /** Installed package version, from the plugin's package.json. */
  version: string | undefined;
  enabled: boolean;
  /** The plugin's own settings, `plugins.entries.<id>.config`. */
  config: Record<string, unknown> | undefined;
  /** Loading the plugin, the way the Gateway would. A disabled plugin does not load. */
  health: PluginHealth;
}

/** How one chat channel is doing in the running Gateway (`channels status`). */
export interface ChannelStatus {
  configured: boolean;
  linked: boolean;
  running: boolean;
  connected: boolean;
  /** OpenClaw's health word for it, such as `healthy`. */
  health: string | undefined;
  /** The channel's last error, as one line. */
  lastError: string | undefined;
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
  /**
   * Who the user is on a chat channel: the first address in the channel's allowlist, for the account and then for
   * the channel as a whole. For WhatsApp that is the linked number, for Telegram the user's id. undefined when
   * none is configured. `position` asks for a later entry, counted from 1. Read-only.
   */
  chatOwner(channel: string, accountId: string, position?: number): Promise<string | undefined>;
  /** Read-only. The channel's live status from the Gateway, or null when OpenClaw does not list the channel. Throws when the Gateway cannot be asked. */
  channelStatus(channel: string): Promise<ChannelStatus | null>;
  /** Account ids configured for a chat channel, for example `['default']` for a linked WhatsApp. */
  chatAccounts(channel: string): Promise<string[]>;

  /** OpenClaw-managed MCP servers (`mcp.servers`). Env and header values may come back redacted. */
  mcpServers(): Promise<Record<string, Record<string, unknown>>>;
  /** `agents.entries.<id>.tools.deny`, or [] when unset. */
  toolDeny(agentId: string): Promise<string[]>;
  /** `agents.entries.<id>.tools.allow` and `.alsoAllow`. OpenClaw rejects a scope that sets both. */
  toolAllow(agentId: string): Promise<{ allow: string[] | undefined; alsoAllow: string[] | undefined }>;
  /** Applies all operations in one write, through a private temporary file. */
  /** The value at a config path, or undefined when it is unset. */
  getConfig(path: string): Promise<unknown>;
  setConfig(ops: ConfigOp[]): Promise<void>;
  unsetConfig(path: string): Promise<void>;
  /** The token goes straight to OpenClaw's credential store and is never logged. */
  addTelegramAccount(input: { accountId: string; agentId: string; token: string }): Promise<void>;
  removeTelegramAccount(accountId: string): Promise<void>;
  bind(agentId: string, channel: string, accountId: string): Promise<void>;
  unbind(agentId: string, channel: string, accountId: string): Promise<void>;

  /** Loads the plugin to report on it. null when no plugin with this id is installed. */
  plugin(id: string): Promise<PluginInfo | null>;
  /**
   * Installs the plugin built in `dir` as a managed install. Replaces an install of the same id.
   * A plugin whose manifest requires config is left disabled until `setPluginConfig` and `enablePlugin`.
   */
  installPlugin(dir: string): Promise<void>;
  /** Installs a plugin published on npm, such as `@openclaw/msteams`. */
  installPackage(spec: string): Promise<void>;
  setPluginConfig(id: string, config: Record<string, unknown>): Promise<void>;
  enablePlugin(id: string): Promise<void>;
  /** Removes the install, its settings and its files. */
  uninstallPlugin(id: string): Promise<void>;
}

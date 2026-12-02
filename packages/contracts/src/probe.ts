/** What setup finds on the machine before it changes anything. One variant per finding. */
export type NodeProbe = { kind: 'ok'; version: string } | { kind: 'unsupported'; version: string };

export type OpenClawProbe =
  | { kind: 'missing' }
  | { kind: 'too-old'; version: string; minimum: string }
  | { kind: 'ok'; version: string };

export type ClaudeCodeProbe = { kind: 'not-installed' } | { kind: 'logged-out' } | { kind: 'logged-in' };

export type GatewayProbe = { kind: 'running' } | { kind: 'stopped' };

export type MindHomeProbe =
  | { kind: 'absent' }
  | { kind: 'unconfigured' }
  | { kind: 'configured'; orchestratorIds: string[] }
  | { kind: 'unreadable-config'; reason: string };

export interface MachineProbe {
  node: NodeProbe;
  openclaw: OpenClawProbe;
  claudeCode: ClaudeCodeProbe;
  gateway: GatewayProbe;
}

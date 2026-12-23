import type { AgentPhase, BudgetName, RunnerId } from '@openclaw-mind/contracts';
import type { ToolRules } from '@openclaw-mind/policy';

/**
 * What confines an agent's shell: where it may write besides its worktree and temp, which files in the job's
 * directory stay read-only to it, and which hosts it may reach. Paths are as the harness knows them; a runner resolves them.
 */
export interface SandboxPlan {
  allowWrite: string[];
  denyWrite: string[];
  /** Files a shell command cannot read, such as the user's stored passwords. */
  denyRead?: string[];
  allowedDomains: string[];
}

/** Everything a runner needs to start one agent. The assembled prompt is already on disk. */
export interface AgentRun {
  jobId: string;
  agentId: string;
  role: string;
  phase: AgentPhase;
  /** 1 for the first run of this agent, 2 after a retry. */
  attempt: number;
  /** Plan reviews finished so far. A stub reads it to vary its verdicts. */
  round: number;
  title: string;
  /** The MIND project the job belongs to. A run outside a job has none. */
  project?: string;
  /** The agent's worktree, its working directory. */
  cwd: string;
  jobDir: string;
  promptFile: string;
  logFile: string;
  pidFile: string;
  model: string;
  timeoutMs: number;
  maxBudgetUsd: number;
  /** What the agent may use, from the policy service. */
  scope: ToolRules;
  /** The agent's Claude Code session. `resume` continues the one a stopped run left instead of starting it. */
  session: { id: string; resume: boolean };
  /** For a resumed session: what to tell it, in place of the whole prompt. */
  continuation?: string;
  /** Absent runs the agent's shell unconfined. */
  sandbox?: SandboxPlan;
  /** Variables this agent gets on top of the runner's own, such as a PATH with the job's tools first. */
  env?: Record<string, string>;
  /** Files in the job directory the agent is expected to write. */
  deliverables: readonly string[];
}

/** A tool call a runner refused: the tool, and the command or file it was given. Empty when the call named neither. */
export interface Denial {
  tool: string;
  target: string;
}

export interface RunResult {
  /** Null when the process was stopped by a signal. */
  code: number | null;
  timedOut: boolean;
  /** The model the run actually used, as the runner saw it. Recorded in place of the one that was asked for. */
  model?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Conversation turns the run took. */
  turns?: number;
  /** The run stopped because it reached its own spending cap. */
  budget?: Extract<BudgetName, 'agent_cost'>;
  /** Tool calls the runner refused, for the audit trail. */
  denials?: Denial[];
}

export interface RunHandle {
  pid: number | undefined;
  done: Promise<RunResult>;
  /** Ask the agent to stop. `done` still resolves. */
  stop(): void;
}

/** How agents are run. ADR-0018 records why none goes through OpenClaw's ACP path: it cannot carry the guarantees a runner here must keep. ADR-0021 is how the OpenHands one keeps them. */
export interface AgentRunner {
  readonly id: RunnerId;
  start(run: AgentRun): Promise<RunHandle>;
}
/** The built-in runners are always there. An engine that needs its own install, such as OpenHands, is optional. */
export type RunnerRegistry = Record<'stub' | 'claude', AgentRunner> & Partial<Record<RunnerId, AgentRunner>>;

/** The runner a job asked for, or an error that says it is not set up on this machine. */
export function runnerFor(runners: RunnerRegistry, id: RunnerId): AgentRunner {
  const runner = runners[id];
  if (runner === undefined) throw new Error(`The ${id} runner is not set up on this machine.`);
  return runner;
}

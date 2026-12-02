import type { AgentPhase, RunnerId } from '@openclaw-mind/contracts';
import type { ToolRules } from '@openclaw-mind/policy';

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
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Tool calls the runner refused, for the audit trail. */
  denials?: Denial[];
}

export interface RunHandle {
  pid: number | undefined;
  done: Promise<RunResult>;
  /** Ask the agent to stop. `done` still resolves. */
  stop(): void;
}

/** How agents are run. ADR-0006 prefers an ACP bridge; a runner for it can be added beside these two. */
export interface AgentRunner {
  readonly id: RunnerId;
  start(run: AgentRun): Promise<RunHandle>;
}
export type RunnerRegistry = Record<RunnerId, AgentRunner>;

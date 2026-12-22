import type { ClaudeCodeProbe, Orchestrator, SetupAnswers, StepId } from '@openclaw-mind/contracts';
import type { MindExtension } from './extensions.js';
import type { OpenHandsInstaller } from './openhands.js';
import type { OpenClaw } from './openclaw/port.js';
import type { BuildRuntime } from './runtime.js';

export type StepState =
  | { kind: 'satisfied' }
  /** `fix` is what the user does if `apply` cannot repair it. Doctor shows it. */
  | { kind: 'needed'; reason: string; fix?: string }
  | { kind: 'blocked'; reason: string; fix: string };

/** What MIND applied for one orchestrator, and what it changed that belonged to someone else. Persisted in mind.config.json. */
export interface OrchestratorState {
  applied: Set<StepId>;
  restore: Record<string, string>;
}

export interface StepContext {
  answers: SetupAnswers;
  openclaw: OpenClaw;
  mindVersion: string;
  templatesDir: string;
  extensions: readonly MindExtension[];
  /** Makes the files of the runtime setup installs into MIND home. */
  buildRuntime: BuildRuntime;
  openHands: OpenHandsInstaller;
  /** Whether the Claude Code CLI is installed and logged in on this machine. */
  claudeCode: ClaudeCodeProbe;
  /** Only ever held in memory. Absent when the user has not supplied one. */
  telegramToken: string | undefined;
  /** Prints a line while steps run, so a step that takes minutes shows what it is doing. */
  progress?: (line: string) => void;
  /** Where Claude Code keeps its MCP server definitions (`~/.claude.json`). */
  claudeConfigFile: string;
  /** Which imported MCP servers are skipped or have tools hidden. */
  mcpPolicyFile: string;
  /** What a home-wide step changed that belonged to someone else, so `undo` can put it back. Persisted in mind.config.json. */
  restore: Record<string, string>;
  /** Home-wide steps MIND has applied, loaded from mind.config.json and extended during a run. */
  applied: Set<StepId>;
  /** The same two records for each orchestrator, by id. */
  orchestrators: Map<string, OrchestratorState>;
}

/**
 * The context an orchestrator's step sees. `restore` and `applied` are that orchestrator's own records, so a step
 * written for one persona works for each of several, and removing one never undoes what another needs.
 */
export interface OrchestratorContext extends StepContext {
  orchestrator: Orchestrator;
}

interface StepBase<C> {
  id: StepId;
  title: string;
  /** Steps whose result this one relies on. If one of them is blocked, this one is not attempted. */
  needs?: StepId[];
  check(ctx: C): Promise<StepState>;
  apply(ctx: C): Promise<void>;
  undo?(ctx: C): Promise<void>;
}

/** One unit of installation (ADR-0009) for the whole MIND home. `check` never changes anything. `apply` and `undo` are idempotent. */
export type Step = StepBase<StepContext>;
/** A unit of installation that runs once for each orchestrator. */
export type OrchestratorStep = StepBase<OrchestratorContext>;

/** A step as the runner sees it: bound to the context it runs in, with the records it keeps. */
export interface PlannedStep {
  /** Unique in a plan: the step id, and for an orchestrator's step `<id>@<orchestrator>`. */
  key: string;
  id: StepId;
  title: string;
  /** Keys of the planned steps this one relies on. */
  needs: string[];
  /** The orchestrator the step is for, or undefined for a home-wide step. */
  orchestrator: string | undefined;
  check(ctx: StepContext): Promise<StepState>;
  apply(ctx: StepContext): Promise<void>;
  undo?: (ctx: StepContext) => Promise<void>;
}

const appliedOf = (step: PlannedStep, ctx: StepContext): Set<StepId> =>
  (step.orchestrator === undefined ? ctx.applied : ctx.orchestrators.get(step.orchestrator)?.applied) ?? new Set<StepId>();

export type StepReport =
  | { id: StepId; title: string; result: 'satisfied' | 'applied' }
  | { id: StepId; title: string; result: 'blocked'; reason: string; fix: string }
  | { id: StepId; title: string; result: 'failed'; reason: string };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Check, apply when needed, check again. Stops at the first failure. A blocked step does not stop the rest. */
export async function runSteps(steps: PlannedStep[], ctx: StepContext): Promise<StepReport[]> {
  const reports: StepReport[] = [];
  const blocked = new Map<string, string>();
  for (const step of steps) {
    const { id, title, key } = step;
    const waitingOn = step.needs.find((n) => blocked.has(n));
    if (waitingOn) {
      const reason = `not attempted because "${blocked.get(waitingOn)}" is blocked`;
      blocked.set(key, title);
      reports.push({ id, title, result: 'blocked', reason, fix: 'Resolve the blocked step above, then run `mind setup` again.' });
      continue;
    }
    try {
      const before = await step.check(ctx);
      if (before.kind === 'satisfied') {
        reports.push({ id, title, result: 'satisfied' });
        continue;
      }
      if (before.kind === 'blocked') {
        blocked.set(key, title);
        reports.push({ id, title, result: 'blocked', reason: before.reason, fix: before.fix });
        continue;
      }
      ctx.progress?.(`  ... ${title}`);
      await step.apply(ctx);
      const after = await step.check(ctx);
      if (after.kind !== 'satisfied') {
        const why = after.kind === 'needed' ? after.reason : `${after.reason} (${after.fix})`;
        reports.push({ id, title, result: 'failed', reason: `still not satisfied after apply: ${why}` });
        return reports;
      }
      appliedOf(step, ctx).add(id);
      reports.push({ id, title, result: 'applied' });
    } catch (e) {
      reports.push({ id, title, result: 'failed', reason: message(e) });
      return reports;
    }
  }
  return reports;
}

export interface CheckReport {
  id: StepId;
  title: string;
  state: StepState;
}

/** Run every check and change nothing. */
export async function checkSteps(steps: PlannedStep[], ctx: StepContext): Promise<CheckReport[]> {
  const out: CheckReport[] = [];
  for (const { id, title, check } of steps) {
    try {
      out.push({ id, title, state: await check(ctx) });
    } catch (e) {
      out.push({ id, title, state: { kind: 'blocked', reason: message(e), fix: 'run `mind setup` again' } });
    }
  }
  return out;
}

export type UndoReport = { id: StepId; title: string; result: 'undone' | 'failed'; reason?: string };

/** Undo, in reverse order, the steps each record lists as applied. `onUndone` runs after each success. */
export async function undoSteps(steps: PlannedStep[], ctx: StepContext, onUndone: () => Promise<void>): Promise<UndoReport[]> {
  const out: UndoReport[] = [];
  for (const step of [...steps].reverse()) {
    const applied = appliedOf(step, ctx);
    if (!applied.has(step.id) || !step.undo) continue;
    try {
      await step.undo(ctx);
      applied.delete(step.id);
      await onUndone();
      out.push({ id: step.id, title: step.title, result: 'undone' });
    } catch (e) {
      out.push({ id: step.id, title: step.title, result: 'failed', reason: message(e) });
    }
  }
  return out;
}

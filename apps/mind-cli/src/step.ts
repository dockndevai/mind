import type { ClaudeCodeProbe, SetupAnswers, StepId } from '@openclaw-mind/contracts';
import type { MindExtension } from './extensions.js';
import type { OpenClaw } from './openclaw/port.js';

export type StepState =
  | { kind: 'satisfied' }
  /** `fix` is what the user does if `apply` cannot repair it. Doctor shows it. */
  | { kind: 'needed'; reason: string; fix?: string }
  | { kind: 'blocked'; reason: string; fix: string };

export interface StepContext {
  answers: SetupAnswers;
  openclaw: OpenClaw;
  mindVersion: string;
  templatesDir: string;
  extensions: readonly MindExtension[];
  allowlistFile: string;
  /** Whether the Claude Code CLI is installed and logged in on this machine. */
  claudeCode: ClaudeCodeProbe;
  /** Only ever held in memory. Absent when the user has not supplied one. */
  telegramToken: string | undefined;
  /** Where Claude Code keeps its MCP server definitions (`~/.claude.json`). */
  claudeConfigFile: string;
  /** Which imported MCP servers are skipped or have tools hidden. */
  mcpPolicyFile: string;
  /** What a step changed that belonged to someone else, so `undo` can put it back. Persisted in mind.config.json. */
  restore: Record<string, string>;
  /** Steps MIND has applied, loaded from mind.config.json and extended during a run. */
  applied: Set<StepId>;
}

/** One unit of installation (ADR-0009). `check` never changes anything. `apply` and `undo` are idempotent. */
export interface Step {
  id: StepId;
  title: string;
  /** Steps whose result this one relies on. If one of them is blocked, this one is not attempted. */
  needs?: StepId[];
  check(ctx: StepContext): Promise<StepState>;
  apply(ctx: StepContext): Promise<void>;
  undo?(ctx: StepContext): Promise<void>;
}

export type StepReport =
  | { id: StepId; title: string; result: 'satisfied' | 'applied' }
  | { id: StepId; title: string; result: 'blocked'; reason: string; fix: string }
  | { id: StepId; title: string; result: 'failed'; reason: string };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Check, apply when needed, check again. Stops at the first failure. A blocked step does not stop the rest. */
export async function runSteps(steps: Step[], ctx: StepContext): Promise<StepReport[]> {
  const reports: StepReport[] = [];
  const blocked = new Map<StepId, string>();
  for (const step of steps) {
    const { id, title } = step;
    const waitingOn = step.needs?.find((n) => blocked.has(n));
    if (waitingOn) {
      const reason = `not attempted because "${blocked.get(waitingOn)}" is blocked`;
      blocked.set(id, title);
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
        blocked.set(id, title);
        reports.push({ id, title, result: 'blocked', reason: before.reason, fix: before.fix });
        continue;
      }
      await step.apply(ctx);
      const after = await step.check(ctx);
      if (after.kind !== 'satisfied') {
        const why = after.kind === 'needed' ? after.reason : `${after.reason} (${after.fix})`;
        reports.push({ id, title, result: 'failed', reason: `still not satisfied after apply: ${why}` });
        return reports;
      }
      ctx.applied.add(id);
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
export async function checkSteps(steps: Step[], ctx: StepContext): Promise<CheckReport[]> {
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

/** Undo, in reverse order, the steps listed in `ctx.applied`. `onUndone` runs after each success. */
export async function undoSteps(
  steps: Step[],
  ctx: StepContext,
  onUndone: (id: StepId) => Promise<void>,
): Promise<UndoReport[]> {
  const out: UndoReport[] = [];
  for (const step of [...steps].reverse()) {
    if (!ctx.applied.has(step.id) || !step.undo) continue;
    try {
      await step.undo(ctx);
      ctx.applied.delete(step.id);
      await onUndone(step.id);
      out.push({ id: step.id, title: step.title, result: 'undone' });
    } catch (e) {
      out.push({ id: step.id, title: step.title, result: 'failed', reason: message(e) });
    }
  }
  return out;
}

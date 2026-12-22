import { ORCHESTRATOR_STEP_IDS, type Orchestrator, type SetupAnswers, type StepId } from '@openclaw-mind/contracts';
import type { OrchestratorContext, OrchestratorStep, PlannedStep, Step, StepContext } from '../step.js';
import { execAllowlist } from './exec-allowlist.js';
import { mcpServers } from './mcp-servers.js';
import { memoryPlugins } from './memory-plugins.js';
import { openHands } from './openhands.js';
import { orchestratorDelegation } from './orchestrator-delegation.js';
import { mindConfig } from './mind-config.js';
import { mindExtensions } from './mind-extensions.js';
import { mindHome } from './mind-home.js';
import { mindRuntime } from './mind-runtime.js';
import { notifyTarget } from './notify-target.js';
import { openclawAgent } from './openclaw-agent.js';
import { personaModel } from './persona-model.js';
import { personaTools } from './persona-tools.js';
import { personaWorkspace } from './persona-workspace.js';
import { telegramChannel } from './telegram-channel.js';
import { msteamsChannel, whatsappChannel } from './linked-channel.js';
import { msteamsPlugin } from './msteams-plugin.js';
import { webSearch } from './web-search.js';
import { eventHooks } from './event-hooks.js';
import { instantAck } from './instant-ack.js';
import { voiceReplies } from './voice-replies.js';
import { orchestratorRoutines } from './orchestrator-routines.js';

/** A step for each orchestrator, and the orchestrators it applies to. */
type ForEach = OrchestratorStep & { appliesTo?: (o: Orchestrator) => boolean };

/** Every step in apply order (ADR-0009). Uninstall walks it in reverse. The one place that decides what runs. */
const ORDER: Array<{ home: Step; when?: (answers: SetupAnswers) => boolean } | { each: ForEach }> = [
  { home: mindHome },
  { home: mindRuntime },
  { each: personaWorkspace },
  { each: openclawAgent },
  { home: mindExtensions },
  { each: personaTools },
  { each: personaModel },
  { each: orchestratorDelegation },
  { each: execAllowlist },
  { each: { ...telegramChannel, appliesTo: (o) => o.channel === 'telegram' } },
  { each: { ...whatsappChannel, appliesTo: (o) => o.channel === 'whatsapp' } },
  { each: { ...msteamsPlugin, appliesTo: (o) => o.channel === 'msteams' } },
  { each: { ...msteamsChannel, appliesTo: (o) => o.channel === 'msteams' } },
  { each: { ...orchestratorRoutines, appliesTo: (o) => o.channel !== 'none' } },
  { home: mcpServers, when: (answers) => answers.mcp === 'claude-code' },
  { home: memoryPlugins },
  { home: webSearch },
  { home: eventHooks },
  { home: voiceReplies },
  { home: instantAck },
  { home: notifyTarget },
  { home: mindConfig },
  { home: openHands, when: (answers) => answers.openhands },
];

const eachId = (id: StepId): boolean => (ORCHESTRATOR_STEP_IDS as readonly StepId[]).includes(id);
const keyOf = (id: StepId, orchestrator?: string): string => (orchestrator === undefined ? id : `${id}@${orchestrator}`);

/** The context an orchestrator's step runs in: the orchestrator's own `restore` and `applied`, shared with the config being written. */
function viewFor(ctx: StepContext, o: Orchestrator): OrchestratorContext {
  let state = ctx.orchestrators.get(o.id);
  if (state === undefined) {
    state = { applied: new Set(), restore: {} };
    ctx.orchestrators.set(o.id, state);
  }
  return { ...ctx, orchestrator: o, restore: state.restore, applied: state.applied };
}

/** The ordered, bound step list for these answers. Titles name the orchestrator once there is more than one. */
export function stepsFor(answers: SetupAnswers): PlannedStep[] {
  const several = answers.orchestrators.length > 1;
  const planned: PlannedStep[] = [];
  const have = new Set<string>();
  for (const entry of ORDER) {
    if ('home' in entry) {
      if (entry.when?.(answers) === false) continue;
      const { id, title, needs = [], check, apply, undo } = entry.home;
      const want = needs.flatMap((n) => (eachId(n) ? answers.orchestrators.map((o) => keyOf(n, o.id)) : [keyOf(n)]));
      planned.push({ key: id, id, title, needs: want.filter((k) => have.has(k)), orchestrator: undefined, check, apply, ...(undo === undefined ? {} : { undo }) });
      have.add(id);
      continue;
    }
    const step = entry.each;
    for (const o of answers.orchestrators) {
      if (step.appliesTo?.(o) === false) continue;
      const key = keyOf(step.id, o.id);
      const needs = (step.needs ?? []).map((n) => keyOf(n, eachId(n) ? o.id : undefined)).filter((k) => have.has(k));
      planned.push({
        key,
        id: step.id,
        title: several ? `${step.title} (${o.name})` : step.title,
        needs,
        orchestrator: o.id,
        check: (ctx) => step.check(viewFor(ctx, o)),
        apply: (ctx) => step.apply(viewFor(ctx, o)),
        ...(step.undo === undefined ? {} : { undo: (ctx: StepContext) => step.undo!(viewFor(ctx, o)) }),
      });
      have.add(key);
    }
  }
  return planned;
}

/** The steps for one orchestrator only, for removing it. */
export function stepsForOrchestrator(answers: SetupAnswers, id: string): PlannedStep[] {
  return stepsFor(answers).filter((s) => s.orchestrator === id);
}

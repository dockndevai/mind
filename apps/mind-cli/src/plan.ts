import {
  OPENCLAW_INSTALL_COMMAND,
  SUPPORTED_NODE,
  type MachineProbe,
  type MindHomeProbe,
  type SetupAnswers,
} from '@openclaw-mind/contracts';
import type { PlannedStep } from './step.js';
import { stepsFor } from './steps/index.js';

export interface Blocker {
  message: string;
  fix: string;
}

/** Findings that stop setup before it asks or changes anything. */
export function machineBlockers(machine: MachineProbe): Blocker[] {
  const out: Blocker[] = [];
  if (machine.node.kind === 'unsupported') {
    out.push({
      message: `Node ${machine.node.version} is not supported.`,
      fix: `Install Node ${SUPPORTED_NODE}, then run ./install.sh again.`,
    });
  }
  const oc = machine.openclaw;
  if (oc.kind === 'missing') {
    out.push({ message: 'OpenClaw is not installed.', fix: `Install it with: ${OPENCLAW_INSTALL_COMMAND}` });
  } else if (oc.kind === 'too-old') {
    out.push({
      message: `OpenClaw ${oc.version} is older than the minimum ${oc.minimum} that MIND supports.`,
      fix: `Upgrade to ${oc.minimum} or newer with: ${OPENCLAW_INSTALL_COMMAND}`,
    });
  }
  return out;
}

/** Only an unreadable config stops a plan. A home that already has orchestrators takes another one (`mind orchestrator add`). */
export function homeBlockers(home: MindHomeProbe, answers: SetupAnswers): Blocker[] {
  if (home.kind === 'unreadable-config') {
    return [{ message: `mind.config.json in ${answers.mindHome} is unreadable: ${home.reason}`, fix: 'Fix or remove that file.' }];
  }
  return [];
}

export type Plan = { kind: 'blocked'; blockers: Blocker[] } | { kind: 'ready'; steps: PlannedStep[] };

export function buildPlan(machine: MachineProbe, home: MindHomeProbe, answers: SetupAnswers): Plan {
  const blockers = [...machineBlockers(machine), ...homeBlockers(home, answers)];
  return blockers.length > 0 ? { kind: 'blocked', blockers } : { kind: 'ready', steps: stepsFor(answers) };
}

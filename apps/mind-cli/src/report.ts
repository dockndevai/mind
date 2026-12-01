import type { MachineProbe } from '@openclaw-mind/contracts';
import type { Blocker } from './plan.js';
import type { StepReport } from './step.js';

export function describeProbe(m: MachineProbe): string[] {
  const oc = m.openclaw;
  return [
    `Node        ${m.node.version}${m.node.kind === 'ok' ? '' : ' (unsupported)'}`,
    `OpenClaw    ${oc.kind === 'missing' ? 'not installed' : oc.kind === 'too-old' ? `${oc.version} (older than ${oc.minimum})` : oc.version}`,
    `Claude Code ${m.claudeCode.kind === 'logged-in' ? 'logged in' : m.claudeCode.kind === 'logged-out' ? 'installed, not logged in' : 'not installed'}`,
    `Gateway     ${m.gateway.kind}`,
  ];
}

export function describeBlockers(blockers: Blocker[]): string[] {
  return blockers.flatMap((b) => [`Cannot continue: ${b.message}`, `  Fix: ${b.fix}`]);
}

const mark = { satisfied: 'ok     ', applied: 'applied', blocked: 'blocked', failed: 'FAILED ' } as const;

export function describeReports(reports: StepReport[]): string[] {
  return reports.flatMap((r) => {
    const line = `  ${mark[r.result]} ${r.title}`;
    if (r.result === 'blocked') return [line, `          ${r.reason}`, `          Fix: ${r.fix}`];
    if (r.result === 'failed') return [line, `          ${r.reason}`];
    return [line];
  });
}

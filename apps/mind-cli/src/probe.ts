import {
  compareOpenClawVersions,
  isOpenClawVersion,
  isSupportedNode,
  MIN_OPENCLAW_VERSION,
  type ClaudeCodeProbe,
  type MachineProbe,
} from '@openclaw-mind/contracts';
import { execCapture } from './exec.js';
import type { OpenClaw } from './openclaw/port.js';

export async function probeClaudeCode(): Promise<ClaudeCodeProbe> {
  const r = await execCapture('claude', ['auth', 'status']);
  if (r.status === 'missing') return { kind: 'not-installed' };
  try {
    return (JSON.parse(r.stdout) as { loggedIn?: boolean }).loggedIn ? { kind: 'logged-in' } : { kind: 'logged-out' };
  } catch {
    return { kind: 'logged-out' };
  }
}

/** Tests may raise the minimum to exercise the too-old path. Nothing else reads this variable. */
export function minimumOpenClaw(env: NodeJS.ProcessEnv): string {
  const override = env['MIND_TEST_MIN_OPENCLAW_VERSION'];
  if (override === undefined) return MIN_OPENCLAW_VERSION;
  if (!isOpenClawVersion(override)) throw new Error(`MIND_TEST_MIN_OPENCLAW_VERSION is not a version: ${override}`);
  return override;
}

export interface ProbeInputs {
  openclaw: OpenClaw;
  nodeVersion: string;
  minimum: string;
  claudeCode: () => Promise<ClaudeCodeProbe>;
}

export async function probeMachine(inputs: ProbeInputs): Promise<MachineProbe> {
  const version = await inputs.openclaw.version();
  const openclaw: MachineProbe['openclaw'] =
    version === null
      ? { kind: 'missing' }
      : compareOpenClawVersions(version, inputs.minimum) < 0
        ? { kind: 'too-old', version, minimum: inputs.minimum }
        : { kind: 'ok', version };
  return {
    node: isSupportedNode(inputs.nodeVersion)
      ? { kind: 'ok', version: inputs.nodeVersion }
      : { kind: 'unsupported', version: inputs.nodeVersion },
    openclaw,
    claudeCode: await inputs.claudeCode(),
    gateway: version !== null && (await inputs.openclaw.gatewayRunning()) ? { kind: 'running' } : { kind: 'stopped' },
  };
}

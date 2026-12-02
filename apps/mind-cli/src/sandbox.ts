import { execCapture, type ExecResult } from './exec.js';

/**
 * Claude Code confines a job agent's shell with Seatbelt on macOS, which is always there, and with bubblewrap on Linux,
 * which needs two packages and a kernel that lets an ordinary user make a namespace. `failIfUnavailable` is on, so a
 * Linux machine without them runs no job at all, and doctor says so before that.
 */
export type SandboxProbe = { kind: 'ok' } | { kind: 'missing'; tools: string[] } | { kind: 'blocked'; reason: string };

export async function probeSandbox(exec: (file: string, args: string[]) => Promise<ExecResult> = execCapture): Promise<SandboxProbe> {
  const tools: Array<[string, string[]]> = [['bwrap', ['--version']], ['socat', ['-V']]];
  const missing = (await Promise.all(tools.map(async ([t, args]) => ((await exec(t, args)).status === 'missing' ? t : undefined)))).filter((t): t is string => t !== undefined);
  if (missing.length > 0) return { kind: 'missing', tools: missing };
  const r = await exec('bwrap', ['--ro-bind', '/', '/', '--unshare-user', '--unshare-pid', '--proc', '/proc', '--dev', '/dev', 'true']);
  if (r.status === 0) return { kind: 'ok' };
  return { kind: 'blocked', reason: (r.stderr.split('\n').find((l) => l.trim() !== '') ?? `bwrap exited with ${r.status}`).trim() };
}

export interface SandboxFinding {
  title: string;
  reason: string;
  fix: string;
}

const INSTALL = 'sudo apt-get install bubblewrap socat   (Fedora: sudo dnf install bubblewrap socat)';

/** What a Linux machine needs before job agents can run sandboxed. Empty when it has it all, or when the sandbox is off. */
export function sandboxFindings(probe: SandboxProbe, enabled: boolean): SandboxFinding[] {
  if (!enabled || probe.kind === 'ok') return [];
  if (probe.kind === 'missing') {
    return [{ title: 'Sandbox', reason: `Claude Code's Linux sandbox needs ${probe.tools.join(' and ')}, which ${probe.tools.length === 1 ? 'is' : 'are'} not installed, and job agents refuse to run without it.`, fix: INSTALL }];
  }
  return [
    {
      title: 'Sandbox',
      reason: `bubblewrap cannot start a sandbox here (${probe.reason}). On Ubuntu 24.04 an AppArmor setting stops ordinary users from creating the namespace it needs.`,
      fix: 'add an AppArmor profile that allows userns for /usr/bin/bwrap (https://code.claude.com/docs/en/sandboxing, "AppArmor profile for bubblewrap") and load it with `sudo apparmor_parser -r /etc/apparmor.d/bwrap`. Or set "sandbox": {"enabled": false} in harness.json, which runs job shells unconfined.',
    },
  ];
}

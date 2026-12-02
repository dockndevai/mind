import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, defaultPolicy, type DecideInput } from '../src/index.js';

export const tempHome = async (): Promise<string> => join(await realpath(await mkdtemp(join(tmpdir(), 'mind-policy-'))), 'mind-home');

/** Paths are compared as text, so the tests use made-up ones. */
export const WORKTREE = '/work/mind/wt';
export const HOME = '/home/user';

export const policy = defaultPolicy();

export interface Where {
  cwd?: string;
  worktree?: string | null;
  branch?: string;
}

/** Decides a command as `role`, in the worktree unless told otherwise. */
export function check(command: string, role: string, where: Where = {}, p = policy) {
  const input: DecideInput = {
    actor: role,
    role,
    command,
    cwd: where.cwd ?? WORKTREE,
    ...(where.worktree === null ? {} : { worktree: where.worktree ?? WORKTREE }),
    ...(where.branch === undefined ? {} : { branch: where.branch }),
    home: HOME,
  };
  return decide(p, input);
}

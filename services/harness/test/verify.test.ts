import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTestCommands, runVerify, scrubbedEnv } from '../src/verify.js';

const GHP = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const allowAll = async (): Promise<{ allow: boolean; reason: string }> => ({ allow: true, reason: '' });

async function scratch(): Promise<{ cwd: string; evidenceDir: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mind-verify-')));
  const cwd = join(root, 'work');
  await mkdir(cwd);
  return { cwd, evidenceDir: join(root, 'evidence') };
}

const json = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8')) as T;

describe('the plan\'s test commands', () => {
  const plan = (body: string): string => `# Plan\n\n## Goal\n\nx\n\n## Test commands\n\n${body}\n\n## Out of scope\n\n- nothing\n`;

  it('are the bullets, numbered lines, fenced lines and backticked spans under the section', () => {
    expect(parseTestCommands(plan('- pnpm test\n* pnpm lint\n1. `pnpm -r typecheck` (must stay green)\n2) pnpm check'))).toEqual(['pnpm test', 'pnpm lint', 'pnpm -r typecheck', 'pnpm check']);
    expect(parseTestCommands(plan('Run these in order. `run.sh` needs Docker.\n1. `sh run.sh`\n2. `node check.mjs`'))).toEqual(['sh run.sh', 'node check.mjs']);
    expect(parseTestCommands(plan('Run `pnpm test` from the root.'))).toEqual(['pnpm test']);
    expect(parseTestCommands(plan('Run these:\n\n```sh\n# unit\npnpm test\n$ pnpm lint\n```'))).toEqual(['pnpm test', 'pnpm lint']);
  });

  it('are not the test cases, options and sentences a plan lists beside them', () => {
    const cases = [
      '- `sh scripts/test.sh`',
      '',
      'It needs `git`. The cases:',
      '- It appends its args and `$PWD` to `$STUB_LOG`.',
      '- `--version` prints `1.0.0`.',
      '- **(a) Matcher**: every case, including:',
      '  - `git -C dir commit` → `dir staged`',
      '  - `git add . && git commit -m x` and `git commit -am x` → `prestage`',
      '  - every negative prints nothing',
      '- **(c) Dry-run**: `scan.sh --dry-run` with findings → exit 0',
      '- Against another image: `mvn verify -Dimage=<version>`',
      '1. Copy `target/app.jar` to a server.',
      '2. Copy the browser flow and rename it.',
    ].join('\n');
    expect(parseTestCommands(plan(cases))).toEqual(['sh scripts/test.sh']);
  });

  it('may follow a label or "Run", carry variables, or sit alone under a heading item', () => {
    expect(parseTestCommands(plan('- Unit tests only: `mvn -q test`\n- **Lint**: `pnpm lint` (fast)\n- Run `pnpm test` from the root\n- `CI=1 ./check.sh` proves it\n- Then:\n  - `pnpm e2e`'))).toEqual(['mvn -q test', 'pnpm lint', 'pnpm test', 'CI=1 ./check.sh', 'pnpm e2e']);
    expect(parseTestCommands(plan('- `[ -f out.txt ]`\n- `test "$(wc -l < in.txt)" = 1`\n- `sort <in.txt >out.txt`'))).toHaveLength(3);
  });

  it('are listed once, and say nothing when the section says none', () => {
    expect(parseTestCommands(plan('- pnpm test\n- pnpm test'))).toEqual(['pnpm test']);
    for (const none of ['- none', 'None.', '- n/a', '- No tests']) expect(parseTestCommands(plan(none)), none).toEqual([]);
    expect(parseTestCommands('# Plan\n\n## Goal\n\nx\n')).toEqual([]);
  });
});

describe('running the commands', () => {
  it('runs each one in the given directory, and writes one evidence file per command and a summary', async () => {
    const { cwd, evidenceDir } = await scratch();
    const run = await runVerify({
      commands: ['pwd', 'echo out-line && echo err-line >&2', 'exit 3'],
      cwd,
      timeoutMs: 20_000,
      authorize: allowAll,
      evidenceDir,
      head: 'abc',
      now: () => new Date('2026-12-05T10:00:00Z'),
    });
    expect((await readdir(evidenceDir)).sort()).toEqual(['verify-1.json', 'verify-2.json', 'verify-3.json', 'verify.json']);
    const [pwd, both, bad] = await Promise.all([1, 2, 3].map((n) => json<Record<string, unknown>>(join(evidenceDir, `verify-${n}.json`))));
    expect(pwd).toMatchObject({ command: 'pwd', exitCode: 0 });
    expect((pwd?.stdoutTail as string).trim()).toBe(cwd);
    expect(both).toMatchObject({ exitCode: 0, stdoutTail: 'out-line\n', stderrTail: 'err-line\n' });
    expect(bad).toMatchObject({ command: 'exit 3', exitCode: 3 });
    expect(typeof bad?.durationMs).toBe('number');
    expect(await json(join(evidenceDir, 'verify.json'))).toEqual({ passed: false, ran: 3, failed: 1, skipped: 0, at: '2026-12-05T10:00:00.000Z', head: 'abc' });
    expect(run.failure?.command).toBe('exit 3');
  });

  it('passes only when every command that ran exited 0', async () => {
    const { cwd, evidenceDir } = await scratch();
    const run = await runVerify({ commands: ['true', 'echo ok'], cwd, timeoutMs: 20_000, authorize: allowAll, evidenceDir });
    expect(run.summary).toMatchObject({ passed: true, ran: 2, failed: 0, skipped: 0 });
    expect(run.failure).toBeUndefined();
  });

  it('kills a command that outlives its timeout, children included, and records it as not finished', async () => {
    const { cwd, evidenceDir } = await scratch();
    const run = await runVerify({ commands: ['sleep 30 & sleep 30'], cwd, timeoutMs: 150, authorize: allowAll, evidenceDir });
    expect(run.evidence[0]).toMatchObject({ exitCode: null, timedOut: true });
    expect(run.evidence[0]?.durationMs).toBeLessThan(5000);
    expect(run.summary).toMatchObject({ passed: false, failed: 1 });
  });

  it('never runs a command policy refused, and records it as skipped', async () => {
    const { cwd, evidenceDir } = await scratch();
    const ran: string[] = [];
    const run = await runVerify({
      commands: ['touch should-not-exist', 'true'],
      cwd,
      timeoutMs: 20_000,
      authorize: async (c) => (c.startsWith('touch') ? { allow: false, reason: 'writes outside the allowed set' } : { allow: true, reason: '' }),
      evidenceDir,
      runner: async (req) => {
        ran.push(req.command);
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 };
      },
    });
    expect(ran).toEqual(['true']);
    expect(run.evidence[0]).toMatchObject({ command: 'touch should-not-exist', exitCode: null, skipped: 'policy', reason: 'writes outside the allowed set' });
    expect(run.summary).toMatchObject({ passed: true, ran: 1, failed: 0, skipped: 1 });
    expect(await readdir(cwd)).toEqual([]);
  });

  it('is not passed when nothing ran', async () => {
    const { cwd, evidenceDir } = await scratch();
    const run = await runVerify({ commands: ['x'], cwd, timeoutMs: 1000, authorize: async () => ({ allow: false, reason: 'no' }), evidenceDir });
    expect(run.summary).toMatchObject({ passed: false, ran: 0, skipped: 1 });
  });

  it('replaces the evidence of an earlier run, so the directory describes one run', async () => {
    const { cwd, evidenceDir } = await scratch();
    await runVerify({ commands: ['true', 'true', 'true'], cwd, timeoutMs: 20_000, authorize: allowAll, evidenceDir });
    await runVerify({ commands: ['true'], cwd, timeoutMs: 20_000, authorize: allowAll, evidenceDir });
    expect((await readdir(evidenceDir)).sort()).toEqual(['verify-1.json', 'verify.json']);
  });

  it('keeps only the tail of long output', async () => {
    const { cwd, evidenceDir } = await scratch();
    const run = await runVerify({ commands: ['node -e "for (let i = 0; i < 3000; i++) console.log(\'line \' + i)"'], cwd, timeoutMs: 20_000, authorize: allowAll, evidenceDir });
    const out = run.evidence[0]?.stdoutTail ?? '';
    expect(out.length).toBeLessThan(4200);
    expect(out).toContain('line 2999');
    expect(out).not.toContain('line 0\n');
  });
});

describe('what a test command can see and what is kept of it', () => {
  it('gets an environment without credentials, and the output is scrubbed of them', async () => {
    const { cwd, evidenceDir } = await scratch();
    const run = await runVerify({
      commands: ['printenv MIND_SECRET_TOKEN || echo none', 'printenv KEEP_ME', `echo ${GHP}`, 'printenv LOOKS_INNOCENT || echo none'],
      cwd,
      timeoutMs: 20_000,
      authorize: allowAll,
      evidenceDir,
      env: { PATH: process.env.PATH, KEEP_ME: 'visible', MIND_SECRET_TOKEN: 'super-secret-value-123', LOOKS_INNOCENT: GHP },
    });
    expect(run.evidence.map((e) => e.stdoutTail.trim())).toEqual(['none', 'visible', '<redacted>', 'none']);
    expect(JSON.stringify(run.evidence)).not.toContain('a1B2c3D4e5F6');
  });

  it('removes a variable by its name or by what its value looks like', () => {
    const { env, values } = scrubbedEnv({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 'x'.repeat(12), AWS_SECRET_ACCESS_KEY: 'y', NPM_CONFIG_AUTH: 'z', NOTES: GHP });
    expect(Object.keys(env).sort()).toEqual(['HOME', 'PATH']);
    expect(values).toContain(GHP);
  });
});

it('writes nothing outside the evidence directory', async () => {
  const { cwd, evidenceDir } = await scratch();
  await writeFile(join(cwd, 'keep.txt'), 'x');
  await runVerify({ commands: ['true'], cwd, timeoutMs: 20_000, authorize: allowAll, evidenceDir });
  expect(await readdir(cwd)).toEqual(['keep.txt']);
});

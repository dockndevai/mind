import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import type { OpsReport } from '@openclaw-mind/contracts';
import { formatForUser } from '@openclaw-mind/notify';
import { buildReport, dockerCleanup, healthFileSchema, readHealth, SAFE_FIXES, SAFE_FIX_IDS, type DockerRun, type HealthFile } from '@openclaw-mind/ops';
import { z } from 'zod';

/** Parses a tool's input at the boundary. The message names every bad field so the model can fix its call. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ')}`);
}

export const healthInput = z.object({ fresh: z.boolean().optional() }).strict();
export const noInput = z.object({}).strict();
export const fixInput = z.object({ fix: z.string().trim().min(1) }).strict();

/** Runs `node <mindCli> <args>`, a fixed argument array, and says what it printed and how it ended. Tests give their own. */
export type CliRunner = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

const CLI_TIMEOUT_MS = 180_000;

export const nodeRunner =
  (opts: { mindCli: string; node?: string }): CliRunner =>
  (args) =>
    new Promise((resolve) => {
      execFile(opts.node ?? process.execPath, [opts.mindCli, ...args], { timeout: CLI_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({ code, stdout, stderr: error !== null && typeof error.code !== 'number' ? `${stderr}${error.message}` : stderr });
      });
    });

const needCli = (mindCli: string): Promise<void> =>
  access(mindCli).catch(() => {
    throw new Error(`The mind CLI is not at ${mindCli}. Run \`pnpm build\` in the MIND checkout, then \`mind setup\`.`);
  });

/** What the persona is told about a health file: the counts, and every check that is not ok with how to fix it. */
export function summarize(health: HealthFile, now: Date) {
  const problems = health.checks
    .filter((c) => c.status !== 'ok')
    .map((c) => ({ id: c.id, title: c.title, status: c.status, detail: c.detail, since: c.since, ...(c.fixId === undefined ? {} : { safeFix: c.fixId }), ...(c.command === undefined ? {} : { command: c.command }), ...(c.look === undefined ? {} : { look: c.look }) }));
  const counts = { ok: health.checks.filter((c) => c.status === 'ok').length, warn: health.checks.filter((c) => c.status === 'warn').length, fail: health.checks.filter((c) => c.status === 'fail').length };
  const ageMinutes = Math.max(0, Math.round((now.getTime() - Date.parse(health.checkedAt)) / 60_000));
  return {
    checkedAt: health.checkedAt,
    ageMinutes,
    counts,
    problems,
    message:
      (problems.length === 0 ? `All ${health.checks.length} checks pass.` : `${counts.fail} failing, ${counts.warn} warning, ${counts.ok} fine.`) +
      ` Checked ${ageMinutes} minutes ago.` +
      (problems.length === 0 ? '' : ' For a problem with a safeFix you may call mind_ops_fix. For any other, give the user its command and let them run it.'),
  };
}

/** The latest health, or a fresh run when none exists or `fresh` asks for one. The fresh run is `mind ops check`, which looks and fixes nothing. */
export async function systemHealth(opts: { home: string; mindCli: string; run: CliRunner; now?: () => Date }, input: unknown) {
  const { fresh } = parseInput(healthInput, input);
  const now = (opts.now ?? (() => new Date()))();
  const latest = await readHealth(opts.home);
  if (latest !== undefined && fresh !== true) return summarize(latest, now);
  await needCli(opts.mindCli);
  const r = await opts.run(['ops', 'check', '--json', '--home', opts.home]);
  // Exit 1 means a check failed, which is an answer. Anything else with no JSON is the CLI breaking.
  const parsed = healthFileSchema.safeParse(safeJson(r.stdout));
  if (!parsed.success) throw new Error(`mind ops check did not answer (exit ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return summarize(parsed.data, now);
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The morning system report as MIND would send it, built now from what is on disk. Writes nothing. */
export async function systemReport(home: string, input: unknown, now: () => Date = () => new Date()): Promise<{ report: OpsReport; message: string }> {
  parseInput(noInput, input);
  const event = await buildReport(home, now(), await readHealth(home));
  return { report: event, message: formatForUser(event) };
}

/** Lists the unused Docker images and asks, or carries out what the user said yes to. */
export async function dockerCleanupTool(home: string, input: unknown, docker?: DockerRun) {
  parseInput(noInput, input);
  return dockerCleanup(home, docker);
}

/** Applies one fix from the steward's safe registry through `mind ops fix`. An id outside the registry is refused here and again by the CLI. */
export async function opsFix(opts: { home: string; mindCli: string; run: CliRunner }, input: unknown) {
  const { fix } = parseInput(fixInput, input);
  if (!SAFE_FIX_IDS.includes(fix)) throw new Error(`"${fix}" is not a safe fix. The safe fixes are: ${SAFE_FIXES.map((f) => `${f.id} (${f.title})`).join(', ')}. For anything else, give the user the command and let them run it.`);
  await needCli(opts.mindCli);
  const r = await opts.run(['ops', 'fix', fix, '--json', '--home', opts.home]);
  const parsed = z.object({ ok: z.boolean(), detail: z.string() }).safeParse(safeJson(r.stdout));
  if (!parsed.success) throw new Error(`mind ops fix did not answer (exit ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return { fix, ...parsed.data };
}

import { budgetsConfigSchema, harnessConfigSchema } from '@openclaw-mind/contracts';
import { paths, readBudgetReport } from '@openclaw-mind/harness';
import { writeJsonAtomic } from '@openclaw-mind/memory';
import { readFile } from 'node:fs/promises';

type Print = (line: string) => void;

export interface BudgetOptions {
  home: string;
  action: string | undefined;
  args: string[];
  json?: boolean;
  now?: () => Date;
}

/** The keys `mind budget set` changes. They are the budgets in `harness.json`. */
export const BUDGET_KEYS = Object.keys(budgetsConfigSchema.shape);

const USAGE = `Usage:
  mind budget [--json] [--home <dir>]   spend today against the daily cap, the week, each job against its estimate, and the limits
  mind budget set <key> <value>   change a limit in harness.json. Keys: ${BUDGET_KEYS.join(', ')}. dailySummaryHour takes 0-23 or off.`;

const readRaw = async (file: string): Promise<Record<string, unknown>> => {
  const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? undefined : Promise.reject(e)));
  if (text === undefined) return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed as Record<string, unknown>;
};

/** `mind budget`: the read view. `mind budget set <key> <value>`: the only way a limit changes besides editing the file; the persona has no tool for it. */
export async function runBudget(opts: BudgetOptions, print: Print): Promise<number> {
  if (opts.action === undefined) {
    const report = await readBudgetReport(opts.home, opts.now?.());
    print(opts.json === true ? JSON.stringify(report, null, 2) : report.message);
    return 0;
  }
  const [key, raw] = opts.args;
  if (opts.action !== 'set' || key === undefined || raw === undefined || opts.args.length !== 2) {
    print(USAGE);
    return 2;
  }
  if (!BUDGET_KEYS.includes(key)) {
    print(`Unknown budget "${key}". Keys: ${BUDGET_KEYS.join(', ')}.`);
    return 2;
  }
  const value: unknown = key === 'dailySummaryHour' && /^(off|null|none)$/i.test(raw) ? null : raw.trim() === '' ? Number.NaN : Number(raw);
  const file = paths(opts.home).config;
  const config = await readRaw(file);
  const budgets = typeof config['budgets'] === 'object' && config['budgets'] !== null ? (config['budgets'] as Record<string, unknown>) : {};
  const next = { ...config, budgets: { ...budgets, [key]: value } };
  const checked = harnessConfigSchema.safeParse(next);
  if (!checked.success) {
    print(`Not changed: ${checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    return 2;
  }
  await writeJsonAtomic(file, next);
  print(`Set budgets.${key} to ${value === null ? 'off' : String(value)} in ${file}.`);
  return 0;
}

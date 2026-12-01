import { failingRoles, failingSkills, openMemory, recentEntries, renderPriorExperience, type Failing } from '@openclaw-mind/memory';

type Print = (line: string) => void;

export interface LedgerOptions {
  home: string;
  role: string | undefined;
  /** Comma-separated. */
  skills: string | undefined;
  failing: boolean;
}

const LIMIT = 20;

function printFailing(title: string, rows: Failing[], print: Print): void {
  print(`${title}:`);
  if (rows.length === 0) print('  none');
  for (const r of rows) print(`  ${r.name}  ${r.failed}/${r.total} failed (${Math.round(r.rate * 100)}%)`);
}

export async function runLedger(opts: LedgerOptions, print: Print): Promise<number> {
  const { entries, malformed } = await openMemory(opts.home).ledger.read();
  if (opts.failing) {
    printFailing('Failing roles', failingRoles(entries), print);
    printFailing('Failing skills', failingSkills(entries), print);
  } else {
    const skills = (opts.skills ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const shown = recentEntries(entries, { role: opts.role, skills, limit: LIMIT });
    print(shown.length === 0 ? 'The ledger has no matching entries.' : renderPriorExperience(shown));
  }
  if (malformed.length > 0) print(`(skipped ${malformed.length} malformed line(s))`);
  return 0;
}

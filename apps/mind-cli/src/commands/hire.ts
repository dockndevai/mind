import { fillSeats, openAgents, parseAgentsNeeded, renderSeatDecisions } from '@openclaw-mind/agents';
import { hiringHistory, openMemory, renderHiringHistory } from '@openclaw-mind/memory';
import { readFile } from 'node:fs/promises';

type Print = (line: string) => void;

/** A dry run: shows who would fill each seat of a plan and why. Nothing is written. */
export async function runHire(opts: { home: string; plan: string | undefined; job: string | undefined }, print: Print): Promise<number> {
  if (opts.plan === undefined) {
    print('Usage: mind hire --plan <plan.md> [--job <id>]   (dry run)');
    return 2;
  }
  const seats = parseAgentsNeeded(await readFile(opts.plan, 'utf8'));
  if (seats.length === 0) {
    print('The plan needs no helpers.');
    return 0;
  }
  const [roster, { entries }] = await Promise.all([openAgents(opts.home).roster.list(), openMemory(opts.home).ledger.read()]);
  print(renderSeatDecisions(fillSeats(opts.job ?? 'dry-run', seats, roster, entries)));
  const history = renderHiringHistory(hiringHistory(entries));
  if (history !== '') print(`\nRecent hires the planner will see:\n${history}`);
  return 0;
}

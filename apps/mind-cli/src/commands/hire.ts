import { openAgents, renderSeatDecisions } from '@openclaw-mind/agents';
import { renderHiringHistory } from '@openclaw-mind/memory';
import { readFile } from 'node:fs/promises';

type Print = (line: string) => void;

/** A dry run: shows who would fill each seat of a plan and why. Nothing is written. */
export async function runHire(opts: { home: string; plan: string | undefined; job: string | undefined }, print: Print): Promise<number> {
  if (opts.plan === undefined) {
    print('Usage: mind hire --plan <plan.md> [--job <id>]   (dry run)');
    return 2;
  }
  const { decisions, history } = await openAgents(opts.home).previewHire(await readFile(opts.plan, 'utf8'), opts.job);
  if (decisions.length === 0) {
    print('The plan needs no helpers.');
    return 0;
  }
  print(renderSeatDecisions(decisions));
  const recent = renderHiringHistory(history);
  if (recent !== '') print(`\nRecent hires the planner will see:\n${recent}`);
  return 0;
}

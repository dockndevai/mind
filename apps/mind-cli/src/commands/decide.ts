import { openMemory } from '@openclaw-mind/memory';

type Print = (line: string) => void;

export interface DecideOptions {
  home: string;
  title: string;
  decision: string | undefined;
  why: string | undefined;
  project: string | undefined;
}

export async function runDecide(opts: DecideOptions, print: Print): Promise<number> {
  if (opts.title.trim() === '' || !opts.decision?.trim() || !opts.why?.trim()) {
    print('Usage: mind decide "<title>" --decision "<text>" --why "<rationale>" [--project <p>]');
    return 2;
  }
  const id = await openMemory(opts.home).decisions.record({
    title: opts.title.trim(),
    decision: opts.decision.trim(),
    rationale: opts.why.trim(),
    ...(opts.project === undefined ? {} : { project: opts.project }),
  });
  print(`Recorded ${id}: ${opts.title.trim()}`);
  return 0;
}

export async function runDecisions(opts: { home: string; project: string | undefined }, print: Print): Promise<number> {
  const { decisions } = openMemory(opts.home);
  const list = await decisions.list({ project: opts.project });
  const { malformed } = await decisions.read();
  if (list.length === 0) print('No decisions recorded.');
  for (const d of list) {
    print(`${d.id}  ${d.ts.slice(0, 10)}${d.project === undefined ? '' : `  [${d.project}]`}  ${d.title}`);
    print(`    ${d.decision}`);
    print(`    why: ${d.rationale}`);
  }
  if (malformed.length > 0) print(`(skipped ${malformed.length} malformed line(s) in ${decisions.file})`);
  return 0;
}

import { knownProblems, learningReport, learningText, openJobs, problemLine } from '@openclaw-mind/harness';

type Print = (line: string) => void;
const SHOWN = 15;

/** `mind problems [--project <name>]`: what stopped jobs, why and what helped, then whether telling agents about it made a difference. */
export async function runProblems(opts: { home: string; project: string | undefined }, print: Print): Promise<number> {
  const { jobs } = await openJobs(opts.home).list();
  const mine = opts.project === undefined ? jobs : jobs.filter((j) => j.project === opts.project);
  if (mine.length === 0) {
    print(opts.project === undefined ? 'No jobs yet.' : `No jobs in project "${opts.project}".`);
    return 0;
  }
  const found = knownProblems(mine);
  print(found.length === 0 ? 'No job has had a problem.' : `${found.length} problem${found.length === 1 ? '' : 's'} in ${mine.length} job${mine.length === 1 ? '' : 's'}, the most common first${found.length > SHOWN ? `, ${SHOWN} shown` : ''}:`);
  for (const p of found.slice(0, SHOWN)) print(`- ${problemLine(p)}`);
  print('');
  for (const l of learningText(learningReport(mine))) print(l);
  return 0;
}

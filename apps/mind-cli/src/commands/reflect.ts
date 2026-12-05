import { graphEntityCheck } from '@openclaw-mind/graph';
import { defaultRunners, orchestratorsWithLessons, readLessons, reflect, type AgentRunner, type ReflectionReport } from '@openclaw-mind/harness';

type Print = (line: string) => void;

/** One line a person reads for one orchestrator's result. */
const describe = (r: ReflectionReport['results'][number]): string => {
  if (r.outcome === 'idle') return `${r.orchestrator}: nothing new since the last reflection.`;
  if (r.outcome === 'failed') return `${r.orchestrator}: failed (${r.error ?? 'unknown'}); lessons unchanged, $${r.costUsd.toFixed(2)} spent.`;
  const l = r.lessons;
  return `${r.orchestrator}: ${l.total} lessons (${l.added} new, ${l.updated} updated, ${l.retired} retired), ${r.proposals} skill proposal${r.proposals === 1 ? '' : 's'}, $${r.costUsd.toFixed(2)} on ${r.model}, from ${r.counts.routes} routes, ${r.counts.jobs} jobs and ${r.counts.decisions} decisions.`;
};

/**
 * `mind reflect`: runs the reflection now, whatever the hour or the day's earlier run, and says what it did. Returns 1
 * when a run failed and 0 otherwise, so a failed night shows in the watcher's log.
 */
export async function runReflect(
  opts: { home: string; orchestrator?: string | undefined; now?: () => Date },
  print: Print,
  runner: AgentRunner = defaultRunners().claude,
): Promise<number> {
  const report = await reflect(opts.home, { runner, knownEntity: graphEntityCheck, ...(opts.now === undefined ? {} : { now: opts.now }), ...(opts.orchestrator === undefined ? {} : { orchestrators: [opts.orchestrator] }) });
  if (!report.ran) {
    print('Another reflection is running. Try again when it ends.');
    return 0;
  }
  if (report.results.length === 0) print('No orchestrator has records to reflect on in this window.');
  for (const r of report.results) print(describe(r));
  return report.line?.outcome === 'failed' ? 1 : 0;
}

/** The lessons each orchestrator wrote for itself, for `mind lessons`. */
export async function printReflectedLessons(home: string, print: Print): Promise<void> {
  for (const id of await orchestratorsWithLessons(home)) {
    const { lessons } = await readLessons(home, id);
    print(`${id} (reflected):`);
    lessons.forEach((l, i) => print(`${String(i + 1).padStart(2)}. ${l.rule}  [${l.confidence}, since ${l.firstSeen}, ${l.evidence.join(' ')}${l.about === undefined ? '' : `, about ${l.about.join(' ')}`}]`));
  }
}

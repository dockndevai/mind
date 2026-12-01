import type { OfficeAgent, OfficeSnapshot } from '@openclaw-mind/contracts';
import type { OfficeSource } from '../source.js';

export const DEMO_LOOP_SECONDS = 160;
/** How long an agent is shown as done, seated, before it is dropped and walks out. */
const DONE_SECONDS = 3;

type Beat = readonly [at: number, status: 'working' | 'idle' | 'waiting-human', activity: string];

interface Actor {
  id: string;
  name: string;
  role: string;
  kind: OfficeAgent['kind'];
  jobId?: string;
  arrive: number;
  leave: number;
  beats: readonly Beat[];
}

/** One scripted day of a software team, in seconds from the start of each loop. */
const CAST: readonly Actor[] = [
  {
    id: 'argus', name: 'Argus', role: 'Watcher', kind: 'watcher', arrive: 3, leave: 152,
    beats: [
      [3, 'idle', 'Settling in at the watch desk'],
      [9, 'working', 'Sweeping job phases'],
      [46, 'idle', 'All phases moving, nothing stuck'],
      [70, 'working', 'Telling you Otto needs a decision'],
      [86, 'working', 'Sweeping job phases'],
      [128, 'idle', 'Quiet sweep'],
      [138, 'working', 'Writing outcomes to the ledger'],
    ],
  },
  {
    id: 'maren', name: 'Maren', role: 'Planner', kind: 'resident', jobId: 'job-142', arrive: 7, leave: 66,
    beats: [
      [7, 'working', 'Drafting the plan for session export'],
      [24, 'working', 'Plan review: checking the rollback path'],
      [42, 'working', 'Writing the Agents needed section'],
      [56, 'idle', 'Plan handed to the harness'],
    ],
  },
  {
    id: 'otto', name: 'Otto', role: 'Builder', kind: 'resident', jobId: 'job-142', arrive: 16, leave: 124,
    beats: [
      [16, 'working', 'Implementing session export'],
      [44, 'working', 'Refactoring the job store'],
      [64, 'waiting-human', 'Migrate the schema now or after release?'],
      [82, 'working', 'Applying your decision, migrating schema'],
      [104, 'working', 'Fixing lint errors'],
      [116, 'idle', 'Pushed, waiting for review'],
    ],
  },
  {
    id: 'e2e-scout', name: 'E2E Scout', role: 'Temporary hire', kind: 'hire', jobId: 'job-142', arrive: 32, leave: 100,
    beats: [
      [32, 'working', 'Writing Playwright checks for export'],
      [60, 'working', 'Running the e2e suite, 14 of 32'],
      [80, 'working', 'Triaging 2 flaky tests'],
      [94, 'idle', 'Report filed'],
    ],
  },
  {
    id: 'docs-scribe', name: 'Docs Scribe', role: 'Temporary hire', kind: 'hire', jobId: 'job-142', arrive: 50, leave: 92,
    beats: [
      [50, 'working', 'Updating the CLI reference'],
      [72, 'working', 'Adding a worked example'],
      [84, 'idle', 'Waiting for the merge'],
    ],
  },
  {
    id: 'juno', name: 'Juno', role: 'Reviewer', kind: 'resident', jobId: 'job-142', arrive: 88, leave: 144,
    beats: [
      [88, 'working', 'Reviewing the diff'],
      [110, 'working', 'Leaving 6 review comments'],
      [128, 'idle', 'Waiting for fixes'],
      [134, 'working', 'Re-checking the fixes'],
    ],
  },
  {
    id: 'quill', name: 'Quill', role: 'Temporary hire', kind: 'hire', jobId: 'job-143', arrive: 104, leave: 150,
    beats: [
      [104, 'working', 'Drafting the migration script'],
      [126, 'working', 'Dry-running it on a copy'],
      [142, 'idle', 'Migration verified'],
    ],
  },
];

const JOBS = [
  { id: 'job-142', title: 'Export sessions to JSON', from: 7, to: 146, phases: [[7, 'plan'], [24, 'plan review'], [44, 'build'], [88, 'review'], [140, 'done']] },
  { id: 'job-143', title: 'Migrate the job store schema', from: 104, to: 152, phases: [[104, 'build'], [128, 'test'], [144, 'review']] },
] as const;

const iso = (ms: number): string => new Date(ms).toISOString();

/** The office at `elapsedSeconds` into a loop that began at `loopStartMs`. A pure function of time. */
export function demoSnapshot(elapsedSeconds: number, loopStartMs: number): OfficeSnapshot {
  const t = elapsedSeconds;
  const at = (s: number): string => iso(loopStartMs + s * 1000);
  const agents: OfficeAgent[] = [];
  for (const a of CAST) {
    if (t < a.arrive || t >= a.leave) continue;
    const common = { id: a.id, name: a.name, role: a.role, kind: a.kind, ...(a.jobId ? { jobId: a.jobId } : {}) };
    if (t >= a.leave - DONE_SECONDS) {
      agents.push({ ...common, status: 'done', activity: 'Finished, heading out', since: at(a.leave - DONE_SECONDS) });
      continue;
    }
    const beat = a.beats.findLast((b) => b[0] <= t) ?? a.beats[0];
    if (beat) agents.push({ ...common, status: beat[1], activity: beat[2], since: at(beat[0]) });
  }
  const jobs = JOBS.filter((j) => t >= j.from && t < j.to).map((j) => ({
    id: j.id,
    title: j.title,
    phase: j.phases.findLast(([from]) => from <= t)?.[1] ?? j.phases[0][1],
  }));
  return { at: at(t), agents, jobs, source: 'demo' };
}

export function createDemoSource(now: () => number = Date.now): OfficeSource {
  const start = now();
  return {
    id: 'demo',
    intervalMs: 1000,
    async read() {
      const nowMs = now();
      const elapsed = ((nowMs - start) / 1000) % DEMO_LOOP_SECONDS;
      return demoSnapshot(elapsed, nowMs - elapsed * 1000);
    },
  };
}

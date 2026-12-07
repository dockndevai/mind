import { OFFICE_EVERYONE, OFFICE_USER_ID, type OfficeAgent, type OfficeLink, type OfficeMessage, type OfficeSnapshot } from '@openclaw-mind/contracts';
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
      [20, 'idle', 'Plan is with Sable for review'],
      [28, 'working', 'Adding the rollback path Sable asked for'],
      [34, 'idle', 'Plan is back with Sable'],
      [42, 'working', 'Writing the Agents needed section'],
      [56, 'idle', 'Plan handed to the harness'],
    ],
  },
  {
    id: 'sable', name: 'Sable', role: 'Plan reviewer', kind: 'resident', jobId: 'job-142', arrive: 18, leave: 50,
    beats: [
      [18, 'idle', 'Waiting for the plan'],
      [20, 'working', 'Reviewing the plan'],
      [28, 'idle', 'Sent it back: no rollback path'],
      [34, 'working', 'Re-reviewing the plan'],
      [42, 'idle', 'Plan approved'],
    ],
  },
  {
    id: 'otto', name: 'Otto', role: 'Builder', kind: 'resident', jobId: 'job-142', arrive: 40, leave: 138,
    beats: [
      [40, 'working', 'Reading the approved plan'],
      [46, 'working', 'Implementing session export'],
      [56, 'working', 'Refactoring the job store'],
      [64, 'waiting-human', 'Migrate the schema now or after release?'],
      [82, 'working', 'Applying your decision, migrating schema'],
      [100, 'working', 'Fixing lint errors'],
      [106, 'idle', 'Build handed to Juno'],
      [110, 'working', 'Fixing 6 review comments'],
      [124, 'idle', 'Fixes handed back to Juno'],
    ],
  },
  {
    id: 'e2e-scout', name: 'E2E Scout', role: 'Temporary hire', kind: 'hire', jobId: 'job-142', arrive: 44, leave: 100,
    beats: [
      [44, 'working', 'Writing Playwright checks for export'],
      [60, 'working', 'Running the e2e suite, 14 of 32'],
      [80, 'working', 'Triaging 2 flaky tests'],
      [94, 'idle', 'Report filed for Otto'],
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
    id: 'juno', name: 'Juno', role: 'Reviewer', kind: 'resident', jobId: 'job-142', arrive: 104, leave: 146,
    beats: [
      [104, 'idle', 'Waiting for the build'],
      [106, 'working', 'Reviewing the diff'],
      [110, 'idle', 'Sent back 6 comments'],
      [124, 'working', 'Re-checking the fixes'],
      [136, 'idle', 'Approved'],
    ],
  },
  {
    id: 'rook', name: 'Rook', role: 'Builder', kind: 'resident', jobId: 'job-143', arrive: 98, leave: 154,
    beats: [
      [98, 'working', 'Writing the store migration'],
      [126, 'working', 'Running the migration on a copy'],
      [144, 'idle', 'Migration verified'],
    ],
  },
  {
    id: 'quill', name: 'Quill', role: 'Temporary hire', kind: 'hire', jobId: 'job-143', arrive: 104, leave: 150,
    beats: [
      [104, 'working', 'Collecting old job files to migrate'],
      [126, 'working', 'Checking every file still reads'],
      [142, 'idle', 'All 312 files read'],
    ],
  },
];

/** How long a hand-off or a send-back stays on screen. Feeds and questions last as long as their span. */
const PASS_SECONDS = 6;
type Pass = readonly [from: number, to: number, kind: OfficeLink['kind'], giver: string, taker: string, label: string];
const PASSES: readonly Pass[] = [
  [20, 20 + PASS_SECONDS, 'handoff', 'maren', 'sable', 'plan'],
  [28, 28 + PASS_SECONDS, 'review', 'sable', 'maren', 'changes'],
  [34, 34 + PASS_SECONDS, 'handoff', 'maren', 'sable', 'plan'],
  [42, 42 + PASS_SECONDS, 'handoff', 'sable', 'otto', 'approved plan'],
  [46, 94, 'feeds', 'e2e-scout', 'otto', 'test notes'],
  [52, 84, 'feeds', 'docs-scribe', 'otto', 'docs'],
  [64, 82, 'asks', 'otto', OFFICE_USER_ID, 'question'],
  [82, 82 + PASS_SECONDS, 'handoff', OFFICE_USER_ID, 'otto', 'your answer'],
  [106, 106 + PASS_SECONDS, 'handoff', 'otto', 'juno', 'build'],
  [110, 110 + PASS_SECONDS, 'review', 'juno', 'otto', 'changes'],
  [124, 124 + PASS_SECONDS, 'handoff', 'otto', 'juno', 'fixes'],
  [106, 142, 'feeds', 'quill', 'rook', 'file list'],
];

/** What the team says, by second. `to` is a teammate, the whole team, the user, or nobody for a progress note. */
type Line = readonly [at: number, from: string, to: string | undefined, kind: OfficeMessage['kind'], text: string];
const TALK: readonly Line[] = [
  [9, 'maren', undefined, 'progress', 'Read the brief, starting the plan'],
  [21, 'sable', 'maren', 'chat', 'Reading it now. Where does a failed export roll back to?'],
  [25, 'maren', 'sable', 'chat', 'Nowhere yet. I will add a rollback step.'],
  [29, 'sable', 'maren', 'chat', 'Please do, then send it back to me.'],
  [43, 'sable', OFFICE_EVERYONE, 'chat', 'Plan approved. Otto, it is yours.'],
  [47, 'otto', 'e2e-scout', 'chat', 'Can you cover the empty-session case?'],
  [50, 'e2e-scout', 'otto', 'chat', 'On it, adding it to the suite.'],
  [55, 'docs-scribe', OFFICE_EVERYONE, 'chat', 'Writing the export docs. Shout if a flag changes.'],
  [64, 'otto', OFFICE_USER_ID, 'question', 'Migrate the schema now or after release?'],
  [82, OFFICE_USER_ID, 'otto', 'answer', 'Now, before the release.'],
  [88, 'e2e-scout', 'otto', 'chat', 'Two flaky tests, both timing. They pass on retry.'],
  [101, 'rook', undefined, 'progress', 'Writing the store migration'],
  [108, 'quill', 'rook', 'chat', 'Found 312 old job files. The list is in your inbox.'],
  [111, 'juno', 'otto', 'chat', 'Six comments. The big one: close the file handle on error.'],
  [114, 'otto', 'juno', 'chat', 'Good catch. Fixing all six.'],
  [128, 'rook', 'quill', 'chat', 'Thanks. Running it on a copy first.'],
  [137, 'juno', OFFICE_EVERYONE, 'chat', 'Approved. Nice work, everyone.'],
];
/** Talk older than this has scrolled out of the office. */
const TALK_SECONDS = 60;

const JOBS = [
  { id: 'job-142', title: 'Export sessions to JSON', from: 7, to: 146, phases: [[7, 'plan'], [20, 'plan review'], [28, 'plan'], [34, 'plan review'], [42, 'build'], [64, 'needs you'], [82, 'build'], [106, 'review'], [110, 'build'], [124, 'review'], [140, 'done']] },
  { id: 'job-143', title: 'Migrate the job store schema', from: 98, to: 154, phases: [[98, 'build'], [126, 'test'], [144, 'review']] },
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
  const links = PASSES.filter(([from, to]) => t >= from && t < to).map(([from, , kind, giver, taker, label]) => ({ id: `${giver}>${taker}@${from}`, from: giver, to: taker, kind, label, at: at(from) }));
  const jobOf = (id: string | undefined): string | undefined => CAST.find((c) => c.id === id)?.jobId;
  const messages = TALK.flatMap(([s, from, to, kind, text], i) => {
    if (s > t || t - s >= TALK_SECONDS) return [];
    const jobId = jobOf(from) ?? jobOf(to);
    return [{ id: `talk-${i}`, from, ...(to === undefined ? {} : { to }), kind, text, at: at(s), ...(jobId === undefined ? {} : { jobId }) }];
  });
  return { at: at(t), agents, links, messages, jobs, source: 'demo' };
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

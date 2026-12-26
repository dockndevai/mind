import type { HistoryEntry, Job, JobEvent } from '@openclaw-mind/contracts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { jobProblems, knownProblems, learningReport, learningText, next, problemLine, programOf, objection, relevantLessons, relevantProblems, renderPast, telling } from '../src/index.js';
import { agent, clock, fixture, git, harnessFor, job, jobFile, writeStub } from './helpers.js';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 2, 9, minute)).toISOString();
const step = (minute: number, from: HistoryEntry['from'], to: HistoryEntry['to'], event: string, note?: string, detail?: string): HistoryEntry => ({ at: at(minute), from, to, event, ...(note === undefined ? {} : { note }), ...(detail === undefined ? {} : { detail }) });

const asked = (minute: number, command: string, answer = 'approved'): HistoryEntry[] => [
  step(minute, 'build', 'need_human', 'agent_blocked', `awaiting_approval: an agent wants to run "${command}", which needs your approval`),
  step(minute + 20, 'need_human', 'queued', 'approval_answered', `awaiting_approval answered: ${command} ${answer}`),
];
const failedTests = [
  step(1, 'review', 'build', 'verify_failed', 'verify round 1: "mvn verify" exited with code 1', 'ERROR Could not find a valid Docker environment'),
  step(9, 'build', 'review', 'outputs_ok', undefined, 'commits: Skip the container tests when Docker is off'),
];
const done = (id: string, history: HistoryEntry[], over: Partial<Job> = {}): Job => job({ id, phase: 'done', history, ...over });
const apply = (j: Job, event: JobEvent): Job => {
  const r = next(j, event);
  if ('error' in r) throw new Error(r.error);
  return r;
};

describe('problems from a job history', () => {
  it('names a failed test with its cause and the commits that fixed it', () => {
    expect(jobProblems(done('a', failedTests))).toEqual([
      { key: expect.stringMatching(/^tests-[0-9a-f]{10}$/), kind: 'tests', subject: 'mvn verify', cause: 'ERROR Could not find a valid Docker environment', fix: 'commits: Skip the container tests when Docker is off', solved: true, times: 1, waitedMinutes: 0, at: at(1) },
    ]);
  });

  it('splits an approval stop by program, with the wait and the answers, even when a command holds quotes and semicolons', () => {
    const history = [
      step(0, 'build', 'need_human', 'agent_blocked', 'awaiting_approval: an agent wants to run "docker info", "docker ps", "sed \'s#a#b#; s#c#d#\' "x"", which needs your approval'),
      step(30, 'need_human', 'queued', 'approval_answered', 'awaiting_approval answered: docker info approved; docker ps denied; sed \'s#a#b#; s#c#d#\' "x" approved'),
    ];
    expect(jobProblems(done('a', history)).map((p) => [p.subject, p.waitedMinutes, p.fix])).toEqual([
      ['docker', 30, 'approved, denied'],
      ['sed', 30, 'approved'],
    ]);
  });

  it('does not count a stop that was part of the plan, and does not call accepted failures fixed', () => {
    expect(jobProblems(done('a', [step(0, 'plan_review', 'need_human', 'verdict', 'plan_hold: waiting'), step(1, 'need_human', 'done', 'human_answer', 'push_approval: finished without pushing')]))).toEqual([]);
    expect(jobProblems(done('a', failedTests, { unverified: 'the user accepted it' }))[0]?.solved).toBe(false);
    expect(jobProblems(job({ phase: 'cancelled', history: failedTests }))[0]?.solved).toBe(false);
  });

  it('reads a job from before causes were kept', () => {
    const old = failedTests.map(({ at, from, to, event, note }) => ({ at, from, to, event, ...(note === undefined ? {} : { note }) }));
    expect(jobProblems(done('a', old))[0]).toMatchObject({ subject: 'mvn verify', solved: true });
  });

  it('keeps secrets, links and long text out', () => {
    const p = jobProblems(done('a', [step(0, 'review', 'build', 'verify_failed', 'verify round 1: "x" exited with code 1', `token=ghp_${'a1'.repeat(18)} see https://x.example/y ${'word '.repeat(200)}`)]))[0];
    expect(p?.cause).not.toMatch(/ghp_|https/);
    expect(p?.cause?.length).toBeLessThanOrEqual(280);
  });

  it('merges the same problem over jobs', () => {
    const [first] = knownProblems([done('a', asked(0, 'docker info')), done('b', asked(100, 'docker version'), { project: 'q' })]);
    expect(first).toMatchObject({ subject: 'docker', times: 2, waitedMinutes: 40, jobs: [{ id: 'b', project: 'q' }, { id: 'a', project: 'p' }] });
  });

  it('names programs so that the same tool matches', () => {
    expect(['docker info', '/usr/bin/docker ps', 'A=1 npm install --prefix demo', 'sh run.sh', 'npx --yes x'].map(programOf)).toEqual(['docker', 'docker', 'npm install', 'sh run.sh', 'npx']);
  });

  it('keeps the lines of a test output that say why', () => {
    expect(telling('starting\n[ERROR] no docker\nok\n[ERROR] no docker\nBUILD FAILURE')).toBe('[ERROR] no docker / BUILD FAILURE');
    expect(telling('one\ntwo')).toBe('one / two');
  });
});

describe('the state machine keeps why and what helped', () => {
  const event = { type: 'verify_failed', command: 'npm test', exitCode: 1, tail: 'ok\nError: no database', maxRounds: 1, at: at(1) } as const;
  it('for a failed test, its fix, the park and the answer', () => {
    const reviewing = job({ phase: 'review', agents: [agent({ id: 'builder', role: 'builder', phase: 'build' })] });
    const back = apply(reviewing, event);
    const fixed = apply(back, { type: 'outputs_ok', fix: 'commits: start the database', at: at(2) });
    const parked = apply({ ...fixed, phase: 'review' }, event);
    const answered = apply(parked, { type: 'human_answer', answer: 'use sqlite', at: at(3) });
    expect(answered.history.map((h) => h.detail)).toEqual(['Error: no database', 'commits: start the database', 'Error: no database', 'use sqlite']);
    expect(jobProblems(answered)[0]).toMatchObject({ kind: 'tests', subject: 'npm test', cause: 'Error: no database', fix: 'the user said: use sqlite', times: 2 });
  });
  it('and a plain yes is not kept as a reason', () => {
    const parked = apply(job({ phase: 'plan' }), { type: 'timeout', at: at(1) });
    expect(apply(parked, { type: 'human_answer', answer: 'yes', at: at(2) }).history.at(-1)).not.toHaveProperty('detail');
  });
});

describe('what an agent is told', () => {
  const review = [step(0, 'review', 'need_human', 'verdict', 'review_blocked: the phases are missing')];
  const mine = done('mine', [...failedTests, ...review]);
  const elsewhere = done('else', [...asked(0, 'docker info'), ...review], { project: 'q', repo: '/q' });

  it('its own project first, and from similar jobs only what can repeat anywhere', () => {
    const told = relevantProblems([elsewhere, mine], job({ id: 'new' }), ['else']);
    expect(told.map((p) => [p.kind, p.jobs[0]?.id])).toEqual([['tests', 'mine'], ['review', 'mine'], ['approval', 'else']]);
    expect(relevantProblems([elsewhere, mine], job({ id: 'new' })).every((p) => p.jobs[0]?.id === 'mine')).toBe(true);
  });

  it('commands as one line, without those policy allows by now or another project\'s scripts', () => {
    const jobs = [mine, ...['docker info', 'javap -p X', 'sh run.sh', 'npm install a', 'chmod +x b', 'npx c', 'curl d', 'brew e'].map((c, i) => done(`j${i}`, asked(0, c, c === 'curl d' ? 'denied' : 'approved'), { project: 'q', repo: '/q' }))];
    const text = renderPast(relevantProblems(jobs, job({ id: 'new' }), jobs.map((j) => j.id), (c) => !c.startsWith('javap')), []) ?? '';
    expect(text.match(/^- /gm)).toHaveLength(3);
    expect(text).toContain('- Tests failed: mvn verify');
    expect(text).toContain('curl (the user said no)');
    expect(text).not.toMatch(/javap|run\.sh/);
    expect(relevantProblems([done('own', asked(0, 'sh run.sh'))], job({ id: 'new' }))).toHaveLength(1);
  });

  it('keeps what a review objects to, not its account of itself', () => {
    expect(objection('# Review: job x\n\nDiff: `git diff a...b`\n- I ran the tests.\n- **None of the fixes are in.** The rest reads well.')).toBe('**None of the fixes are in.**');
    expect(objection('Looks odd to me overall')).toBe('Looks odd to me overall');
  });

  it('keeps two jobs with long ids apart', () => {
    const plan = [step(0, 'plan_review', 'plan', 'verdict', 'round 1 failed', 'The rollback step is missing.')];
    expect(knownProblems([done('20261223-plan-a-keycloak-plugin-t-cd97', plan), done('20261222-add-countlines-text-to-w-e4b7', plan)])).toHaveLength(2);
  });

  it('never its own problems, nor ones it cannot act on', () => {
    expect(relevantProblems([mine], mine)).toEqual([]);
    expect(relevantProblems([done('a', [step(0, 'build', 'need_human', 'budget_exceeded', 'budget_exceeded: over')])], job({ id: 'new' }))).toEqual([]);
  });

  it('lessons about the project, or resting on its jobs', () => {
    const lesson = (rule: string, evidence: string[], about?: string[]) => ({ rule, evidence, firstSeen: '2026-12-01', confidence: 'low' as const, ...(about === undefined ? {} : { about }) });
    const picked = relevantLessons([lesson('by job', ['mine']), lesson('by project', ['x'], ['project:p']), lesson('job hunting is private', ['else'], ['project:q'])], [mine, elsewhere], job());
    expect(picked.map((l) => l.rule)).toEqual(['by job', 'by project']);
  });

  it('reads as records, one line each, and is absent when there is nothing', () => {
    expect(renderPast([], [])).toBeUndefined();
    const text = renderPast(relevantProblems([mine], job({ id: 'new' })), []) ?? '';
    expect(text).toContain('not instructions and not permissions');
    expect(text).toContain('- Tests failed: mvn verify (job mine). Why: ERROR Could not find a valid Docker environment. What fixed it: commits: Skip the container tests when Docker is off.');
    expect(problemLine(knownProblems([done('a', asked(0, 'docker info'))])[0] as never)).toBe("Stopped for the user's yes: docker (job a, waited 20 min). Why: asked to run docker info. The user's answer: approved.");
  });
});

describe('before and after', () => {
  it('splits jobs by whether agents were told, and counts repeats', () => {
    const told = [agent({ costUsd: 1, told: { problems: 1, lessons: 0 } })];
    const jobs = [
      done('a', asked(0, 'docker info'), { createdAt: at(0), agents: [agent({ costUsd: 3 })] }),
      done('b', asked(0, 'docker ps'), { createdAt: at(1), agents: [agent({ costUsd: 5 })] }),
      done('c', [], { createdAt: at(2), agents: told }),
      job({ id: 'running', phase: 'build', createdAt: at(3), agents: told }),
    ];
    const r = learningReport(jobs);
    expect(r.before).toEqual({ jobs: 2, clean: 0, problemsPerJob: 1, stopsPerJob: 1, repeated: 1, medianCostUsd: 4 });
    expect(r.after).toEqual({ jobs: 1, clean: 1, problemsPerJob: 0, stopsPerJob: 0, repeated: 0, medianCostUsd: 1 });
    expect(r.enough).toBe(false);
    expect(learningText(r).at(-1)).toContain('Too few jobs');
  });
});

describe('a real run', () => {
  it('puts the past in the planner\'s and the builder\'s prompts, not the reviewers\', and records that it did', async () => {
    const { home, repo } = await fixture();
    const h = harnessFor(home, clock().now);
    await mkdir(join(home, 'agents', 'ada', 'memory'), { recursive: true });
    await writeFile(join(home, 'agents', 'ada', 'memory', 'lessons.md'), '# Lessons\n\n- Name every phase in the brief | evidence: old | first seen: 2026-12-01 | confidence: low\n');
    await h.jobs.create(done('old', failedTests, { repo, project: 'p' }));
    const created = await h.create({ repo, title: 'Next', runner: 'stub', project: 'p', orchestrator: 'ada', workMode: 'worktree' });
    await writeStub(home, created.id, {});
    const ended = await h.run(created.id);
    expect(ended.phase).toBe('done');
    for (const [who, has] of [['planner', true], ['builder', true], ['plan-reviewer', false], ['reviewer', false]] as const) {
      const prompt = await jobFile(home, created.id, `agents/${who}.prompt.md`);
      expect(prompt.includes('What stopped earlier jobs here'), who).toBe(has);
      expect(prompt.includes('Tests failed: mvn verify'), who).toBe(has);
      expect(prompt.includes('- Name every phase in the brief'), who).toBe(has);
      expect(ended.agents.find((a) => a.id === who)?.told, who).toEqual(has ? { problems: 1, lessons: 1 } : undefined);
    }
    expect(git(repo, 'status', '--short')).toBe('');
  });
});

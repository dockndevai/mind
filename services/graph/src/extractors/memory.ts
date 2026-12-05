import type { LedgerOutcome } from '@openclaw-mind/contracts';
import { orchestratorsWithLessons, parseLessons, learningPaths } from '@openclaw-mind/harness';
import { openMemory } from '@openclaw-mind/memory';
import { readFile } from 'node:fs/promises';
import { idOf, isoOf, lessonId, parseEntityId } from './util.js';
import type { Extractor } from './types.js';

/** The worst outcome any agent of a job had, so one failed agent makes a failed job. */
const WORST: Record<LedgerOutcome, number> = { failed: 3, escalated: 2, plan_rejected: 1, completed: 0 };

/** `state/ledger.jsonl`: how each agent did on each job. Gives a job its outcome, and the skills of jobs whose directory is gone. */
export const ledger: Extractor = {
  id: 'ledger',
  title: 'ledger',
  async run({ home }, emit) {
    const { entries, malformed } = await openMemory(home).ledger.read();
    if (malformed.length > 0) emit.warn(`${malformed.length} malformed ledger line${malformed.length === 1 ? '' : 's'} skipped`);
    const byJob = new Map<string, typeof entries>();
    for (const e of entries) byJob.set(e.job, [...(byJob.get(e.job) ?? []), e]);
    for (const [name, list] of byJob) {
      const job = idOf('Job', name);
      if (job === undefined) continue;
      const first = list[0];
      if (first === undefined) continue;
      const outcome = list.reduce((w, e) => (WORST[e.outcome] > WORST[w] ? e.outcome : w), 'completed' as LedgerOutcome);
      const ended = list.map((e) => e.ts).sort().at(-1);
      emit.node({ id: job, label: name, at: isoOf(ended), props: { type: first.type, project: first.project, outcome, planRounds: first.planRounds } });
      const project = idOf('Project', first.project);
      if (project !== undefined) {
        emit.node({ id: project });
        emit.edge({ from: job, to: project, relation: 'in_project' });
      }
      for (const skillName of new Set(list.flatMap((e) => [...e.skills, ...e.skillsUsed]))) {
        const skill = idOf('Skill', skillName);
        if (skill === undefined) continue;
        emit.node({ id: skill });
        emit.edge({ from: job, to: skill, relation: 'used_skill' });
      }
    }
  },
};

/** `state/routing.jsonl`: which lane and model the orchestrator chose, and what it led to. */
export const routing: Extractor = {
  id: 'routing',
  title: 'routing record',
  async run({ home }, emit) {
    const { records, malformed } = await openMemory(home).routing.read();
    if (malformed.length > 0) emit.warn(`${malformed.length} malformed routing line${malformed.length === 1 ? '' : 's'} skipped`);
    for (const r of records) {
      const route = idOf('Route', r.at);
      if (route === undefined) continue;
      emit.node({ id: route, label: `${r.kind}: ${r.task}`, at: isoOf(r.at), props: { kind: r.kind, lane: r.lane, model: r.model, outcome: r.outcome, corrected: r.corrected, ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }), ...(r.note === undefined ? {} : { note: r.note }) } });
      const agent = idOf('Agent', r.orchestrator);
      if (agent !== undefined) {
        emit.node({ id: agent });
        emit.edge({ from: route, to: agent, relation: 'made_by', at: r.at });
      }
      const job = idOf('Job', r.jobId);
      if (job !== undefined) {
        emit.node({ id: job });
        emit.edge({ from: route, to: job, relation: 'led_to', at: r.at });
      }
    }
  },
};

/** `state/decisions.jsonl`: what was decided, with the ones a later decision replaced marked as such. */
export const decisions: Extractor = {
  id: 'decisions',
  title: 'decision log',
  async run({ home }, emit) {
    const { decisions: all, malformed } = await openMemory(home).decisions.read();
    if (malformed.length > 0) emit.warn(`${malformed.length} malformed decision line${malformed.length === 1 ? '' : 's'} skipped`);
    const replaced = new Set(all.flatMap((d) => (d.supersedes === undefined ? [] : [d.supersedes])));
    for (const d of all) {
      const decision = idOf('Decision', d.id);
      if (decision === undefined) continue;
      emit.node({ id: decision, label: d.title, at: isoOf(d.ts), props: { title: d.title, decision: d.decision, ...(d.project === undefined ? {} : { project: d.project }), superseded: replaced.has(d.id) } });
      const project = idOf('Project', d.project);
      if (project !== undefined) {
        emit.node({ id: project });
        emit.edge({ from: decision, to: project, relation: 'about', at: d.ts });
      }
    }
  },
};

/** What the user taught (`state/lessons.json`) and what each orchestrator reflected (`agents/<id>/memory/lessons.md`). */
export const lessons: Extractor = {
  id: 'lessons',
  title: 'lessons',
  async run({ home }, emit) {
    for (const l of await openMemory(home).lessons.all()) {
      const lesson = lessonId('user', l.text);
      if (lesson === undefined) continue;
      emit.node({ id: lesson, label: l.text, at: isoOf(l.addedAt), props: { source: 'user' } });
    }
    for (const orchestrator of await orchestratorsWithLessons(home)) {
      const text = await readFile(learningPaths(home).lessons(orchestrator), 'utf8').catch(() => '');
      for (const l of parseLessons(text)) {
        const lesson = lessonId(orchestrator, l.rule);
        if (lesson === undefined) continue;
        emit.node({ id: lesson, label: l.rule, at: isoOf(`${l.firstSeen}T00:00:00Z`), props: { source: orchestrator, confidence: l.confidence } });
        for (const ev of l.evidence) {
          const target = parseEntityId(ev.startsWith('route:') ? ev : `job:${ev}`);
          if (target !== undefined) emit.edge({ from: lesson, to: target, relation: 'learned_from', at: `${l.firstSeen}T00:00:00Z` });
        }
        for (const id of l.about ?? []) {
          const target = parseEntityId(id);
          if (target !== undefined) emit.edge({ from: lesson, to: target, relation: 'about', at: `${l.firstSeen}T00:00:00Z` });
        }
      }
    }
  },
};

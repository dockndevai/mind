import { openAgents } from '@openclaw-mind/agents';
import { describe, expect, it } from 'vitest';
import { fixture, harnessFor, writeStub } from './helpers.js';

describe('temporary hires end with their scope', () => {
  it('files a phase-scoped hire when build ends and a job-scoped hire when the job ends', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Hire', runner: 'stub' });
    await writeStub(fx.home, job.id, { helpers: [{ id: 'scout', skills: ['research'] }, { id: 'keeper', skills: ['docs'], scope: 'job' }] });
    const agents = openAgents(fx.home);
    await h.run(job.id);
    const ended = await agents.endedHires();
    expect(ended.map((e) => `${e.id}:${e.endedBy}:${e.endedAtPhase}`).sort()).toEqual(['hire-keeper:job:done', 'hire-scout:phase:build']);
    expect(ended.every((e) => e.jobId === job.id)).toBe(true);
  });
});

import { buildManifest, openBus } from '@openclaw-mind/agents';
import { MAX_BRIEF_CHARS } from '@openclaw-mind/contracts';
import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, harnessFor, jobFile } from './helpers.js';

const BRIEF = 'Goal: add login with email links.\nThe user said: "no passwords, ever".\nDone means the e2e test in tests/login.spec.ts passes.';
const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);
const prompt = (home: string, job: string, agent: string): Promise<string> => readFile(join(home, 'state', 'jobs', job, 'agents', `${agent}.prompt.md`), 'utf8');

describe('a job with a brief', () => {
  it('keeps it as brief.md and puts it in every agent\'s instructions, right after the job context', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add login', runner: 'stub', brief: BRIEF });
    expect(await jobFile(fx.home, job.id, 'brief.md')).toBe(`${BRIEF}\n`);
    await h.run(job.id);
    const agents = (await readdir(join(fx.home, 'state', 'jobs', job.id, 'agents'))).filter((f) => f.endsWith('.prompt.md'));
    expect(agents.length).toBe(4);
    for (const file of agents) {
      const text = await readFile(join(fx.home, 'state', 'jobs', job.id, 'agents', file), 'utf8');
      const at = ['# 3. Job context', "# 4. The orchestrator's brief, written from the user's conversation", "# 5. Earlier helpers' output"].map((m) => text.indexOf(m));
      expect(at.every((i) => i >= 0) && at[0]! < at[1]! && at[1]! < at[2]!, file).toBe(true);
      expect(text, file).toContain('no passwords, ever');
      expect(text, file).toContain(join(fx.home, 'state', 'jobs', job.id, 'brief.md'));
    }
  });

  it('leaves the instructions as they were when there is no brief', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Plain', runner: 'stub' });
    await h.run(job.id);
    expect(await exists(join(fx.home, 'state', 'jobs', job.id, 'brief.md'))).toBe(false);
    expect(await prompt(fx.home, job.id, 'builder')).not.toContain("orchestrator's brief");
  });

  it('refuses a brief past the limit before it creates anything', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    await expect(h.create({ repo: fx.repo, title: 'Too much', runner: 'stub', brief: 'x'.repeat(MAX_BRIEF_CHARS + 1) })).rejects.toThrow(/at most 20000 characters/);
    expect((await h.jobs.list()).jobs).toEqual([]);
  });

  it('shows the start and the newest update of a brief too long to show whole', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Long', runner: 'stub', brief: `FIRST-LINE ${'a'.repeat(MAX_BRIEF_CHARS - 12)}` });
    await h.brief(job.id, `${'b'.repeat(MAX_BRIEF_CHARS - 12)} NEWEST-WORD`);
    const text = await h.advance(job.id).then(() => prompt(fx.home, job.id, 'planner'));
    expect(text).toContain('FIRST-LINE');
    expect(text).toContain('NEWEST-WORD');
    expect(text).toMatch(/\[truncated: \d+ characters from the middle/);
  });
});

describe('updating a brief', () => {
  it('appends a dated update that agents starting later are told, and leaves the earlier text as it was', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home, () => new Date('2026-12-05T10:30:00.000Z'));
    const job = await h.create({ repo: fx.repo, title: 'Add login', runner: 'stub', brief: BRIEF });
    await h.advance(job.id);
    const before = await prompt(fx.home, job.id, 'planner');
    const { posted } = await h.brief(job.id, 'The user now also wants rate limiting on the email links.');
    const file = await jobFile(fx.home, job.id, 'brief.md');
    expect(file).toBe(`${BRIEF}\n\n## Update 2026-12-05T10:30:00.000Z\n\nThe user now also wants rate limiting on the email links.\n`);
    expect(posted).toBe(false);
    expect(await jobFile(fx.home, job.id, 'notes.md')).toContain('brief updated');
    expect(before).not.toContain('rate limiting');
    await h.advance(job.id);
    const reviewer = await prompt(fx.home, job.id, 'plan-reviewer');
    expect(reviewer).toContain('no passwords, ever');
    expect(reviewer).toContain('## Update 2026-12-05T10:30:00.000Z');
    expect(reviewer).toContain('rate limiting on the email links');
  });

  it('starts a brief for a job that had none', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home, () => new Date('2026-12-05T10:30:00.000Z'));
    const job = await h.create({ repo: fx.repo, title: 'Plain', runner: 'stub' });
    await h.brief(job.id, 'Use the existing mailer.');
    expect(await jobFile(fx.home, job.id, 'brief.md')).toBe('## Update 2026-12-05T10:30:00.000Z\n\nUse the existing mailer.\n');
  });

  it('posts the update to the team discussion as the harness once the job has a team', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Add login', runner: 'stub', brief: BRIEF });
    const bus = openBus(fx.home, job.id);
    await bus.createTeam(buildManifest(job.id, [{ id: 'builder', role: 'builder' }], new Date()));
    const { posted } = await h.brief(job.id, 'Skip the admin pages.');
    expect(posted).toBe(true);
    const { messages } = await bus.readDiscussion();
    expect(messages).toEqual([expect.objectContaining({ type: 'TeamChat', from: 'harness', to: 'all', payload: { text: expect.stringContaining('Skip the admin pages.') } })]);
    expect(await jobFile(fx.home, job.id, 'notes.md')).toContain('posted to the team discussion');
  });

  it('refuses a job that has ended, an empty update and one past the limit', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Soon done', runner: 'stub', brief: BRIEF });
    await expect(h.brief(job.id, '   ')).rejects.toThrow(/needs text/);
    await expect(h.brief(job.id, 'x'.repeat(MAX_BRIEF_CHARS + 1))).rejects.toThrow(/at most 20000/);
    await h.run(job.id);
    await expect(h.brief(job.id, 'Too late.')).rejects.toThrow(/has ended \(done\)/);
    const cancelled = await h.create({ repo: fx.repo, title: 'Dropped', runner: 'stub' });
    await h.cancel(cancelled.id);
    await expect(h.brief(cancelled.id, 'Too late.')).rejects.toThrow(/has ended \(cancelled\)/);
    expect(await exists(join(fx.home, 'state', 'jobs', cancelled.id, 'brief.md'))).toBe(false);
    expect(await jobFile(fx.home, job.id, 'brief.md')).toBe(`${BRIEF}\n`);
  });

  it('works on a parked job, which is not over', async () => {
    const fx = await fixture();
    const h = harnessFor(fx.home);
    const job = await h.create({ repo: fx.repo, title: 'Held', runner: 'stub', planFirst: true });
    expect((await h.run(job.id)).phase).toBe('need_human');
    await h.brief(job.id, 'Hold the scope to the API.');
    expect(await jobFile(fx.home, job.id, 'brief.md')).toContain('Hold the scope to the API.');
  });
});

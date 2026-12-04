import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildManifest, openBus, renderTeamProtocol } from '../src/index.js';
import { clock, tempHome } from './helpers.js';

const members = [
  { id: 'ana', role: 'builder' },
  { id: 'bo', role: 'helper' },
  { id: 'cy', role: 'helper' },
];

async function teamOf(job = 'job-1', who = members) {
  const home = await tempHome();
  const bus = openBus(home, job, clock());
  await bus.createTeam(buildManifest(job, who, new Date('2026-12-02T09:00:00Z')));
  return { home, bus };
}

describe('team manifest', () => {
  it('makes the builder lead by default and requires a lead to be a member', () => {
    const now = new Date('2026-12-02T09:00:00Z');
    expect(buildManifest('j', members, now).lead).toBe('ana');
    expect(buildManifest('j', members, now, 'bo').lead).toBe('bo');
    expect(() => buildManifest('j', members, now, 'zed')).toThrow(/lead must be a member/);
    expect(() => buildManifest('j', [{ id: 'bo', role: 'helper' }], now)).toThrow(/no builder/);
  });

  it('is set once per job', async () => {
    const { bus } = await teamOf();
    await expect(bus.createTeam(buildManifest('job-1', members, new Date()))).rejects.toThrow(/already has a team/);
    await expect(bus.createTeam(buildManifest('other', members, new Date()))).rejects.toThrow(/not job-1/);
  });
});

describe('message bus', () => {
  it('delivers to the inbox of the recipient and keeps order', async () => {
    const { bus } = await teamOf();
    const first = await bus.chat('ana', 'bo', 'take the parser');
    const second = await bus.chat('cy', 'bo', 'schema is in contracts');
    await bus.send({ type: 'Assign', from: 'harness', to: 'bo', payload: { phase: 'build', instructions: 'do it' } });
    expect(first.id).toMatch(/^[0-9a-f]{12}$/);
    const inbox = await bus.read('bo');
    expect(inbox.messages.map((m) => m.type)).toEqual(['TeamChat', 'TeamChat', 'Assign']);
    expect(inbox.messages[0]).toMatchObject({ from: 'ana', to: 'bo', jobId: 'job-1', payload: { text: 'take the parser' } });
    expect((await bus.read('ana')).messages).toEqual([]);
    expect((await bus.read('bo', { since: first.id })).messages.map((m) => m.id)).toContain(second.id);
    expect((await bus.read('bo', { since: first.id })).messages).toHaveLength(2);
    await expect(bus.read('bo', { since: 'ffffffffffff' })).rejects.toThrow(/no message/);
  });

  it('refuses to deliver to an agent outside the job, which is how jobs stay apart', async () => {
    const a = await teamOf('job-a', members);
    await expect(a.bus.chat('ana', 'dee', 'hi')).rejects.toThrow(/dee is not on job job-a's team/);
    const b = await teamOf('job-b', [{ id: 'dee', role: 'builder' }, { id: 'eve', role: 'helper' }]);
    await expect(b.bus.chat('dee', 'bo', 'hi')).rejects.toThrow(/bo is not on job job-b's team/);
    await expect(b.bus.chat('bo', 'dee', 'hi')).rejects.toThrow(/bo is not on job job-b's team/);
    await expect(b.bus.read('ana')).rejects.toThrow(/not on job job-b's team/);
    expect((await b.bus.read('dee')).messages).toEqual([]);
  });

  it('refuses sending to a job that has no team', async () => {
    const bus = openBus(await tempHome(), 'empty');
    await expect(bus.chat('a', 'b', 'x')).rejects.toThrow(/no team yet/);
  });

  it('enforces who may send each type', async () => {
    const { bus } = await teamOf();
    await expect(bus.send({ type: 'Assign', from: 'ana', to: 'bo', payload: { phase: 'build', instructions: 'x' } })).rejects.toThrow(/cannot come from ana/);
    await expect(bus.chat('ana', 'ana', 'x')).rejects.toThrow(/cannot message itself/);
    await expect(bus.chat('ana', 'harness', 'x')).rejects.toThrow(/cannot go to harness/);
    await bus.send({ type: 'NeedHuman', from: 'ana', to: 'harness', payload: { question: 'which db?' } });
    await bus.send({ type: 'HumanAnswer', from: 'user', to: 'ana', payload: { answer: 'sqlite' } });
    expect((await bus.read('harness')).messages.map((m) => m.type)).toEqual(['NeedHuman']);
    expect((await bus.read('ana')).messages.map((m) => m.type)).toEqual(['HumanAnswer']);
  });

  it('takes a progress line from a member to the harness and from no one else', async () => {
    const { bus } = await teamOf();
    await bus.send({ type: 'Progress', from: 'ana', to: 'harness', payload: { status: 'working', text: 'parser done' } });
    await bus.send({ type: 'Progress', from: 'bo', to: 'harness', payload: { status: 'blocked', text: 'no network' } });
    expect((await bus.read('harness')).messages.map((m) => m.type === 'Progress' && [m.from, m.payload.status, m.payload.text])).toEqual([
      ['ana', 'working', 'parser done'],
      ['bo', 'blocked', 'no network'],
    ]);
    await expect(bus.send({ type: 'Progress', from: 'harness', to: 'ana', payload: { status: 'working', text: 'x' } })).rejects.toThrow(/cannot come from harness/);
    await expect(bus.send({ type: 'Progress', from: 'ana', to: 'bo', payload: { status: 'working', text: 'x' } })).rejects.toThrow(/cannot go to bo/);
    await expect(bus.send({ type: 'Progress', from: 'ana', to: 'harness', payload: { status: 'working', text: '' } })).rejects.toThrow();
  });

  it('posts to the discussion for everyone and rejects outsiders', async () => {
    const { bus } = await teamOf();
    await bus.discuss('bo', 'parser done');
    await bus.discuss('harness', 'moving to review');
    await expect(bus.discuss('mallory', 'hi')).rejects.toThrow(/cannot post/);
    const { messages } = await bus.readDiscussion();
    expect(messages.map((m) => [m.from, m.to])).toEqual([['bo', 'all'], ['harness', 'all']]);
    expect((await bus.readDiscussion({ since: messages[0]?.id ?? '' })).messages).toHaveLength(1);
  });

  it('keeps every line whole when many writers append at once, in this process and in others', async () => {
    const { bus, home } = await teamOf();
    await Promise.all(Array.from({ length: 60 }, (_, i) => bus.chat('ana', 'bo', `msg ${i} ${'x'.repeat(2000)}`)));
    const here = await bus.read('bo');
    expect(here.malformed).toEqual([]);
    expect(here.messages).toHaveLength(60);

    const src = new URL('../../memory/src/append-line.ts', import.meta.url).pathname;
    const file = join(home, 'state', 'jobs', 'job-1', 'a2a', 'discussion.jsonl');
    const script = `import { appendLine } from ${JSON.stringify(src)};
      const id = process.argv[1];
      await Promise.all(Array.from({ length: 25 }, (_, i) => appendLine(${JSON.stringify(file)}, JSON.stringify({ id, i, pad: 'y'.repeat(3000) }))));`;
    await Promise.all(
      Array.from({ length: 4 }, (_, k) => new Promise<void>((resolve, reject) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', script, String(k)], { stdio: 'inherit' });
        p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`child exited ${c}`))));
      })),
    );
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(100);
    for (const l of lines) expect(JSON.parse(l).pad.length).toBe(3000);
  });
});

describe('team protocol', () => {
  it('names the lead, the team, the inbox and the broadcast channel', async () => {
    const { bus } = await teamOf();
    const text = renderTeamProtocol(await bus.team(), 'bo');
    expect(text).toContain('Lead: ana.');
    expect(text).toContain('The builder leads by default');
    expect(text).toContain('ana (builder), bo (helper), cy (helper)');
    expect(text).toContain('state/jobs/job-1/a2a/inbox/bo.jsonl');
    expect(text).toContain('state/jobs/job-1/a2a/discussion.jsonl');
    expect(text).toContain('Read the discussion: state/jobs/job-1/a2a/discussion.jsonl');
    expect(text).toContain('You are bo.');
    expect(text.split('\n').length).toBeLessThan(22);
  });

  it('tells the agent to report progress to the harness, with the line to append, and to flag a real blocker', async () => {
    const { bus } = await teamOf();
    const text = renderTeamProtocol(await bus.team(), 'bo');
    expect(text).toContain('append one Progress line to state/jobs/job-1/a2a/inbox/harness.jsonl');
    expect(text).toContain('"from":"bo","to":"harness","jobId":"job-1"');
    expect(text).toContain('post one at each real milestone');
    expect(text).toContain('"status":"blocked"');
  });
});

import { appendFile, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemory } from '@openclaw-mind/memory';
import { describe, expect, it } from 'vitest';
import { runRoutes } from '../src/commands/routes.js';

async function setup() {
  const home = join(await realpath(await mkdtemp(join(tmpdir(), 'mind-cli-routes-'))), 'home');
  const out: string[] = [];
  const run = (o: { kind?: string; orchestrator?: string; json?: boolean }): Promise<number> =>
    runRoutes({ home, kind: o.kind, orchestrator: o.orchestrator, json: o.json ?? false }, (l) => void out.push(l));
  const { routing } = openMemory(home);
  const record = (over: Record<string, unknown> = {}) =>
    routing.record({ orchestrator: 'banner', kind: 'research', task: 't', lane: 'helper', model: 'haiku', outcome: 'worked', corrected: false, ...over } as never);
  return { out, run, record, routing };
}

describe('mind routes', () => {
  it('says so when nothing is recorded', async () => {
    const { run, out } = await setup();
    expect(await run({})).toBe(0);
    expect(out).toEqual(['No routing records yet.']);
  });

  it('lists the known kinds, or advises on one kind', async () => {
    const { run, out, record } = await setup();
    await record();
    await record();
    await record({ kind: 'job-search' });
    await run({});
    expect(out.join('\n')).toMatch(/^research {2}2 records.*\njob-search {2}1 record/);
    out.length = 0;
    await run({ kind: 'research' });
    expect(out[0]).toBe('Use helper on haiku. Over the newest 2 "research" records:\n- helper on haiku: 2 of 2 worked (100%), 0 corrected');
    out.length = 0;
    await run({ kind: 'repo-change' });
    expect(out).toEqual(['No record yet, the default rule applies.']);
  });

  it('prints JSON, and filters by orchestrator', async () => {
    const { run, out, record } = await setup();
    await record();
    await record({ orchestrator: 'other', lane: 'job', model: 'opus' });
    await run({ kind: 'research', json: true });
    expect(JSON.parse(out.join('\n'))).toMatchObject({ kind: 'research', considered: 2 });
    out.length = 0;
    await run({ json: true, orchestrator: 'other' });
    expect(JSON.parse(out.join('\n'))).toMatchObject({ kinds: [{ kind: 'research', count: 1 }] });
  });

  it('reports skipped malformed lines', async () => {
    const { run, out, record, routing } = await setup();
    await record();
    await appendFile(routing.file, 'oops\n');
    await run({});
    expect(out.at(-1)).toBe('(skipped 1 malformed line(s))');
  });
});

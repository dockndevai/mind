import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPolicy } from '@openclaw-mind/policy';
import { beforeEach, describe, expect, it } from 'vitest';
import { dockerCleanup, type DockerRun } from '../src/index.js';

interface FakeImage { repo: string; tag: string; id: string; size: string }
const img = (repo: string, tag: string, id: string, size = '1GB'): FakeImage => ({ repo, tag, id: `sha256:${id}`, size });

/** A Docker with these images. `served` names the repositories whose registry still has them. */
function fakeDocker() {
  const state = {
    images: [
      img('node', '24', 'aaa', '1.62GB'),
      img('quay.io/keycloak/keycloak', '26.8.1', 'bbb', '751MB'),
      img('my-app', 'local', 'ccc'),
      img('registry.k8s.io/pause', '3.10', 'ddd'),
      img('postgres', '17', 'eee'),
      img('<none>', '<none>', 'fff'),
    ],
    used: ['sha256:eee'],
    served: ['node', 'quay.io/keycloak/keycloak', 'postgres', 'registry.k8s.io/pause'],
    calls: [] as string[],
  };
  const run: DockerRun = async (args) => {
    const line = args.join(' ');
    state.calls.push(line);
    if (args[0] === 'images') return state.images.map((i) => JSON.stringify({ ID: i.id, Repository: i.repo, Tag: i.tag, Digest: i.repo === '<none>' ? '<none>' : i.id, Size: i.size })).join('\n');
    if (args[0] === 'ps') return state.used.map((_, n) => `c${n}`).join('\n');
    if (args[0] === 'container') return state.used.join('\n');
    if (args[0] === 'manifest') {
      if (state.served.includes((args[2] ?? '').split('@')[0] ?? '')) return '{}';
      throw new Error('denied');
    }
    if (args[0] === 'system') return `Images\t${state.images.length}GB\nContainers\t1kB`;
    if (args[0] === 'image' && args[1] === 'rm') {
      state.images = state.images.filter((i) => `${i.repo}:${i.tag}` !== args[2]);
      return '';
    }
    throw new Error(`unexpected: ${line}`);
  };
  return { state, run };
}

let home: string;
let clock: Date;
const now = (): Date => clock;
const answer = async (id: string | undefined, word: string): Promise<unknown> => (await openPolicy(home, { now }).approvals()).resolve(id ?? '', word);
const removals = (calls: string[]): string[] => calls.filter((c) => /\b(rm|rmi|prune)\b/.test(c));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'mind-docker-'));
  clock = new Date('2026-12-27T08:00:00.000Z');
});

describe('dockerCleanup', () => {
  it('first lists only unused images that can be downloaded again, says why the rest stay, and removes nothing', async () => {
    const { state, run } = fakeDocker();
    const r = await dockerCleanup(home, run, now);
    expect(r.outcome).toBe('waiting');
    expect(r.images).toEqual([{ ref: 'node:24', size: '1.62GB' }, { ref: 'quay.io/keycloak/keycloak:26.8.1', size: '751MB' }]);
    expect(Object.fromEntries((r.kept ?? []).map((k) => [k.ref, k.why]))).toMatchObject({
      'my-app:local': expect.stringContaining('built here'),
      'postgres:17': 'a container uses it',
      'registry.k8s.io/pause:3.10': 'it is part of Docker Desktop',
    });
    expect((await dockerCleanup(home, run, now)).approvalId).toBe(r.approvalId);
    expect(removals(state.calls)).toEqual([]);
  });

  it('after a yes removes exactly those images, without force, and only once', async () => {
    const { state, run } = fakeDocker();
    await answer((await dockerCleanup(home, run, now)).approvalId, 'approve');
    const done = await dockerCleanup(home, run, now);
    expect(done).toMatchObject({ outcome: 'done', removed: ['node:24', 'quay.io/keycloak/keycloak:26.8.1'], notRemoved: [] });
    expect(removals(state.calls)).toEqual(['image rm node:24', 'image rm quay.io/keycloak/keycloak:26.8.1']);

    // The same image is back later: the old yes does not cover it.
    state.images.push(img('node', '24', 'aaa'), img('quay.io/keycloak/keycloak', '26.8.1', 'bbb'));
    expect((await dockerCleanup(home, run, now)).outcome).toBe('waiting');
    expect(removals(state.calls)).toHaveLength(2);
  });

  it('leaves an approved image that came into use or changed after the question', async () => {
    const { state, run } = fakeDocker();
    await answer((await dockerCleanup(home, run, now)).approvalId, 'approve');
    state.used.push('sha256:aaa');
    state.images = state.images.map((i) => (i.id === 'sha256:bbb' ? { ...i, id: 'sha256:new' } : i));
    const done = await dockerCleanup(home, run, now);
    expect(done.removed).toEqual([]);
    expect(done.notRemoved?.map((n) => n.why)).toEqual(['a container uses it', expect.stringContaining('has changed')]);
    expect(removals(state.calls)).toEqual([]);
  });

  it('removes nothing after a no, and asks again when the yes is over an hour old', async () => {
    const { state, run } = fakeDocker();
    await answer((await dockerCleanup(home, run, now)).approvalId, 'deny');
    expect((await dockerCleanup(home, run, now)).outcome).toBe('declined');
    await answer((await dockerCleanup(home, run, now)).approvalId, 'approve');
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await dockerCleanup(home, run, now)).outcome).toBe('waiting');
    expect(removals(state.calls)).toEqual([]);
  });

  it('keeps everything when no registry answers', async () => {
    const { state, run } = fakeDocker();
    state.served = [];
    expect((await dockerCleanup(home, run, now)).outcome).toBe('nothing');
  });
});

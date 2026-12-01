import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check, parseVerdict, sectionBody } from '../src/checks.js';
import { fixture } from './helpers.js';

const PLAN = `# Plan

## Goal
Make it work.

## Acceptance
- tests pass

## Files likely touched
- src/a.ts

## Test commands
- npm test

## Out of scope
- docs

## Agents needed
- none
`;

async function dir(files: Record<string, string>): Promise<string> {
  const { root } = await fixture();
  const d = join(root, 'job');
  await mkdir(d, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(d, name, '..'), { recursive: true });
    await writeFile(join(d, name), text);
  }
  return d;
}

describe('sections', () => {
  it('finds a section by heading, case and punctuation aside, up to the next heading of its level', () => {
    expect(sectionBody('## Goal:\nx\ny\n### sub\nz\n## Next\nq', 'goal')).toBe('x\ny\n### sub\nz');
    expect(sectionBody('# T\n## **Test commands**\n- npm test', 'Test commands')).toBe('- npm test');
    expect(sectionBody('## Goal\n```\n## Not a heading\n```\nafter', 'Goal')).toContain('after');
    expect(sectionBody('## Other\nx', 'Goal')).toBeUndefined();
  });
});

describe('verdict', () => {
  it('reads the first non-empty line only', () => {
    expect(parseVerdict('verdict: pass\n\nfine')).toEqual({ verdict: 'pass', critique: 'fine' });
    expect(parseVerdict('\n  Verdict: NEED-HUMAN \nwhy')).toEqual({ verdict: 'need-human', critique: 'why' });
    expect(parseVerdict('Looks good.\nverdict: pass')).toBeUndefined();
    expect(parseVerdict('verdict: maybe')).toBeUndefined();
    expect(parseVerdict('verdict: pass but')).toBeUndefined();
    expect(parseVerdict('')).toBeUndefined();
  });
});

describe('check', () => {
  it('passes a complete plan', async () => {
    expect(await check(await dir({ 'plan.md': PLAN }), 'plan')).toEqual({ ok: true, missing: [] });
  });

  it('names every missing or empty plan section', async () => {
    const text = PLAN.replace('## Acceptance\n- tests pass\n', '## Acceptance\n').replace(/## Out of scope\n- docs\n\n/, '');
    const r = await check(await dir({ 'plan.md': text }), 'plan');
    expect(r.ok).toBe(false);
    expect(r.missing).toEqual(['plan.md: section "Acceptance"', 'plan.md: section "Out of scope"']);
  });

  it('names a missing plan file', async () => {
    expect(await check(await dir({}), 'plan')).toEqual({ ok: false, missing: ['plan.md'] });
    expect((await check(await dir({ 'plan.md': '  \n' }), 'plan')).missing).toEqual(['plan.md']);
  });

  it('reports a malformed Agents needed section with its problems', async () => {
    const r = await check(await dir({ 'plan.md': PLAN.replace('- none', '- a: tier=low') }), 'plan');
    expect(r.ok).toBe(false);
    expect(r.missing[0]).toMatch(/plan\.md: Agents needed: line \d+ \(a\): skills/);
  });

  it('requires a verdict first line in plan-review.md and review.md', async () => {
    expect(await check(await dir({ 'plan-review.md': 'verdict: fail\n\nvague' }), 'plan_review')).toEqual({ ok: true, missing: [], verdict: 'fail', critique: 'vague' });
    const bad = await check(await dir({ 'review.md': 'Ship it.' }), 'review');
    expect(bad).toMatchObject({ ok: false, noVerdict: true });
    expect(bad.missing[0]).toMatch(/first line must be "verdict: pass"/);
    expect(await check(await dir({}), 'review')).toEqual({ ok: false, missing: ['review.md'], noVerdict: true });
  });

  it('requires the QA sections and the result sections', async () => {
    const qa = '## Smoke\na\n## Regression\nb\n## Manual\nc\n## Automation\nd\n';
    expect((await check(await dir({ 'qa.md': qa }), 'test')).ok).toBe(true);
    expect((await check(await dir({ 'qa.md': qa.replace('## Manual\nc\n', '') }), 'test')).missing).toEqual(['qa.md: section "Manual"']);
    expect((await check(await dir({ 'result.md': '## Summary\nx\n' }), 'execute')).missing).toEqual(['result.md: section "Actions"']);
  });

  it('requires one non-empty notes file per hired helper at build', async () => {
    const team = JSON.stringify({ jobId: 'j', members: [{ id: 'builder', role: 'builder' }, { id: 'hire-a', role: 'helper' }, { id: 'sam', role: 'helper' }], lead: 'builder', createdAt: '2026-12-02T09:00:00.000Z' });
    const files = { 'a2a/team.json': team, 'helpers/hire-a.md': 'notes', 'helpers/sam.md': '  \n' };
    expect(await check(await dir(files), 'build')).toEqual({ ok: false, missing: ['helpers/sam.md'], blame: ['sam'] });
    expect((await check(await dir({ ...files, 'helpers/sam.md': 'x' }), 'build')).ok).toBe(true);
  });
});

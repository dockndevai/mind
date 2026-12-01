import { describe, expect, it } from 'vitest';
import { renderHiringHistory, renderLessons, renderPriorExperience } from '../src/index.js';
import { entry } from './helpers.js';

describe('renderers', () => {
  it('renders prior experience one line per entry, FAIL for anything not completed', () => {
    const out = renderPriorExperience([
      entry({ job: 'j1', role: 'planner', skills: ['sql', 'review'], outputLines: 42, planRounds: 2 }),
      entry({ job: 'j2', role: 'coder', skills: [], outputLines: 0, planRounds: 0, outcome: 'plan_rejected' }),
    ]);
    expect(out).toBe(
      '[pass] job=j1 role=planner skills=sql,review output=42 lines plan_rounds=2\n' +
        '[FAIL] job=j2 role=coder skills=none output=0 lines plan_rounds=0',
    );
  });

  it('renders hiring history with the model and scope', () => {
    expect(renderHiringHistory([entry({ job: 'j3', role: 'designer', model: 'sonnet', skills: ['css'], scope: 'job', outcome: 'failed' })])).toBe(
      '[FAIL] job=j3 role=designer model=sonnet skills=css scope=job',
    );
  });

  it('renders lessons as bullets', () => {
    expect(renderLessons([{ text: 'a', addedAt: '2026-12-02T10:00:00.000Z' }, { text: 'b', addedAt: '2026-12-02T10:00:00.000Z' }])).toBe('- a\n- b');
  });

  it('returns an empty string when there is nothing to say', () => {
    expect(renderPriorExperience([])).toBe('');
    expect(renderHiringHistory([])).toBe('');
    expect(renderLessons([])).toBe('');
  });
});

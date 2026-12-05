import { describe, expect, it } from 'vitest';
import { edgeSchema, ENTITY_TYPES, ENTITY_TYPE_NAMES, entityId, entityIdSchema, nodeSchema, parseEntityId, RELATIONS, splitEntityId } from '../src/index.js';

describe('the entity types', () => {
  it('each has its own prefix, a documented id format and a source', () => {
    const prefixes = ENTITY_TYPE_NAMES.map((t) => ENTITY_TYPES[t].prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const t of ENTITY_TYPE_NAMES) {
      expect(ENTITY_TYPES[t].idFormat.startsWith(ENTITY_TYPES[t].prefix)).toBe(true);
      expect(ENTITY_TYPES[t].source).not.toBe('');
    }
    expect(ENTITY_TYPE_NAMES).not.toContain('Person');
    expect(ENTITY_TYPE_NAMES).not.toContain('Tool');
  });

  it('ids are parsed at the boundary, by the type\'s own key shape', () => {
    expect(splitEntityId('job:20261205-add-a-thing-1a2b')).toEqual({ type: 'Job', key: '20261205-add-a-thing-1a2b' });
    expect(splitEntityId('repo:/Users/me/work/shop')?.type).toBe('Repo');
    expect(splitEntityId('issue:acme/shop#7')?.type).toBe('Issue');
    expect(splitEntityId('route:2026-12-05T10:00:00.000Z')?.type).toBe('Route');
    expect(splitEntityId('approval:ap_1a2b3c4d')?.type).toBe('Approval');
    for (const bad of ['', 'job:', 'job', 'thing:1', 'repo:relative/path', 'issue:acme/shop', 'approval:1234', 'job:a\nb', `job:${'x'.repeat(700)}`]) expect(splitEntityId(bad), bad).toBeUndefined();
    expect(parseEntityId('skill:tdd')).toBe('skill:tdd');
    expect(parseEntityId('skill:Not Valid')).toBeUndefined();
    expect(() => entityId('Repo', 'nope')).toThrow();
    expect(entityIdSchema.safeParse('project:shop').success).toBe(true);
  });
});

describe('the relations', () => {
  it('only join types that exist, and each name appears once', () => {
    expect(new Set(RELATIONS.map((r) => r.name)).size).toBe(RELATIONS.length);
    for (const r of RELATIONS) for (const t of [...r.from, ...r.to]) expect(ENTITY_TYPE_NAMES).toContain(t);
  });

  it('an edge must fit its relation, and a node its id', () => {
    expect(edgeSchema.safeParse({ from: 'job:j1', to: 'repo:/r', relation: 'works_on' }).success).toBe(true);
    expect(edgeSchema.safeParse({ from: 'repo:/r', to: 'job:j1', relation: 'works_on' }).success).toBe(false);
    expect(edgeSchema.safeParse({ from: 'job:j1', to: 'repo:/r', relation: 'friends_with' }).success).toBe(false);
    expect(edgeSchema.safeParse({ from: 'lesson:ada:0123456789', to: 'route:2026-12-05T10:00:00.000Z', relation: 'learned_from' }).success).toBe(true);
    expect(nodeSchema.safeParse({ id: 'job:j1', type: 'Repo', label: 'x' }).success).toBe(false);
    expect(nodeSchema.parse({ id: 'job:j1', type: 'Job', label: 'x' }).props).toEqual({});
  });
});

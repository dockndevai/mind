import { describe, expect, it } from 'vitest';
import { appearanceFor, hashString } from '../src/office/web/appearance.js';
import { DESKS, ENTRY, findPath, isWalkable, LOUNGE_SPOTS, pathIsClear, WATCHER_STATION } from '../src/office/web/geometry.js';

describe('floor plan routes', () => {
  const seats = [...DESKS.map((d) => d.seat), WATCHER_STATION.seat, ...LOUNGE_SPOTS];

  it('has walkable floor at the door, every seat and every lounge spot', () => {
    for (const p of [ENTRY, ...seats]) expect(isWalkable(p), JSON.stringify(p)).toBe(true);
  });

  it('routes from the door to every seat, and back, without crossing furniture', () => {
    for (const seat of seats) {
      const there = findPath(ENTRY, seat);
      expect(pathIsClear(there), `to ${JSON.stringify(seat)}`).toBe(true);
      expect(there.at(-1)).toEqual(seat);
      expect(pathIsClear(findPath(seat, ENTRY))).toBe(true);
    }
  });

  it('walks around a desk rather than through it', () => {
    const rowB = DESKS[0]!.seat;
    const rowA = DESKS[5]!.seat;
    const path = findPath(rowB, rowA);
    expect(path.length).toBeGreaterThan(2);
    expect(pathIsClear(path)).toBe(true);
  });

  it('routes from one seat to a neighbour in the same row', () => {
    const path = findPath(DESKS[0]!.seat, DESKS[4]!.seat);
    expect(pathIsClear(path)).toBe(true);
  });
});

describe('appearanceFor', () => {
  it('is stable for an id and differs between ids', () => {
    expect(appearanceFor('maren')).toEqual(appearanceFor('maren'));
    const looks = new Set(['maren', 'otto', 'juno', 'argus', 'quill', 'docs-scribe'].map((id) => appearanceFor(id).body));
    expect(looks.size).toBeGreaterThanOrEqual(4);
    expect(hashString('a')).not.toBe(hashString('b'));
  });
});

/** The office floor plan and the walking routes through it. Pure data and math, no drawing. */

export interface Point {
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const WORLD = { w: 1000, h: 640 } as const;
const CELL = 20;
const COLS = WORLD.w / CELL;
const ROWS = WORLD.h / CELL;
const CLEARANCE = 4;

export const WALL_TOP = 112;
export const WALL_BOTTOM = 612;
export const DOOR_GAP = { x1: 88, x2: 152 } as const;
/** Just inside the door. Agents walk from here to their seat and back. */
export const ENTRY: Point = { x: 120, y: 592 };
/** Outside the building, beyond the bottom edge of the room. */
export const OUTSIDE: Point = { x: 120, y: 690 };

export interface Workstation {
  /** The desk with its monitor, for drawing. */
  desk: Rect;
  /** Where an agent stands to use it. */
  seat: Point;
}

const DESK_W = 116;
const DESK_H = 50;
const deskAt = (cx: number, y: number): Workstation => ({
  desk: { x: cx - DESK_W / 2, y, w: DESK_W, h: DESK_H },
  seat: { x: cx, y: y + DESK_H + 32 },
});

const COLUMNS = [130, 280, 430, 580, 730];
/** Ordered from the door outward: the row nearest the door fills first. */
export const DESKS: readonly Workstation[] = [
  ...COLUMNS.map((cx) => deskAt(cx, 376)),
  ...COLUMNS.map((cx) => deskAt(cx, 176)),
];

export const WATCHER_STATION: Workstation = {
  desk: { x: 842, y: 172, w: 136, h: 58 },
  seat: { x: 910, y: 262 },
};

/** Where agents stand when every desk is taken. */
export const LOUNGE_SPOTS: readonly Point[] = [
  { x: 690, y: 520 },
  { x: 746, y: 520 },
  { x: 802, y: 520 },
  { x: 880, y: 540 },
  { x: 940, y: 520 },
  { x: 940, y: 470 },
];

export const SOFA: Rect = { x: 660, y: 556, w: 190, h: 50 };
export const COFFEE: Rect = { x: 880, y: 392, w: 70, h: 44 };
export const PLANTS: readonly Point[] = [
  { x: 36, y: 168 },
  { x: 36, y: 396 },
  { x: 962, y: 340 },
  { x: 962, y: 590 },
];
const PLANT_R = 20;

const withMonitor = (d: Rect): Rect => ({ x: d.x, y: d.y - 24, w: d.w, h: d.h + 24 });
const around = (p: Point, r: number): Rect => ({ x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 });

export const OBSTACLES: readonly Rect[] = [
  { x: 0, y: 0, w: WORLD.w, h: WALL_TOP },
  { x: 0, y: WALL_BOTTOM, w: DOOR_GAP.x1, h: WORLD.h - WALL_BOTTOM },
  { x: DOOR_GAP.x2, y: WALL_BOTTOM, w: WORLD.w - DOOR_GAP.x2, h: WORLD.h - WALL_BOTTOM },
  ...DESKS.map((d) => withMonitor(d.desk)),
  withMonitor(WATCHER_STATION.desk),
  SOFA,
  COFFEE,
  ...PLANTS.map((p) => around(p, PLANT_R)),
];

const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A cell is blocked when it, grown by a body's clearance, touches furniture. */
const blocked = new Uint8Array(COLS * ROWS);
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const cell: Rect = { x: c * CELL - CLEARANCE, y: r * CELL - CLEARANCE, w: CELL + CLEARANCE * 2, h: CELL + CLEARANCE * 2 };
    blocked[r * COLS + c] = OBSTACLES.some((o) => intersects(cell, o)) ? 1 : 0;
  }
}

const cellOf = (p: Point): [number, number] => [
  Math.min(COLS - 1, Math.max(0, Math.floor(p.x / CELL))),
  Math.min(ROWS - 1, Math.max(0, Math.floor(p.y / CELL))),
];
const isBlockedCell = (c: number, r: number): boolean => c < 0 || r < 0 || c >= COLS || r >= ROWS || blocked[r * COLS + c] === 1;

/** True when a point is on walkable floor. */
export function isWalkable(p: Point): boolean {
  return !isBlockedCell(...cellOf(p));
}

function lineClear(a: Point, b: Point): boolean {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4);
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    if (!isWalkable({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })) return false;
  }
  return true;
}

function nearestFree(c: number, r: number): [number, number] {
  if (!isBlockedCell(c, r)) return [c, r];
  for (let d = 1; d < 8; d++) {
    for (let dr = -d; dr <= d; dr++) {
      for (let dc = -d; dc <= d; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) === d && !isBlockedCell(c + dc, r + dr)) return [c + dc, r + dr];
      }
    }
  }
  return [c, r];
}

/** A* over the floor grid with 8-way moves that never cut a corner, then pulled straight where the line is clear. */
export function findPath(from: Point, to: Point): Point[] {
  const [sc, sr] = nearestFree(...cellOf(from));
  const [gc, gr] = nearestFree(...cellOf(to));
  const idx = (c: number, r: number): number => r * COLS + c;
  const g = new Map<number, number>([[idx(sc, sr), 0]]);
  const parent = new Map<number, number>();
  const open: Array<{ i: number; f: number }> = [{ i: idx(sc, sr), f: 0 }];
  const h = (c: number, r: number): number => {
    const dx = Math.abs(c - gc);
    const dy = Math.abs(r - gr);
    return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
  };
  const closed = new Set<number>();
  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const cur = open.shift();
    if (!cur || closed.has(cur.i)) continue;
    closed.add(cur.i);
    const c = cur.i % COLS;
    const r = Math.floor(cur.i / COLS);
    if (c === gc && r === gr) break;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nc = c + dc;
        const nr = r + dr;
        if (isBlockedCell(nc, nr)) continue;
        if (dc !== 0 && dr !== 0 && (isBlockedCell(c + dc, r) || isBlockedCell(c, r + dr))) continue;
        const ni = idx(nc, nr);
        const cost = (g.get(cur.i) ?? 0) + (dc !== 0 && dr !== 0 ? Math.SQRT2 : 1);
        if (cost < (g.get(ni) ?? Infinity)) {
          g.set(ni, cost);
          parent.set(ni, cur.i);
          open.push({ i: ni, f: cost + h(nc, nr) });
        }
      }
    }
  }
  const cells: Point[] = [];
  for (let i: number | undefined = idx(gc, gr); i !== undefined; i = parent.get(i)) {
    cells.push({ x: (i % COLS) * CELL + CELL / 2, y: Math.floor(i / COLS) * CELL + CELL / 2 });
    if (i === idx(sc, sr)) break;
  }
  cells.reverse();
  const waypoints = [from, ...cells.slice(1, -1), to];
  const out: Point[] = [from];
  let anchor = 0;
  while (anchor < waypoints.length - 1) {
    let next = waypoints.length - 1;
    while (next > anchor + 1 && !lineClear(waypoints[anchor] as Point, waypoints[next] as Point)) next--;
    out.push(waypoints[next] as Point);
    anchor = next;
  }
  return out;
}

export function pathLength(path: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot((path[i] as Point).x - (path[i - 1] as Point).x, (path[i] as Point).y - (path[i - 1] as Point).y);
  return total;
}

/** Every segment of a path stays on walkable floor. Used by tests and as a runtime sanity check. */
export function pathIsClear(path: readonly Point[]): boolean {
  return path.every((p, i) => i === 0 || lineClear(path[i - 1] as Point, p));
}

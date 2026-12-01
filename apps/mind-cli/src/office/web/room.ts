import type { OfficeAgent } from '@openclaw-mind/contracts';
import { appearanceFor } from './appearance.js';
import type { OfficeChange } from './diff.js';
import {
  drawActor, drawBubble, drawCoffee, drawDesk, drawFrontWall, drawName, drawPlant, drawProps, drawSofa, drawWatcherStation,
  type ActorView, type Facing, type View,
} from './draw.js';
import { COFFEE, DESKS, ENTRY, findPath, LOUNGE_SPOTS, OUTSIDE, PLANTS, SOFA, WATCHER_STATION, type Point } from './geometry.js';
import { initialPhase, transition, type Phase, type PhaseEvent } from './machine.js';

type Seat = { kind: 'desk'; index: number } | { kind: 'watcher' } | { kind: 'lounge'; index: number };
const seatKey = (s: Seat): string => (s.kind === 'watcher' ? 'watcher' : `${s.kind}:${s.index}`);

const WALK_SPEED = 96;
const EASE_DISTANCE = 34;

interface Actor {
  agent: OfficeAgent;
  phase: Phase;
  pos: Point;
  facing: Facing;
  seat: Seat | null;
  path: Point[];
  leg: number;
  walked: number;
  pathLength: number;
  walkClock: number;
  alpha: number;
  bubbleText: string;
  bubbleAlpha: number;
  view: ActorView;
}

function seatPoint(s: Seat): Point {
  if (s.kind === 'desk') return (DESKS[s.index] ?? DESKS[0]!).seat;
  if (s.kind === 'watcher') return WATCHER_STATION.seat;
  return LOUNGE_SPOTS[s.index % LOUNGE_SPOTS.length] as Point;
}

const seatFacing = (s: Seat): Facing => (s.kind === 'lounge' ? 'down' : 'up');

/** Walk from `from` to `to`. Anything outside the room goes through the door first. */
function route(from: Point, to: Point): Point[] {
  const outside = from.y > ENTRY.y + 4;
  const body = findPath(outside ? ENTRY : from, to);
  return outside ? [from, ...body] : body;
}

const length = (path: readonly Point[]): number =>
  path.reduce((sum, p, i) => (i === 0 ? 0 : sum + Math.hypot(p.x - (path[i - 1] as Point).x, p.y - (path[i - 1] as Point).y)), 0);

export class Room {
  private readonly actors = new Map<string, Actor>();
  private readonly taken = new Map<string, string>();
  selectedId: string | null = null;
  reducedMotion = false;
  /** A small room, as on a phone: bubbles would cover each other, so only the ones that need you are shown. */
  compact = false;
  time = 0;

  /** Apply what changed between snapshots. `instant` seats everyone already present without a walk, for the first snapshot. */
  apply(changes: readonly OfficeChange[], instant: boolean): void {
    for (const c of changes) {
      if (c.kind === 'arrive') this.arrive(c.agent, instant);
      else if (c.kind === 'update') this.update(c.agent);
      else this.dispatch(c.agentId, { kind: 'removed' });
    }
  }

  private arrive(agent: OfficeAgent, instant: boolean): void {
    const existing = this.actors.get(agent.id);
    if (existing) {
      // Came back while still on its way out: the machine turns it round at the door.
      existing.agent = agent;
      this.dispatch(agent.id, { kind: 'status', status: agent.status });
      return;
    }
    const actor: Actor = {
      agent, phase: initialPhase(agent.status), pos: { ...OUTSIDE }, facing: 'up', seat: null, path: [], leg: 0, walked: 0, pathLength: 0,
      walkClock: 0, alpha: instant || !this.reducedMotion ? 1 : 0, bubbleText: '', bubbleAlpha: 0,
      view: undefined as unknown as ActorView,
    };
    this.actors.set(agent.id, actor);
    this.sitDown(actor, agent.kind);
    if (instant) {
      actor.pos = { ...seatPoint(actor.seat as Seat) };
      this.dispatch(agent.id, { kind: 'arrivedAtSeat' });
    } else {
      this.walkTo(actor, seatPoint(actor.seat as Seat));
    }
  }

  private update(agent: OfficeAgent): void {
    const actor = this.actors.get(agent.id);
    if (!actor) return;
    actor.agent = agent;
    this.dispatch(agent.id, { kind: 'status', status: agent.status });
  }

  private sitDown(actor: Actor, kind: OfficeAgent['kind']): void {
    const free = (s: Seat): boolean => !this.taken.has(seatKey(s));
    const candidates: Seat[] = [
      ...(kind === 'watcher' ? [{ kind: 'watcher' } as Seat] : []),
      ...DESKS.map((_, index): Seat => ({ kind: 'desk', index })),
      ...LOUNGE_SPOTS.map((_, index): Seat => ({ kind: 'lounge', index })),
    ];
    // With every spot taken the newcomer shares the last lounge spot rather than failing to enter.
    const seat = candidates.find(free) ?? { kind: 'lounge', index: LOUNGE_SPOTS.length - 1 };
    actor.seat = seat;
    this.taken.set(seatKey(seat), actor.agent.id);
  }

  private release(actor: Actor): void {
    if (actor.seat && this.taken.get(seatKey(actor.seat)) === actor.agent.id) this.taken.delete(seatKey(actor.seat));
    actor.seat = null;
  }

  private walkTo(actor: Actor, to: Point): void {
    if (this.reducedMotion) {
      actor.pos = { ...to };
      actor.path = [];
      actor.alpha = 0;
      this.finishWalk(actor);
      return;
    }
    actor.path = route(actor.pos, to);
    actor.leg = 1;
    actor.walked = 0;
    actor.pathLength = length(actor.path);
  }

  private dispatch(id: string, event: PhaseEvent): void {
    const actor = this.actors.get(id);
    if (!actor) return;
    const before = actor.phase;
    actor.phase = transition(before, event);
    const after = actor.phase;
    if (after.kind === 'leaving' && before.kind !== 'leaving') {
      this.release(actor);
      if (this.reducedMotion) {
        actor.path = [];
      } else {
        actor.path = [...route(actor.pos, ENTRY), OUTSIDE];
        actor.leg = 1;
        actor.walked = 0;
        actor.pathLength = length(actor.path);
      }
    } else if (after.kind === 'entering' && before.kind === 'leaving') {
      this.sitDown(actor, actor.agent.kind);
      this.walkTo(actor, seatPoint(actor.seat as Seat));
    } else if (after.kind === 'gone') {
      this.actors.delete(id);
    }
  }

  private finishWalk(actor: Actor): void {
    actor.path = [];
    const id = actor.agent.id;
    if (actor.phase.kind === 'entering') {
      if (actor.seat) {
        actor.pos = { ...seatPoint(actor.seat) };
        actor.facing = seatFacing(actor.seat);
      }
      this.dispatch(id, { kind: 'arrivedAtSeat' });
    } else if (actor.phase.kind === 'leaving') {
      this.dispatch(id, { kind: 'reachedDoor' });
    }
  }

  tick(dt: number): void {
    this.time += dt;
    for (const actor of [...this.actors.values()]) {
      this.walk(actor, dt);
      this.fade(actor, dt);
      this.speak(actor, dt);
    }
  }

  private walk(actor: Actor, dt: number): void {
    if (actor.path.length < 2) {
      // Reduced motion: a leaver fades out where it stands, then goes.
      if (actor.phase.kind === 'leaving' && this.reducedMotion && actor.alpha <= 0.01) this.dispatch(actor.agent.id, { kind: 'reachedDoor' });
      return;
    }
    const remaining = actor.pathLength - actor.walked;
    const ease = Math.min(1, 0.3 + (0.7 * Math.min(actor.walked, remaining)) / EASE_DISTANCE);
    let budget = WALK_SPEED * ease * dt;
    actor.walkClock += dt;
    while (budget > 0 && actor.leg < actor.path.length) {
      const target = actor.path[actor.leg] as Point;
      const dx = target.x - actor.pos.x;
      const dy = target.y - actor.pos.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.001) actor.facing = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
      if (dist <= budget) {
        actor.pos = { ...target };
        actor.walked += dist;
        budget -= dist;
        actor.leg++;
      } else {
        actor.pos = { x: actor.pos.x + (dx / dist) * budget, y: actor.pos.y + (dy / dist) * budget };
        actor.walked += budget;
        budget = 0;
      }
    }
    if (actor.leg >= actor.path.length) this.finishWalk(actor);
  }

  private fade(actor: Actor, dt: number): void {
    const leavingInPlace = actor.phase.kind === 'leaving' && this.reducedMotion;
    const target = leavingInPlace ? 0 : 1;
    const rate = 3 * dt;
    actor.alpha = actor.alpha < target ? Math.min(target, actor.alpha + rate) : Math.max(target, actor.alpha - rate);
  }

  private speak(actor: Actor, dt: number): void {
    const seated = actor.phase.kind === 'seated';
    const mood = actor.phase.kind === 'seated' ? actor.phase.mood : null;
    const chosen = this.selectedId === actor.agent.id;
    const wanted = mood === 'waiting' || chosen || (mood === 'working' && !this.compact);
    const want = seated && wanted ? (actor.agent.activity ?? '') : '';
    let target = want ? 1 : 0;
    if (want && want !== actor.bubbleText) {
      target = 0;
      if (actor.bubbleAlpha < 0.05) actor.bubbleText = want;
    }
    const rate = 4 * dt;
    actor.bubbleAlpha = actor.bubbleAlpha < target ? Math.min(target, actor.bubbleAlpha + rate) : Math.max(target, actor.bubbleAlpha - rate);
  }

  private viewOf(a: Actor): ActorView {
    const seated = a.phase.kind === 'seated';
    return {
      id: a.agent.id, name: a.agent.name, kind: a.agent.kind, look: appearanceFor(a.agent.id),
      x: a.pos.x, y: a.pos.y, facing: a.facing, walking: a.path.length > 1, walkClock: a.walkClock,
      seated: seated && a.seat?.kind !== 'lounge', mood: a.phase.kind === 'seated' ? a.phase.mood : null,
      alpha: a.alpha, bubbleText: a.bubbleText, bubbleAlpha: a.bubbleAlpha, selected: this.selectedId === a.agent.id,
    };
  }

  /** Paint the dynamic layer: furniture and agents sorted by depth, then bubbles. The backdrop is drawn separately. */
  render(ctx: CanvasRenderingContext2D, base: Omit<View, 'occupants'>): void {
    const views = [...this.actors.values()].map((a) => a.view = this.viewOf(a));
    const occupants = new Map<number | 'watcher', ActorView>();
    for (const a of this.actors.values()) {
      if (a.phase.kind !== 'seated' || !a.seat || a.seat.kind === 'lounge') continue;
      occupants.set(a.seat.kind === 'watcher' ? 'watcher' : a.seat.index, a.view);
    }
    const view: View = { ...base, occupants };
    const selectedSeat = this.selectedId ? this.actors.get(this.selectedId)?.seat : null;
    drawProps(ctx, view);
    const items: Array<{ y: number; paint: () => void }> = [
      ...DESKS.map((ws, i) => ({
        y: ws.desk.y + ws.desk.h,
        paint: () => drawDesk(ctx, ws, i, view, selectedSeat?.kind === 'desk' && selectedSeat.index === i),
      })),
      { y: WATCHER_STATION.desk.y + WATCHER_STATION.desk.h, paint: () => drawWatcherStation(ctx, view, selectedSeat?.kind === 'watcher') },
      { y: SOFA.y + SOFA.h, paint: () => drawSofa(ctx, view) },
      { y: COFFEE.y + COFFEE.h, paint: () => drawCoffee(ctx, view) },
      ...PLANTS.map((p, i) => ({ y: p.y + 20, paint: () => drawPlant(ctx, p, view, i) })),
      ...views.map((a) => ({ y: a.y, paint: () => drawActor(ctx, a, view) })),
    ];
    items.sort((a, b) => a.y - b.y);
    for (const item of items) item.paint();
    drawFrontWall(ctx, view.palette);
    for (const a of views) drawName(ctx, a, view);
    for (const a of views) drawBubble(ctx, a, this.bubbleAnchor(a), view);
  }

  private bubbleAnchor(a: ActorView): Point {
    const seat = this.actors.get(a.id)?.seat;
    if (a.seated && seat?.kind === 'desk') return { x: a.x, y: (DESKS[seat.index] as (typeof DESKS)[number]).desk.y - 30 };
    if (a.seated && seat?.kind === 'watcher') return { x: a.x, y: WATCHER_STATION.desk.y - 38 };
    return { x: a.x, y: a.y - 58 };
  }

  /** The agent drawn nearest to a point in room coordinates, if one is close enough to click. */
  actorAt(p: Point): string | null {
    let best: { id: string; d: number } | null = null;
    for (const a of this.actors.values()) {
      const d = Math.hypot(a.pos.x - p.x, a.pos.y - 30 - p.y);
      if (d < 34 && (!best || d < best.d)) best = { id: a.agent.id, d };
    }
    return best?.id ?? null;
  }

  has(id: string): boolean {
    return this.actors.has(id);
  }

  /** The room's own view of an agent's life stage, for the side panel and for tests. */
  phaseOf(id: string): Phase | undefined {
    return this.actors.get(id)?.phase;
  }
}

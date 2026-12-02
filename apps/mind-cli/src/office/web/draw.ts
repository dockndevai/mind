import type { OfficeAgentKind } from '@openclaw-mind/contracts';
import type { Appearance } from './appearance.js';
import { hashString } from './appearance.js';
import { COFFEE, DOOR_GAP, SOFA, WALL_BOTTOM, WALL_TOP, WATCHER_STATION, WORLD, type Point, type Rect, type Workstation } from './geometry.js';
import type { Mood } from './machine.js';
import type { Palette } from './palette.js';

export type Facing = 'up' | 'down' | 'left' | 'right';

/** Everything the painter needs to know about one agent this frame. */
export interface ActorView {
  id: string;
  name: string;
  kind: OfficeAgentKind;
  look: Appearance;
  x: number;
  y: number;
  facing: Facing;
  walking: boolean;
  /** Seconds, advances while walking. */
  walkClock: number;
  seated: boolean;
  mood: Mood | null;
  alpha: number;
  bubbleText: string;
  bubbleAlpha: number;
  selected: boolean;
}

export interface View {
  scale: number;
  time: number;
  reducedMotion: boolean;
  palette: Palette;
  /** Desk index or 'watcher' to occupant, for monitor state. */
  occupants: ReadonlyMap<number | 'watcher', ActorView>;
  jobs: ReadonlyArray<{ id: string; title: string; phase: string; costUsd?: number | undefined }>;
  jobsAvailable: boolean;
  compact: boolean;
}

export const CHARACTER_SCALE = 1.2;
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function roundRect(ctx: CanvasRenderingContext2D, r: Rect, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, radius);
}

function fillRound(ctx: CanvasRenderingContext2D, r: Rect, radius: number, fill: string | CanvasGradient, stroke?: string): void {
  roundRect(ctx, r, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

/** Floor, back wall, windows, clock and whiteboard frame. Drawn once per size and theme. */
export function drawBackdrop(ctx: CanvasRenderingContext2D, p: Palette): void {
  for (let ty = 0; ty < WORLD.h; ty += 40) {
    for (let tx = 0; tx < WORLD.w; tx += 40) {
      ctx.fillStyle = (tx / 40 + ty / 40) % 2 === 0 ? p.floorA : p.floorB;
      ctx.fillRect(tx, ty, 40, 40);
    }
  }
  ctx.strokeStyle = p.floorLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= WORLD.w; x += 40) {
    ctx.moveTo(x + 0.5, WALL_TOP);
    ctx.lineTo(x + 0.5, WALL_BOTTOM);
  }
  for (let y = WALL_TOP; y <= WALL_BOTTOM; y += 40) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(WORLD.w, y + 0.5);
  }
  ctx.stroke();
  // Runner rug through the middle aisle
  fillRound(ctx, { x: 70, y: 298, w: 760, h: 46 }, 10, p.rug);
  // Door mat
  fillRound(ctx, { x: DOOR_GAP.x1 + 4, y: 566, w: DOOR_GAP.x2 - DOOR_GAP.x1 - 8, h: 38 }, 6, p.rug);

  ctx.fillStyle = p.wall;
  ctx.fillRect(0, 0, WORLD.w, WALL_TOP);
  ctx.fillStyle = p.wallTrim;
  ctx.fillRect(0, WALL_TOP - 12, WORLD.w, 12);
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.fillRect(0, WALL_TOP, WORLD.w, 6);

  for (const x of [60, 200, 700, 840]) {
    const win: Rect = { x, y: 20, w: 110, h: 66 };
    const sky = ctx.createLinearGradient(0, win.y, 0, win.y + win.h);
    sky.addColorStop(0, p.sky);
    sky.addColorStop(1, p.skyGlow);
    fillRound(ctx, win, 3, sky, p.wallTrim);
    ctx.strokeStyle = p.wallTrim;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(win.x + win.w / 2, win.y);
    ctx.lineTo(win.x + win.w / 2, win.y + win.h);
    ctx.moveTo(win.x, win.y + win.h / 2);
    ctx.lineTo(win.x + win.w, win.y + win.h / 2);
    ctx.stroke();
  }
}

function drawWallClock(ctx: CanvasRenderingContext2D, v: View): void {
  const p = v.palette;
  const c: Point = { x: 340, y: 54 };
  ctx.beginPath();
  ctx.arc(c.x, c.y, 20, 0, Math.PI * 2);
  ctx.fillStyle = p.board;
  ctx.fill();
  ctx.strokeStyle = p.wallTrim;
  ctx.lineWidth = 4;
  ctx.stroke();
  const now = new Date();
  const hand = (angle: number, len: number, width: number): void => {
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + Math.sin(angle) * len, c.y - Math.cos(angle) * len);
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.strokeStyle = p.boardInk;
    ctx.stroke();
  };
  hand(((now.getHours() % 12) + now.getMinutes() / 60) * (Math.PI / 6), 10, 2.5);
  hand((now.getMinutes() + now.getSeconds() / 60) * (Math.PI / 30), 15, 1.8);
}

function drawBoard(ctx: CanvasRenderingContext2D, v: View): void {
  const p = v.palette;
  const b: Rect = { x: 390, y: 18, w: 220, h: 70 };
  fillRound(ctx, b, 3, p.board, p.wallTrim);
  ctx.fillStyle = p.boardInk;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 ${11}px ${MONO}`;
  ctx.fillText('JOBS', b.x + 10, b.y + 15);
  const spent = v.jobs.reduce((sum, j) => sum + (j.costUsd ?? 0), 0);
  if (spent > 0) {
    ctx.textAlign = 'right';
    ctx.fillText(`$${spent.toFixed(2)} spent`, b.x + b.w - 10, b.y + 15);
    ctx.textAlign = 'left';
  }
  ctx.font = `500 ${11}px ${MONO}`;
  const rows = v.jobs.length > 0 ? v.jobs.slice(0, 3).map((j) => `${j.id}  ${j.phase}`) : [v.jobsAvailable ? 'No open jobs' : 'Jobs arrive with MIND M4'];
  rows.forEach((row, i) => ctx.fillText(row, b.x + 10, b.y + 32 + i * 14));
}

/** Code-like lines that scroll while someone works. Deterministic per desk so they do not flicker. */
function drawScreen(ctx: CanvasRenderingContext2D, r: Rect, who: ActorView | undefined, seed: number, v: View): void {
  const p = v.palette;
  const mood = who?.mood ?? null;
  fillRound(ctx, r, 2, mood === null ? p.screenOff : p.screenOn);
  if (mood === null) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  if (mood === 'waiting') {
    ctx.fillStyle = p.waiting;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = p.bubbleInk;
    ctx.font = `700 ${r.h * 0.7}px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.floor(v.time * 1.6) % 2 === 0 ? '?_' : '? ', r.x + r.w / 2, r.y + r.h / 2 + 1);
  } else {
    const rowH = 5;
    const scroll = mood === 'working' && !v.reducedMotion ? (v.time * 10) % rowH : 0;
    ctx.fillStyle = p.screenInk;
    ctx.globalAlpha = mood === 'working' ? 0.9 : 0.35;
    const first = mood === 'working' ? Math.floor(v.time * 2) : 0;
    for (let i = -1; i < Math.ceil(r.h / rowH) + 1; i++) {
      const h = hashString(`${seed}:${i + first}`);
      const indent = (h % 3) * 5;
      const width = Math.max(6, ((h >>> 3) % (r.w - 10 - indent)));
      ctx.fillRect(r.x + 4 + indent, r.y + 3 + i * rowH - scroll, width, 2.2);
    }
  }
  ctx.restore();
  if (mood === 'working') {
    const glow = ctx.createRadialGradient(r.x + r.w / 2, r.y + r.h, 2, r.x + r.w / 2, r.y + r.h, 46);
    glow.addColorStop(0, p.working + '55');
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(r.x - 30, r.y, r.w + 60, 80);
  }
}

export function drawDesk(ctx: CanvasRenderingContext2D, ws: Workstation, index: number, v: View, highlighted: boolean): void {
  const p = v.palette;
  const d = ws.desk;
  const who = v.occupants.get(index);
  ctx.fillStyle = p.deskShadow;
  ctx.fillRect(d.x + 4, d.y + d.h, d.w - 4, 7);
  fillRound(ctx, d, 6, p.desk, highlighted ? p.working : p.deskEdge);
  // keyboard and mug
  fillRound(ctx, { x: d.x + d.w / 2 - 20, y: d.y + d.h - 17, w: 40, h: 10 }, 2, p.deskEdge);
  fillRound(ctx, { x: d.x + d.w - 24, y: d.y + 12, w: 9, h: 10 }, 2, p.lamp);
  // monitor
  const cx = d.x + d.w / 2;
  fillRound(ctx, { x: cx - 5, y: d.y + 12, w: 10, h: 8 }, 1, p.deskEdge);
  const bezel: Rect = { x: cx - 31, y: d.y - 25, w: 62, h: 40 };
  fillRound(ctx, bezel, 3, p.deskEdge);
  drawScreen(ctx, { x: bezel.x + 3, y: bezel.y + 3, w: bezel.w - 6, h: bezel.h - 6 }, who, index, v);
}

export function drawWatcherStation(ctx: CanvasRenderingContext2D, v: View, highlighted: boolean): void {
  const p = v.palette;
  const d = WATCHER_STATION.desk;
  const who = v.occupants.get('watcher');
  ctx.fillStyle = p.deskShadow;
  ctx.fillRect(d.x + 4, d.y + d.h, d.w - 4, 8);
  fillRound(ctx, d, 6, p.deskEdge, highlighted ? p.waiting : p.screenOff);
  const screens: Rect[] = [
    { x: d.x + 6, y: d.y - 22, w: 38, h: 28 },
    { x: d.x + 49, y: d.y - 30, w: 38, h: 36 },
    { x: d.x + 92, y: d.y - 22, w: 38, h: 28 },
  ];
  screens.forEach((s, i) => {
    fillRound(ctx, { x: s.x - 2, y: s.y - 2, w: s.w + 4, h: s.h + 4 }, 3, p.screenOff);
    drawScreen(ctx, s, who, 100 + i, v);
  });
  // Beacon: pulses amber while the watcher works, so the station reads at a glance
  const on = who?.mood === 'working' || who?.mood === 'waiting';
  const pulse = on ? 0.55 + 0.45 * Math.sin(v.time * 4) : 0.12;
  ctx.beginPath();
  ctx.arc(d.x + d.w - 12, d.y + 38, 6, 0, Math.PI * 2);
  ctx.fillStyle = p.waiting;
  ctx.globalAlpha = v.reducedMotion && on ? 1 : pulse;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = p.screenInk;
  ctx.font = `700 9px ${MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('THE WATCH', d.x + 10, d.y + 44);
}

export function drawSofa(ctx: CanvasRenderingContext2D, v: View): void {
  const p = v.palette;
  fillRound(ctx, SOFA, 14, p.sofa);
  fillRound(ctx, { x: SOFA.x + 8, y: SOFA.y + 6, w: SOFA.w - 16, h: 22 }, 8, 'rgba(255,255,255,0.12)');
  fillRound(ctx, { x: SOFA.x, y: SOFA.y + 26, w: SOFA.w, h: 24 }, 10, 'rgba(0,0,0,0.18)');
}

export function drawCoffee(ctx: CanvasRenderingContext2D, v: View): void {
  const p = v.palette;
  fillRound(ctx, COFFEE, 6, p.deskEdge);
  fillRound(ctx, { x: COFFEE.x + 8, y: COFFEE.y + 6, w: 54, h: 14 }, 3, p.screenOff);
  fillRound(ctx, { x: COFFEE.x + 28, y: COFFEE.y + 24, w: 14, h: 14 }, 2, p.bubble);
  if (!v.reducedMotion) {
    ctx.strokeStyle = p.inkSoft;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.5;
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      const x = COFFEE.x + 31 + i * 8;
      for (let k = 0; k <= 10; k++) ctx.lineTo(x + Math.sin(v.time * 2 + i + k * 0.7) * 2, COFFEE.y + 22 - k * 1.6);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

export function drawPlant(ctx: CanvasRenderingContext2D, at: Point, v: View, seed: number): void {
  const p = v.palette;
  fillRound(ctx, { x: at.x - 11, y: at.y + 4, w: 22, h: 18 }, 4, p.deskEdge);
  const sway = v.reducedMotion ? 0 : Math.sin(v.time * 1.1 + seed) * 1.5;
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i - 2) * 0.55;
    ctx.beginPath();
    ctx.ellipse(at.x + Math.cos(a) * 13 + sway * (i % 2 ? 1 : -1), at.y + Math.sin(a) * 15 - 2, 7, 12, a + Math.PI / 2, 0, Math.PI * 2);
    ctx.fillStyle = i % 2 ? p.plant : p.plantDark;
    ctx.fill();
  }
}

/** The bottom wall with the door gap. Drawn after the agents so they step out from behind it. */
export function drawFrontWall(ctx: CanvasRenderingContext2D, p: Palette): void {
  ctx.fillStyle = p.wall;
  ctx.fillRect(0, WALL_BOTTOM, DOOR_GAP.x1, WORLD.h - WALL_BOTTOM);
  ctx.fillRect(DOOR_GAP.x2, WALL_BOTTOM, WORLD.w - DOOR_GAP.x2, WORLD.h - WALL_BOTTOM);
  ctx.fillStyle = p.wallTrim;
  ctx.fillRect(0, WALL_BOTTOM, DOOR_GAP.x1, 5);
  ctx.fillRect(DOOR_GAP.x2, WALL_BOTTOM, WORLD.w - DOOR_GAP.x2, 5);
  ctx.fillRect(DOOR_GAP.x1 - 5, WALL_BOTTOM, 5, WORLD.h - WALL_BOTTOM);
  ctx.fillRect(DOOR_GAP.x2, WALL_BOTTOM, 5, WORLD.h - WALL_BOTTOM);
  ctx.fillStyle = p.inkSoft;
  ctx.font = `700 10px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('IN / OUT', (DOOR_GAP.x1 + DOOR_GAP.x2) / 2, WORLD.h - 7);
}

export function drawProps(ctx: CanvasRenderingContext2D, v: View): void {
  drawWallClock(ctx, v);
  drawBoard(ctx, v);
}

function drawHair(ctx: CanvasRenderingContext2D, a: ActorView, headY: number): void {
  const { hair, hairStyle } = a.look;
  ctx.fillStyle = hair;
  const back = a.facing === 'up';
  ctx.beginPath();
  if (back) ctx.arc(0, headY, 10.5, 0, Math.PI * 2);
  else ctx.arc(0, headY - 1.5, 10.2, Math.PI, Math.PI * 2);
  ctx.fill();
  if (hairStyle === 1) {
    ctx.fillRect(-10.5, headY - 2, 4, back ? 14 : 10);
    ctx.fillRect(6.5, headY - 2, 4, back ? 14 : 10);
  } else if (hairStyle === 2) {
    ctx.fillStyle = a.look.bodyDark;
    ctx.fillRect(-10.5, headY - 8, 21, 5);
    ctx.beginPath();
    ctx.arc(0, headY - 8, 6, Math.PI, Math.PI * 2);
    ctx.fill();
  } else if (hairStyle === 3) {
    ctx.beginPath();
    ctx.arc(0, headY - 12, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = hair;
    ctx.fill();
  } else if (hairStyle === 4) {
    ctx.strokeStyle = '#2b2f36';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, headY - 1, 10.5, Math.PI, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#2b2f36';
    ctx.fillRect(-12.5, headY - 3, 4, 7);
    ctx.fillRect(8.5, headY - 3, 4, 7);
  }
}

function drawFace(ctx: CanvasRenderingContext2D, a: ActorView, headY: number): void {
  ctx.fillStyle = '#23201d';
  if (a.facing === 'down') {
    ctx.beginPath();
    ctx.arc(-3.6, headY + 1, 1.3, 0, Math.PI * 2);
    ctx.arc(3.6, headY + 1, 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#23201d';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(0, headY + 4.2, 2.2, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  } else if (a.facing === 'left' || a.facing === 'right') {
    const s = a.facing === 'left' ? -1 : 1;
    ctx.beginPath();
    ctx.arc(s * 4.2, headY + 1, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** One agent, standing at (x, y) = the point between its feet. */
export function drawActor(ctx: CanvasRenderingContext2D, a: ActorView, v: View): void {
  const p = v.palette;
  const t = v.time;
  ctx.save();
  ctx.globalAlpha = a.alpha;
  const walkBob = a.walking && !v.reducedMotion ? Math.abs(Math.sin(a.walkClock * 9)) * 2.6 : 0;
  const breathe = !a.walking && !v.reducedMotion ? Math.sin(t * 2 + hashString(a.id)) * 0.6 : 0;
  const seatedDrop = a.seated ? 5 : 0;
  ctx.translate(a.x, a.y);
  ctx.scale(CHARACTER_SCALE, CHARACTER_SCALE);

  if (a.selected) {
    const pulse = v.reducedMotion ? 1 : 0.75 + 0.25 * Math.sin(t * 4);
    ctx.beginPath();
    ctx.ellipse(0, 1, 22 * pulse, 9 * pulse, 0, 0, Math.PI * 2);
    ctx.strokeStyle = p.working;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.ellipse(0, 1, 13, 5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fill();

  if (a.seated) {
    // Chair back behind the agent, seen from the front of the desk
    fillRound(ctx, { x: -14, y: -34, w: 28, h: 30 }, 8, p.deskEdge);
  } else {
    const swing = a.walking && !v.reducedMotion ? Math.sin(a.walkClock * 9) * 4.5 : 0;
    ctx.fillStyle = a.look.bodyDark;
    const sideways = a.facing === 'left' || a.facing === 'right';
    ctx.fillRect(sideways ? -3 + swing : -7, -13 - walkBob * 0.2, sideways ? 6 : 6, 13);
    ctx.fillRect(sideways ? -3 - swing : 1, -13 - walkBob * 0.2, 6, 13);
  }

  const lift = -walkBob + breathe + seatedDrop;
  const bodyTop = -34 + lift;
  // arms
  const typing = a.mood === 'working' && a.seated && !v.reducedMotion;
  const armA = typing ? Math.sin(t * 22) * 3 : 0;
  const armB = typing ? Math.sin(t * 22 + 2) * 3 : 0;
  const swing = a.walking && !v.reducedMotion ? Math.sin(a.walkClock * 9) * 4 : 0;
  ctx.fillStyle = a.look.bodyDark;
  if (a.seated && a.facing === 'up') {
    ctx.fillRect(-14, bodyTop + 4, 6, 14 - 10 + armA);
    ctx.fillStyle = a.look.skin;
    ctx.fillRect(-11, bodyTop - 7 + armA, 5, 8);
    if (a.mood === 'waiting') {
      // right hand up, waving for the human's attention
      const wave = v.reducedMotion ? 0 : Math.sin(t * 7) * 3;
      ctx.fillStyle = a.look.bodyDark;
      ctx.fillRect(8, bodyTop - 20, 6, 24);
      ctx.fillStyle = a.look.skin;
      ctx.beginPath();
      ctx.arc(11 + wave, bodyTop - 23, 4.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = a.look.bodyDark;
      ctx.fillRect(8, bodyTop + 4, 6, 14 - 10 + armB);
      ctx.fillStyle = a.look.skin;
      ctx.fillRect(6, bodyTop - 7 + armB, 5, 8);
    }
  } else {
    ctx.fillRect(-14, bodyTop + 3 + swing * 0.4, 6, 16);
    if (a.mood === 'waiting' && a.seated) {
      const wave = v.reducedMotion ? 0 : Math.sin(t * 7) * 4;
      ctx.fillRect(8, bodyTop - 16, 6, 24);
      ctx.fillStyle = a.look.skin;
      ctx.beginPath();
      ctx.arc(11 + wave * 0.3, bodyTop - 19, 4, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(8, bodyTop + 3 - swing * 0.4, 6, 16);
    }
  }
  // torso
  fillRound(ctx, { x: -11, y: bodyTop, w: 22, h: 21 }, 7, a.kind === 'watcher' ? '#2c3a4a' : a.look.body);
  if (a.kind === 'watcher') {
    ctx.fillStyle = p.waiting;
    ctx.fillRect(-11, bodyTop + 8, 22, 3.5);
  } else if (a.kind === 'hire') {
    ctx.fillStyle = '#f3efe6';
    ctx.fillRect(-4, bodyTop + 6, 8, 9);
    ctx.fillStyle = a.look.bodyDark;
    ctx.fillRect(-4, bodyTop + 6, 8, 2.5);
  }
  // head
  const headY = bodyTop - 8;
  ctx.fillStyle = a.look.skin;
  ctx.beginPath();
  ctx.arc(0, headY, 9.5, 0, Math.PI * 2);
  ctx.fill();
  drawHair(ctx, a, headY);
  if (a.kind === 'watcher') {
    ctx.fillStyle = p.waiting;
    ctx.fillRect(-10, headY - 9, 20, 3);
  }
  drawFace(ctx, a, headY);
  ctx.restore();
}

export function drawName(ctx: CanvasRenderingContext2D, a: ActorView, v: View): void {
  const p = v.palette;
  ctx.save();
  ctx.globalAlpha = a.alpha;
  ctx.font = `600 ${Math.max(11, 10.5 / v.scale)}px ${SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const y = a.y + (a.seated ? 18 : 10);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 4;
  ctx.strokeStyle = p.halo;
  ctx.strokeText(a.name, a.x, y);
  ctx.fillStyle = a.selected ? p.working : p.ink;
  ctx.fillText(a.name, a.x, y);
  ctx.restore();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1] as string;
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

/** A speech bubble whose tail touches (x, y). Waiting agents get the signal colour. */
export function drawBubble(ctx: CanvasRenderingContext2D, a: ActorView, anchor: Point, v: View): void {
  if (a.bubbleAlpha < 0.02 || !a.bubbleText) return;
  const p = v.palette;
  const s = v.scale;
  const waiting = a.mood === 'waiting';
  ctx.save();
  ctx.globalAlpha = a.bubbleAlpha * a.alpha;
  const fontPx = Math.max(11, 10.5 / s);
  ctx.font = `500 ${fontPx}px ${SANS}`;
  const lines = wrap(ctx, a.bubbleText, v.compact ? Math.min(240, 150 / s) : 132, 3);
  const lineH = fontPx * 1.25;
  const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 18;
  const height = lines.length * lineH + 12;
  const margin = 6;
  const x = Math.min(WORLD.w - margin - width / 2, Math.max(margin + width / 2, anchor.x));
  const top = Math.max(2, anchor.y - 10 - height);
  const box: Rect = { x: x - width / 2, y: top, w: width, h: height };
  const bg = waiting ? p.waiting : p.bubble;
  roundRect(ctx, box, 8);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = waiting ? p.waiting : p.deskEdge;
  ctx.lineWidth = 1;
  ctx.stroke();
  const tipX = Math.min(box.x + box.w - 10, Math.max(box.x + 10, anchor.x));
  ctx.beginPath();
  ctx.moveTo(tipX - 6, box.y + box.h - 0.5);
  ctx.lineTo(tipX + 6, box.y + box.h - 0.5);
  ctx.lineTo(anchor.x, anchor.y);
  ctx.closePath();
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = p.bubbleInk;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, x, top + 6 + lineH * (i + 0.5)));
  ctx.restore();
}

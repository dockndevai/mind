import type { OfficeAgent, OfficeLink, OfficeMessage, OfficeSnapshot } from '@openclaw-mind/contracts';

/**
 * The flow view: every agent is a small floating bot. A job's bots drift together in a soft cloud, hires pop in at
 * their job and fade out when they leave, and work passing between agents travels along a thread as a glowing packet.
 * Positions come from a few gentle forces, never from fixed seats, so the picture keeps moving like a living thing.
 */

/** OFFICE_USER_ID in the contracts. Browser modules import only types from there. */
const USER = 'you';
/** OFFICE_EVERYONE in the contracts: a message to the whole team. */
const EVERYONE = 'all';

const KEYS = ['bg', 'grid', 'ink', 'inkSoft', 'working', 'waiting', 'idle', 'done', 'handoff', 'review', 'feeds', 'asks', 'chat', 'label', 'labelInk'] as const;
export type FlowColors = Record<(typeof KEYS)[number], string>;

/** Painted from CSS custom properties named --f-<key>, so the stylesheet owns both themes. */
export function readFlowColors(el: Element): FlowColors {
  const style = getComputedStyle(el);
  const out = {} as FlowColors;
  for (const k of KEYS) out[k] = style.getPropertyValue(`--f-${k}`).trim() || '#888';
  return out;
}

interface Point {
  x: number;
  y: number;
}

/** Where a job's cloud is, gliding toward where it should be. */
interface Anchor extends Point {
  tx: number;
  ty: number;
}

interface Bot extends Point {
  agent: OfficeAgent;
  vx: number;
  vy: number;
  /** Seconds since it appeared; drives the pop-in. */
  age: number;
  /** Seconds since it started to leave, or -1 while it stays. */
  leaving: number;
  hue: number;
  seed: number;
  nextBlink: number;
  blink: number;
  /** Seconds left to show the activity bubble after the activity changed. */
  say: number;
  /** A ring that grows when a packet reaches the bot. */
  caught: number;
}

interface Thread {
  link: OfficeLink;
  age: number;
  /** Seconds since the link left the snapshot, or -1 while it is current. */
  fading: number;
}

/** Something an agent just said: shown over its head while it is fresh, and carried to whoever it was said to. */
interface Note {
  m: OfficeMessage;
  age: number;
}

const POP_SECONDS = 0.7;
const SPEAK_SECONDS = 5.5;
const CARRY_SECONDS = 1.2;
const LEAVE_SECONDS = 1.4;
const PACKET_SECONDS = 1.6;
const SAY_SECONDS = 4;
const FADE_SECONDS = 0.9;

const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const easeOutBack = (t: number): number => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;
const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const jobOf = (id: string, agent: OfficeAgent | undefined): string | undefined => agent?.jobId ?? (id.includes('/') ? id.slice(0, id.indexOf('/')) : undefined);

export class Flow {
  reducedMotion = false;
  selectedId: string | null = null;
  hoverId: string | null = null;
  time = 0;
  private w = 800;
  private h = 520;
  private readonly bots = new Map<string, Bot>();
  private readonly threads = new Map<string, Thread>();
  private readonly notes = new Map<string, Note>();
  private heard = new Set<string>();
  private jobs: OfficeSnapshot['jobs'] = [];
  private readonly anchors = new Map<string, Anchor>();
  /** Speech bubbles placed so far this frame, so the next one moves up instead of covering them. */
  private placed: Array<{ l: number; t: number; r: number; b: number }> = [];

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.layout();
  }

  private get unit(): number {
    return clamp(Math.min(this.w, this.h) / 22, 16, 30);
  }

  private get user(): Point {
    return { x: this.w / 2, y: this.h - this.unit * 2.6 };
  }

  /** Where each job's cloud sits: alone in the middle, or spread around an ellipse. Agents with no job gather at the top. */
  private layout(): void {
    const live = this.jobs.filter((j) => j.phase !== 'queued');
    const cx = this.w / 2;
    const cy = this.h * 0.47;
    const rx = this.w * 0.26;
    const ry = this.h * 0.17;
    live.forEach((j, i) => {
      // From the left, round the ellipse: two jobs sit side by side, which is where a wide screen has room.
      const a = Math.PI + (i / live.length) * Math.PI * 2;
      const target = live.length === 1 ? { x: cx, y: cy } : { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry };
      const was = this.anchors.get(j.id);
      this.anchors.set(j.id, { x: was?.x ?? target.x, y: was?.y ?? target.y, tx: target.x, ty: target.y });
    });
    for (const id of [...this.anchors.keys()]) if (id !== '' && !live.some((j) => j.id === id)) this.anchors.delete(id);
    this.anchors.set('', { x: cx, y: this.h * 0.12, tx: cx, ty: this.h * 0.12 });
  }

  apply(snap: OfficeSnapshot, instant: boolean): void {
    this.jobs = snap.jobs;
    this.layout();
    const present = new Set<string>();
    for (const agent of snap.agents) {
      present.add(agent.id);
      const bot = this.bots.get(agent.id);
      if (bot === undefined) {
        const home = this.homeOf(agent);
        const seed = hash(agent.id);
        const jitter = (n: number): number => (((seed >> n) & 255) / 255 - 0.5) * this.unit * (instant ? 5 : 1.5);
        this.bots.set(agent.id, {
          agent, x: home.x + jitter(0), y: home.y + jitter(8), vx: 0, vy: 0, age: instant ? POP_SECONDS * 2 : 0, leaving: -1,
          hue: seed % 360, seed, nextBlink: 1 + (seed % 40) / 10, blink: 0, say: instant ? 0 : SAY_SECONDS, caught: 0,
        });
      } else {
        if (bot.agent.activity !== agent.activity && agent.activity !== undefined) bot.say = SAY_SECONDS;
        bot.agent = agent;
        bot.leaving = -1;
      }
    }
    for (const [id, bot] of this.bots) if (!present.has(id) && bot.leaving < 0) bot.leaving = 0;

    const current = new Set(snap.links.map((l) => l.id));
    for (const link of snap.links) {
      const t = this.threads.get(link.id);
      if (t === undefined) this.threads.set(link.id, { link, age: instant ? PACKET_SECONDS : 0, fading: -1 });
      else {
        t.link = link;
        t.fading = -1;
      }
    }
    for (const [id, t] of this.threads) if (!current.has(id) && t.fading < 0) t.fading = 0;

    // A message is new once: on the first snapshot everything already said is history and nobody speaks it.
    if (!instant) for (const m of snap.messages) if (!this.heard.has(m.id)) this.notes.set(m.id, { m, age: 0 });
    this.heard = new Set(snap.messages.map((m) => m.id));
  }

  /** The newest fresh thing a bot said. */
  private saying(id: string): Note | undefined {
    let out: Note | undefined;
    for (const n of this.notes.values()) if (n.m.from === id && n.age < SPEAK_SECONDS && (out === undefined || n.age < out.age)) out = n;
    return out;
  }

  private homeOf(agent: OfficeAgent): Point {
    return this.anchors.get(agent.jobId ?? '') ?? this.anchors.get('') ?? { x: this.w / 2, y: this.h / 2 };
  }

  /** Where a link's end is now: its bot, the user, or the job the agent worked on. */
  private endOf(id: string): Point | undefined {
    if (id === USER) return this.user;
    const bot = this.bots.get(id);
    if (bot !== undefined) return bot;
    const job = jobOf(id, undefined);
    return job === undefined ? undefined : this.anchors.get(job);
  }

  tick(dt: number): void {
    this.time += dt;
    const glide = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 1.5);
    for (const a of this.anchors.values()) {
      a.x += (a.tx - a.x) * glide;
      a.y += (a.ty - a.y) * glide;
    }
    const u = this.unit;
    const bots = [...this.bots.values()];
    const partners = new Map<string, Point[]>();
    for (const t of this.threads.values()) {
      if (t.fading >= 0) continue;
      const a = this.bots.get(t.link.from);
      const b = this.bots.get(t.link.to);
      if (a && b) {
        partners.set(a.agent.id, [...(partners.get(a.agent.id) ?? []), b]);
        partners.set(b.agent.id, [...(partners.get(b.agent.id) ?? []), a]);
      }
    }
    const crowd = new Map<string, number>();
    for (const b of bots) if (b.leaving < 0) crowd.set(b.agent.jobId ?? '', (crowd.get(b.agent.jobId ?? '') ?? 0) + 1);
    for (const b of bots) {
      b.age += dt;
      b.say = Math.max(0, b.say - dt);
      b.caught = Math.max(0, b.caught - dt);
      if (b.leaving >= 0) b.leaving += dt;
      b.nextBlink -= dt;
      if (b.nextBlink <= 0) {
        b.blink = 0.14;
        b.nextBlink = 2.5 + ((b.seed >> 3) % 50) / 10 + Math.random() * 2;
      }
      b.blink = Math.max(0, b.blink - dt);

      let target: Point;
      if (b.agent.kind === 'watcher') {
        const ang = this.time * 0.06 + (b.seed % 628) / 100;
        // Round the outside of the field, past every cloud.
        target = { x: this.w / 2 + Math.cos(ang) * this.w * 0.44, y: this.h * 0.45 + Math.sin(ang) * this.h * 0.3 };
      } else {
        const home = this.homeOf(b.agent);
        const off = ((b.seed % 360) * Math.PI) / 180;
        // A bigger team sits in a wider cloud.
        const spread = u * 1.3 * Math.sqrt(crowd.get(b.agent.jobId ?? '') ?? 1);
        target = { x: home.x + Math.cos(off) * spread * 1.3, y: home.y + Math.sin(off) * spread };
        if (b.agent.status === 'waiting-human') target = { x: target.x + (this.user.x - target.x) * 0.55, y: target.y + (this.user.y - target.y) * 0.55 };
      }
      if (b.leaving >= 0) target = { x: b.x, y: b.y - u * 3 };

      if (this.reducedMotion) {
        b.x += (target.x - b.x) * Math.min(1, dt * 4);
        b.y += (target.y - b.y) * Math.min(1, dt * 4);
        continue;
      }
      let fx = (target.x - b.x) * 1.6;
      let fy = (target.y - b.y) * 1.6;
      for (const p of partners.get(b.agent.id) ?? []) {
        const dx = p.x - b.x;
        const dy = p.y - b.y;
        const d = Math.hypot(dx, dy) || 1;
        const pull = (d - u * 4.2) * 0.9;
        fx += (dx / d) * pull;
        fy += (dy / d) * pull;
      }
      for (const o of bots) {
        if (o === b) continue;
        const dx = b.x - o.x;
        const dy = b.y - o.y;
        const d = Math.hypot(dx, dy) || 0.01;
        const min = u * 3.4;
        if (d < min) {
          const push = ((min - d) / min) * 260;
          fx += (dx / d) * push;
          fy += (dy / d) * push;
        }
      }
      if (b.agent.status !== 'waiting-human') {
        // Only a bot that asks the user comes close to them.
        const dx = b.x - this.user.x;
        const dy = b.y - this.user.y;
        const d = Math.hypot(dx, dy) || 0.01;
        if (d < u * 4) {
          fx += (dx / d) * ((u * 4 - d) / (u * 4)) * 320;
          fy += (dy / d) * ((u * 4 - d) / (u * 4)) * 320;
        }
      }
      fx += Math.sin(this.time * 0.7 + b.seed) * u * 0.9;
      fy += Math.cos(this.time * 0.55 + b.seed * 0.3) * u * 0.9;
      const damp = Math.exp(-dt * 2.6);
      b.vx = (b.vx + fx * dt) * damp;
      b.vy = (b.vy + fy * dt) * damp;
      b.x = clamp(b.x + b.vx * dt, u * 2, this.w - u * 2);
      b.y = clamp(b.y + b.vy * dt, u * 2, this.h - u * 2);
    }
    for (const [id, b] of this.bots) if (b.leaving >= LEAVE_SECONDS) this.bots.delete(id);

    for (const [id, n] of this.notes) {
      const before = n.age;
      n.age += dt;
      if (before < CARRY_SECONDS && n.age >= CARRY_SECONDS && n.m.to !== undefined) {
        const to = this.bots.get(n.m.to);
        if (to) to.caught = 0.8;
        if (n.m.to === EVERYONE) for (const b of this.teammates(n.m)) b.caught = 0.8;
      }
      if (n.age >= SPEAK_SECONDS) this.notes.delete(id);
    }

    for (const [id, t] of this.threads) {
      const before = t.age;
      t.age += dt;
      if (t.fading >= 0) t.fading += dt;
      if (t.fading >= FADE_SECONDS) this.threads.delete(id);
      const passes = t.link.kind === 'handoff' || t.link.kind === 'review';
      if (passes && before < PACKET_SECONDS && t.age >= PACKET_SECONDS) {
        const to = this.bots.get(t.link.to);
        if (to) to.caught = 0.8;
      }
    }
  }

  /** The bend of a thread: links between the same two ends bend to opposite sides, so a back-and-forth reads as two paths. */
  private curve(a: Point, b: Point, link: OfficeLink): { c: Point; at: (t: number) => Point } {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const sign = link.from < link.to ? 1 : -1;
    const c = { x: (a.x + b.x) / 2 - dy * 0.22 * sign, y: (a.y + b.y) / 2 + dx * 0.22 * sign };
    const at = (t: number): Point => ({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * c.y + t * t * b.y });
    return { c, at };
  }

  render(ctx: CanvasRenderingContext2D, colors: FlowColors): void {
    const u = this.unit;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.fillStyle = colors.grid;
    const step = Math.round(u * 1.7);
    for (let y = step / 2; y < this.h; y += step) for (let x = step / 2; x < this.w; x += step) ctx.fillRect(x, y, 1.2, 1.2);

    this.placed = [];
    this.drawClouds(ctx, colors);
    this.drawUser(ctx, colors);
    for (const t of this.threads.values()) this.drawThread(ctx, colors, t);
    for (const n of this.notes.values()) this.drawCarry(ctx, colors, n);
    const order = [...this.bots.values()].sort((a, b) => a.y - b.y);
    for (const b of order) this.drawBot(ctx, colors, b);
    // The selected bot speaks first so its bubble keeps its place; the rest stack around it, lowest first.
    const rank = (b: Bot): number => (b.agent.id === this.selectedId ? 2 : this.saying(b.agent.id) === undefined ? 0 : 1);
    const speaking = [...order].reverse().sort((a, b) => rank(b) - rank(a));
    const you = this.saying(USER);
    if (you !== undefined) {
      const fade = clamp((SPEAK_SECONDS - you.age) / 0.6, 0, 1);
      this.bubble(ctx, colors, this.user.x, this.user.y - u * 1.6, `“${you.m.text}”`, fade, colors.asks);
    }
    for (const b of speaking) this.drawWords(ctx, colors, b);
  }

  private drawClouds(ctx: CanvasRenderingContext2D, colors: FlowColors): void {
    const u = this.unit;
    for (const job of this.jobs) {
      const members = [...this.bots.values()].filter((b) => b.agent.jobId === job.id && b.agent.kind !== 'watcher');
      const anchor = this.anchors.get(job.id);
      if (anchor === undefined) continue;
      const hue = hash(job.id) % 360;
      for (const m of members) {
        const r = u * 5.5;
        const g = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, r);
        g.addColorStop(0, `hsla(${hue}, 70%, 60%, 0.16)`);
        g.addColorStop(1, `hsla(${hue}, 70%, 60%, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Above the bots that sit with the job. One that waits on the user has drifted toward them and does not count.
      const seated = members.filter((m) => m.agent.status !== 'waiting-human');
      const top = seated.length === 0 ? anchor.y : Math.min(...seated.map((m) => m.y));
      const x = seated.length === 0 ? anchor.x : seated.reduce((s, m) => s + m.x, 0) / seated.length;
      const y = top - u * 3.2;
      ctx.textAlign = 'center';
      ctx.fillStyle = colors.ink;
      ctx.font = `600 ${Math.round(u * 0.72)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText(job.title, x, y);
      ctx.fillStyle = `hsl(${hue}, 45%, 45%)`;
      ctx.font = `700 ${Math.round(u * 0.55)}px ui-monospace, Menlo, monospace`;
      const cost = job.costUsd === undefined ? '' : `  ·  $${job.costUsd.toFixed(2)}`;
      ctx.fillText(`${job.phase.toUpperCase()}${cost}`, x, y + u * 0.85);
      ctx.font = `600 ${Math.round(u * 0.72)}px ui-sans-serif, system-ui, sans-serif`;
      const half = ctx.measureText(job.title).width / 2 + u * 0.3;
      this.placed.push({ l: x - half, t: y - u * 0.8, r: x + half, b: y + u * 1.1 });
    }
  }

  private drawUser(ctx: CanvasRenderingContext2D, colors: FlowColors): void {
    const u = this.unit;
    const p = this.user;
    const asked = [...this.threads.values()].some((t) => t.fading < 0 && t.link.kind === 'asks');
    const pulse = asked && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(this.time * 3) : 0;
    if (asked) {
      ctx.fillStyle = colors.waiting;
      ctx.globalAlpha = 0.18 + pulse * 0.2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, u * (1.9 + pulse * 0.5), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = 2;
    ctx.strokeStyle = asked ? colors.waiting : colors.inkSoft;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, u * 1.25, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = colors.ink;
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.round(u * 0.62)}px ui-monospace, Menlo, monospace`;
    ctx.fillText('YOU', p.x, p.y + u * 0.22);
  }

  private drawThread(ctx: CanvasRenderingContext2D, colors: FlowColors, t: Thread): void {
    const a = this.endOf(t.link.from);
    const b = this.endOf(t.link.to);
    if (a === undefined || b === undefined) return;
    const u = this.unit;
    const { c, at } = this.curve(a, b, t.link);
    const color = colors[t.link.kind];
    const fade = t.fading < 0 ? 1 : 1 - t.fading / FADE_SECONDS;
    const passes = t.link.kind === 'handoff' || t.link.kind === 'review';
    const settled = passes ? clamp((t.age - PACKET_SECONDS) / 3, 0, 1) : 0;
    ctx.save();
    ctx.globalAlpha = fade * (passes ? 0.7 - settled * 0.45 : 0.55);
    ctx.strokeStyle = color;
    ctx.lineWidth = passes ? 2.2 : 1.6;
    ctx.lineCap = 'round';
    if (t.link.kind === 'feeds') ctx.setLineDash([2, 7]);
    if (t.link.kind === 'asks') ctx.setLineDash([7, 6]);
    if (!this.reducedMotion && (t.link.kind === 'feeds' || t.link.kind === 'asks')) ctx.lineDashOffset = -this.time * 18;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const dot = (p: Point, r: number, alpha: number): void => {
      ctx.globalAlpha = fade * alpha;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 3);
      g.addColorStop(0, color);
      g.addColorStop(1, 'transparent');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    };
    if (passes && t.age < PACKET_SECONDS + 0.2) {
      const k = this.reducedMotion ? 1 : easeInOut(clamp(t.age / PACKET_SECONDS, 0, 1));
      const p = at(k);
      dot(p, u * 0.32, 1);
      if (t.link.label) this.chip(ctx, colors, p.x, p.y - u * 1.05, t.link.label, color, fade);
    } else if (t.link.kind === 'feeds' && !this.reducedMotion) {
      for (let i = 0; i < 3; i++) dot(at(((this.time * 0.35 + i / 3) % 1 + 1) % 1), u * 0.16, 0.8);
    } else if (t.link.kind === 'asks' || (passes && t.link.label)) {
      const mid = at(0.5);
      if (t.link.kind === 'asks' || settled < 1) this.chip(ctx, colors, mid.x, mid.y, t.link.label ?? t.link.kind, color, fade * (t.link.kind === 'asks' ? 1 : 1 - settled));
    }
    ctx.restore();
  }

  /** Everyone else on the speaker's job. */
  private teammates(m: OfficeMessage): Bot[] {
    const job = m.jobId ?? this.bots.get(m.from)?.agent.jobId;
    return [...this.bots.values()].filter((b) => b.agent.id !== m.from && b.leaving < 0 && b.agent.jobId !== undefined && b.agent.jobId === job);
  }

  /** A message on its way: a small envelope to one listener, or a ripple out to the whole team. */
  private drawCarry(ctx: CanvasRenderingContext2D, colors: FlowColors, n: Note): void {
    if (n.m.to === undefined || n.age >= CARRY_SECONDS + 0.3) return;
    const from = this.endOf(n.m.from);
    if (from === undefined) return;
    const u = this.unit;
    const color = n.m.kind === 'question' || n.m.kind === 'answer' ? colors.asks : colors.chat;
    const k = this.reducedMotion ? 1 : easeInOut(clamp(n.age / CARRY_SECONDS, 0, 1));
    ctx.save();
    if (n.m.to === EVERYONE) {
      const reach = Math.max(u * 3, ...this.teammates(n.m).map((b) => Math.hypot(b.x - from.x, b.y - from.y)));
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 1 - k;
      ctx.beginPath();
      ctx.arc(from.x, from.y, reach * k + u, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const to = this.endOf(n.m.to);
    if (to === undefined) {
      ctx.restore();
      return;
    }
    const p = this.curve(from, to, { id: n.m.id, from: n.m.from, to: n.m.to, kind: 'handoff', at: n.m.at }).at(k);
    const w = u * 0.62;
    const h = u * 0.44;
    ctx.globalAlpha = n.age > CARRY_SECONDS ? 1 - (n.age - CARRY_SECONDS) / 0.3 : 1;
    ctx.fillStyle = colors.label;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(p.x - w / 2, p.y - h / 2, w, h, 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x - w / 2, p.y - h / 2);
    ctx.lineTo(p.x, p.y + h * 0.1);
    ctx.lineTo(p.x + w / 2, p.y - h / 2);
    ctx.stroke();
    ctx.restore();
  }

  private chip(ctx: CanvasRenderingContext2D, colors: FlowColors, x: number, y: number, text: string, color: string, alpha: number): void {
    const u = this.unit;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `700 ${Math.round(u * 0.52)}px ui-monospace, Menlo, monospace`;
    const w = ctx.measureText(text).width + u * 0.9;
    const h = u * 0.95;
    ctx.fillStyle = colors.label;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  private sizeOf(b: Bot): number {
    const u = this.unit;
    const base = b.agent.kind === 'watcher' ? u * 0.75 : b.agent.kind === 'hire' ? u * 0.88 : u;
    const pop = b.age < POP_SECONDS && !this.reducedMotion ? Math.max(0, easeOutBack(b.age / POP_SECONDS)) : 1;
    const gone = b.leaving < 0 ? 1 : 1 - clamp(b.leaving / LEAVE_SECONDS, 0, 1);
    const breathe = this.reducedMotion ? 1 : 1 + Math.sin(this.time * (b.agent.status === 'working' ? 3.2 : 1.4) + b.seed) * 0.035;
    return base * pop * gone * breathe;
  }

  private statusColor(colors: FlowColors, b: Bot): string {
    const s = b.agent.status;
    return s === 'working' ? colors.working : s === 'waiting-human' ? colors.waiting : s === 'done' ? colors.done : colors.idle;
  }

  private drawBot(ctx: CanvasRenderingContext2D, colors: FlowColors, b: Bot): void {
    const r = this.sizeOf(b);
    if (r <= 0.5) return;
    const u = this.unit;
    const ring = this.statusColor(colors, b);
    const alpha = b.leaving < 0 ? 1 : 1 - clamp(b.leaving / LEAVE_SECONDS, 0, 1);
    ctx.save();
    ctx.globalAlpha = alpha;

    if (b.age < POP_SECONDS * 1.6 && !this.reducedMotion && b.agent.kind !== 'watcher') {
      const k = b.age / (POP_SECONDS * 1.6);
      ctx.strokeStyle = ring;
      ctx.globalAlpha = alpha * (1 - k);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r + k * u * 2.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha;
    }
    if (b.caught > 0) {
      const k = 1 - b.caught / 0.8;
      ctx.strokeStyle = ring;
      ctx.globalAlpha = alpha * (1 - k) * 0.9;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r + k * u * 1.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha;
    }

    const glow = ctx.createRadialGradient(b.x, b.y, r * 0.6, b.x, b.y, r * 2.1);
    glow.addColorStop(0, ring);
    glow.addColorStop(1, 'transparent');
    ctx.globalAlpha = alpha * (b.agent.status === 'waiting-human' && !this.reducedMotion ? 0.3 + 0.25 * Math.sin(this.time * 4) : b.agent.status === 'working' ? 0.32 : 0.14);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(b.x, b.y, r * 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = alpha;

    const body = ctx.createRadialGradient(b.x - r * 0.35, b.y - r * 0.45, r * 0.1, b.x, b.y, r);
    const light = b.agent.status === 'done' ? 74 : 70;
    body.addColorStop(0, `hsl(${b.hue}, 70%, ${light + 12}%)`);
    body.addColorStop(1, `hsl(${b.hue}, 55%, ${light - 18}%)`);
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = this.selectedId === b.agent.id ? 3 : 2;
    ctx.strokeStyle = this.selectedId === b.agent.id ? colors.ink : ring;
    ctx.stroke();

    if (b.agent.status === 'working' && !this.reducedMotion) {
      ctx.fillStyle = ring;
      for (let i = 0; i < 3; i++) {
        const a = this.time * 2.4 + (i * Math.PI * 2) / 3 + b.seed;
        ctx.beginPath();
        ctx.arc(b.x + Math.cos(a) * r * 1.35, b.y + Math.sin(a) * r * 1.35, Math.max(1.5, r * 0.11), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const look = this.lookOf(b);
    const eyeY = b.y - r * 0.08;
    const open = b.blink > 0 && !this.reducedMotion ? 0.12 : b.agent.status === 'idle' || b.agent.status === 'done' ? 0.55 : 1;
    for (const side of [-1, 1]) {
      const ex = b.x + side * r * 0.33;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.ellipse(ex, eyeY, r * 0.2, r * 0.26 * open, 0, 0, Math.PI * 2);
      ctx.fill();
      if (open > 0.3) {
        ctx.fillStyle = '#1b2329';
        ctx.beginPath();
        ctx.arc(ex + look.x * r * 0.08, eyeY + look.y * r * 0.08, r * 0.11, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (b.agent.status === 'done') {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(1.5, r * 0.1);
      ctx.beginPath();
      ctx.moveTo(b.x - r * 0.22, b.y + r * 0.42);
      ctx.lineTo(b.x - r * 0.05, b.y + r * 0.58);
      ctx.lineTo(b.x + r * 0.26, b.y + r * 0.3);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** A bot looks at whoever it is passing work with, else where it drifts. */
  private lookOf(b: Bot): Point {
    for (const t of this.threads.values()) {
      if (t.fading >= 0) continue;
      const other = t.link.from === b.agent.id ? t.link.to : t.link.to === b.agent.id ? t.link.from : undefined;
      const p = other === undefined ? undefined : this.endOf(other);
      if (p) {
        const d = Math.hypot(p.x - b.x, p.y - b.y) || 1;
        return { x: (p.x - b.x) / d, y: (p.y - b.y) / d };
      }
    }
    const v = Math.hypot(b.vx, b.vy);
    return v < 2 ? { x: 0, y: 0 } : { x: b.vx / v, y: b.vy / v };
  }

  private drawWords(ctx: CanvasRenderingContext2D, colors: FlowColors, b: Bot): void {
    const r = this.sizeOf(b);
    if (r <= 0.5) return;
    const u = this.unit;
    ctx.save();
    ctx.globalAlpha = b.leaving < 0 ? 1 : 1 - clamp(b.leaving / LEAVE_SECONDS, 0, 1);
    ctx.textAlign = 'center';
    ctx.fillStyle = colors.ink;
    ctx.font = `600 ${Math.round(u * 0.6)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillText(b.agent.name, b.x, b.y + r + u * 0.95);
    if (b.agent.status === 'waiting-human') {
      ctx.fillStyle = colors.waiting;
      ctx.font = `800 ${Math.round(u * 0.9)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText('?', b.x + r * 0.95, b.y - r * 0.75 + (this.reducedMotion ? 0 : Math.sin(this.time * 4) * 2));
    }
    const said = this.saying(b.agent.id);
    if (said !== undefined) {
      const fade = clamp((SPEAK_SECONDS - said.age) / 0.6, 0, 1) * clamp(said.age / 0.25, 0, 1);
      const to = said.m.to === undefined ? '' : said.m.to === EVERYONE ? 'to the team: ' : said.m.to === USER ? 'to you: ' : `to ${this.bots.get(said.m.to)?.agent.name ?? 'a teammate'}: `;
      const accent = said.m.kind === 'question' || said.m.kind === 'answer' ? colors.asks : said.m.kind === 'progress' ? colors.inkSoft : colors.chat;
      this.bubble(ctx, colors, b.x, b.y - r - u * 0.5, `${to}“${said.m.text}”`, fade, accent);
    } else {
      // While anyone talks, what they say is the story: a changed activity waits for a hover or a click.
      const show = this.selectedId === b.agent.id || this.hoverId === b.agent.id || (b.say > 0 && this.notes.size === 0);
      const text = b.agent.activity;
      if (show && text) {
        const fade = this.selectedId === b.agent.id || this.hoverId === b.agent.id ? 1 : clamp(b.say / 0.6, 0, 1);
        this.bubble(ctx, colors, b.x, b.y - r - u * 0.5, text, fade);
      }
    }
    ctx.restore();
  }

  private bubble(ctx: CanvasRenderingContext2D, colors: FlowColors, x: number, bottom: number, text: string, alpha: number, accent?: string): void {
    const u = this.unit;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = `500 ${Math.round(u * 0.58)}px ui-sans-serif, system-ui, sans-serif`;
    const max = u * 11;
    const words = text.split(' ');
    const lines: string[] = [];
    let line = '';
    for (const w of words) {
      const next = line === '' ? w : `${line} ${w}`;
      if (ctx.measureText(next).width > max && line !== '') {
        lines.push(line);
        line = w;
      } else line = next;
    }
    if (line !== '') lines.push(line);
    const shown = lines.slice(0, 4);
    if (lines.length > shown.length) shown[shown.length - 1] = `${shown[shown.length - 1]}…`;
    const lh = u * 0.78;
    const w = Math.max(...shown.map((l) => ctx.measureText(l).width)) + u * 1.1;
    const h = shown.length * lh + u * 0.6;
    const left = clamp(x - w / 2, 4, this.w - w - 4);
    let top = bottom - h - u * 0.35;
    const tail = top + h;
    for (let moved = true; moved; ) {
      moved = false;
      for (const p of this.placed) {
        if (left < p.r && left + w > p.l && top < p.b && top + h > p.t) {
          top = p.t - h - u * 0.25;
          moved = true;
        }
      }
    }
    top = Math.max(4, top);
    this.placed.push({ l: left, t: top, r: left + w, b: top + h });
    ctx.fillStyle = colors.label;
    ctx.strokeStyle = accent ?? colors.inkSoft;
    ctx.lineWidth = accent === undefined ? 1 : 2;
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, u * 0.5);
    ctx.fill();
    ctx.stroke();
    if (top + h === tail) {
      ctx.beginPath();
      ctx.moveTo(x - u * 0.3, top + h);
      ctx.lineTo(x, top + h + u * 0.35);
      ctx.lineTo(x + u * 0.3, top + h);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(x, top + h);
      ctx.lineTo(x, tail + u * 0.35);
      ctx.stroke();
    }
    ctx.fillStyle = colors.labelInk;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    shown.forEach((l, i) => ctx.fillText(l, left + u * 0.55, top + u * 0.32 + i * lh));
    ctx.restore();
  }

  /** The bot under a point, nearest first. */
  botAt(p: Point): string | null {
    let best: string | null = null;
    let bestD = Infinity;
    for (const b of this.bots.values()) {
      if (b.leaving >= 0) continue;
      const d = Math.hypot(b.x - p.x, b.y - p.y);
      if (d < this.sizeOf(b) + this.unit * 0.6 && d < bestD) {
        best = b.agent.id;
        bestD = d;
      }
    }
    return best;
  }
}

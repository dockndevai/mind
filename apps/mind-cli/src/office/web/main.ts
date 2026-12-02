import type { OfficeAgent, OfficeAgentStatus, OfficeFeedMessage, OfficeSnapshot } from '@openclaw-mind/contracts';
import { appearanceFor } from './appearance.js';
import { diffSnapshots } from './diff.js';
import { drawBackdrop } from './draw.js';
import { WORLD } from './geometry.js';
import { readPalette, type Palette } from './palette.js';
import { Room } from './room.js';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing from the page`);
  return el as T;
};

const canvas = $<HTMLCanvasElement>('room');
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
const room = new Room();
const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
room.reducedMotion = reducedQuery.matches;
reducedQuery.addEventListener('change', () => (room.reducedMotion = reducedQuery.matches));

const STATUS_LABEL: Record<OfficeAgentStatus, string> = { working: 'Working', idle: 'Idle', 'waiting-human': 'Needs you', done: 'Done' };
const KIND_LABEL: Record<OfficeAgent['kind'], string> = { resident: 'Resident', hire: 'Temporary hire', watcher: 'Watcher' };
const STATUS_ORDER: Record<OfficeAgentStatus, number> = { 'waiting-human': 0, working: 1, idle: 2, done: 3 };

interface State {
  snapshot: OfficeSnapshot | null;
  unavailable: { source: string; message: string } | null;
  connected: boolean;
}
const state: State = { snapshot: null, unavailable: null, connected: false };

// ---- canvas sizing and theme ----
let palette: Palette = readPalette(document.documentElement);
let backdrop = document.createElement('canvas');
let scale = 1;
let dpr = 1;

function isFeedMessage(x: unknown): x is OfficeFeedMessage {
  if (typeof x !== 'object' || x === null) return false;
  const m = x as Record<string, unknown>;
  if (m['type'] === 'unavailable') return typeof m['message'] === 'string' && typeof m['source'] === 'string';
  if (m['type'] !== 'snapshot') return false;
  const s = m['snapshot'] as Record<string, unknown> | undefined;
  return typeof s === 'object' && s !== null && Array.isArray(s['agents']) && Array.isArray(s['jobs']) && typeof s['source'] === 'string';
}

function resize(): void {
  const cssWidth = canvas.clientWidth;
  if (cssWidth === 0) return;
  dpr = Math.min(2.5, window.devicePixelRatio || 1);
  scale = cssWidth / WORLD.w;
  room.compact = scale < 0.5;
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(WORLD.h * scale * dpr);
  palette = readPalette(document.documentElement);
  backdrop = document.createElement('canvas');
  backdrop.width = canvas.width;
  backdrop.height = canvas.height;
  const bctx = backdrop.getContext('2d') as CanvasRenderingContext2D;
  bctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
  drawBackdrop(bctx, palette);
}
new ResizeObserver(resize).observe(canvas);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', resize);

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  room.tick(dt);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(backdrop, 0, 0);
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
  room.render(ctx, {
    scale,
    time: room.time,
    reducedMotion: room.reducedMotion,
    palette,
    jobs: state.snapshot?.jobs ?? [],
    jobsAvailable: state.snapshot?.source === 'demo' || state.snapshot?.source === 'mind',
    compact: scale < 0.5,
  });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---- selection ----
function select(id: string | null): void {
  room.selectedId = room.selectedId === id ? null : id;
  renderPanel();
}
canvas.addEventListener('click', (e) => {
  const r = canvas.getBoundingClientRect();
  select(room.actorAt({ x: ((e.clientX - r.left) / r.width) * WORLD.w, y: ((e.clientY - r.top) / r.height) * WORLD.h }) ?? room.selectedId);
});

// ---- panel and header ----
const peopleEl = $('people');
const detailEl = $('detail');
const noticeEl = $('notice');
const connEl = $('conn');
const sourceEl = $('source');

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function since(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function pill(status: OfficeAgentStatus): HTMLElement {
  return el('span', `pill pill-${status}`, STATUS_LABEL[status]);
}

function swatch(id: string): HTMLElement {
  const s = el('span', 'swatch');
  s.style.background = appearanceFor(id).body;
  return s;
}

function renderPanel(): void {
  const snap = state.snapshot;
  const agents = [...(snap?.agents ?? [])].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name));
  if (room.selectedId && !agents.some((a) => a.id === room.selectedId)) room.selectedId = null;
  peopleEl.replaceChildren(
    ...agents.map((a) => {
      const li = el('li');
      const btn = el('button', 'person');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(room.selectedId === a.id));
      const top = el('span', 'person-top');
      top.append(swatch(a.id), el('span', 'person-name', a.name), pill(a.status));
      btn.append(top, el('span', 'person-sub', a.activity ?? a.role ?? KIND_LABEL[a.kind]));
      btn.addEventListener('click', () => select(a.id));
      li.append(btn);
      return li;
    }),
  );
  const chosen = agents.find((a) => a.id === room.selectedId);
  if (!chosen) {
    detailEl.hidden = true;
    detailEl.replaceChildren();
  } else {
    const job = snap?.jobs.find((j) => j.id === chosen.jobId);
    const rows: Array<[string, string]> = [
      ['Role', chosen.role ?? KIND_LABEL[chosen.kind]],
      ['Type', KIND_LABEL[chosen.kind]],
      ['Doing', chosen.activity ?? 'Nothing in particular'],
      ['Job', job ? `${job.title} (${job.phase})` : (chosen.jobId ?? 'None')],
      ...(job?.costUsd === undefined ? [] : [['Job cost', `$${job.costUsd.toFixed(2)} so far`] as [string, string]]),
      ['In this state', since(chosen.since)],
    ];
    const dl = el('dl');
    for (const [k, v] of rows) dl.append(el('dt', undefined, k), el('dd', undefined, v));
    detailEl.hidden = false;
    detailEl.replaceChildren(el('h3', undefined, chosen.name), dl);
  }
  const counts = { working: 0, 'waiting-human': 0, idle: 0, done: 0 };
  for (const a of agents) counts[a.status]++;
  $('n-working').textContent = String(counts.working);
  $('n-waiting').textContent = String(counts['waiting-human']);
  $('n-idle').textContent = String(counts.idle);
  $('waiting-stat').dataset['alert'] = counts['waiting-human'] > 0 ? 'true' : 'false';
  canvas.setAttribute(
    'aria-label',
    `Office with ${agents.length} agents: ${counts.working} working, ${counts['waiting-human']} waiting on you, ${counts.idle} idle.`,
  );
  renderNotice();
}

function renderNotice(): void {
  const title = el('strong');
  const body = el('p');
  let tone: 'bad' | 'quiet' | null = null;
  if (!state.connected) {
    tone = 'bad';
    title.textContent = 'Lost connection to the MIND office server';
    body.textContent = 'Is `mind office` still running? This page reconnects on its own.';
  } else if (state.unavailable) {
    tone = 'bad';
    title.textContent = state.unavailable.source === 'openclaw' ? 'Cannot reach OpenClaw' : 'The data source is unavailable';
    body.textContent = state.unavailable.message;
  } else if (state.snapshot && state.snapshot.agents.length === 0) {
    tone = 'quiet';
    const demo = state.snapshot.source === 'demo';
    title.textContent = demo ? 'The demo office is between shifts' : 'No agent is working right now';
    body.textContent = demo ? 'The next arrivals walk in within a few seconds.' : 'Agents walk in when they start work and leave when they are done.';
  }
  noticeEl.hidden = tone === null;
  noticeEl.dataset['tone'] = tone ?? '';
  noticeEl.replaceChildren(title, body);
  document.body.dataset['stale'] = String(!state.connected || state.unavailable !== null);
}

function renderSource(): void {
  const demo = state.snapshot?.source === 'demo';
  sourceEl.dataset['kind'] = state.snapshot ? state.snapshot.source : 'pending';
  sourceEl.textContent = state.snapshot ? (demo ? 'Demo, scripted simulation' : state.snapshot.source === 'mind' ? 'Live from MIND jobs' : 'Live from OpenClaw') : 'Connecting';
  connEl.textContent = state.connected ? (state.unavailable ? 'Source down' : 'Connected') : 'Reconnecting';
  connEl.dataset['ok'] = String(state.connected && !state.unavailable);
}

// ---- event stream ----
function handle(message: OfficeFeedMessage): void {
  if (message.type === 'unavailable') {
    state.unavailable = { source: message.source, message: message.message };
  } else {
    state.unavailable = null;
    room.apply(diffSnapshots(state.snapshot, message.snapshot), state.snapshot === null);
    state.snapshot = message.snapshot;
  }
  renderSource();
  renderPanel();
}

const events = new EventSource('/events');
events.addEventListener('open', () => {
  state.connected = true;
  renderSource();
  renderNotice();
});
events.addEventListener('error', () => {
  state.connected = false;
  renderSource();
  renderNotice();
});
events.addEventListener('message', (e: MessageEvent<string>) => {
  try {
    const parsed: unknown = JSON.parse(e.data);
    if (isFeedMessage(parsed)) handle(parsed);
    else console.warn('Ignoring a malformed office message', parsed);
  } catch (err) {
    console.warn('Ignoring an unreadable office message', err);
  }
});
setInterval(renderPanel, 15_000);
renderSource();
renderNotice();

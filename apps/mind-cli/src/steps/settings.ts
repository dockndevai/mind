import type { OpenClaw } from '../openclaw/port.js';

/** A value MIND wants at an OpenClaw config path. Objects and lists are merged into what is there, never replace it. */
export interface Setting {
  path: string;
  value: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether `have` already holds `want`: objects key by key, lists by holding every wanted item, anything else by equality. */
export function holds(have: unknown, want: unknown): boolean {
  if (isObject(want)) return isObject(have) && Object.entries(want).every(([k, v]) => holds(have[k], v));
  if (Array.isArray(want)) return Array.isArray(have) && want.every((w) => have.some((h) => JSON.stringify(h) === JSON.stringify(w)));
  return have === want;
}

/** `want` merged into `have`, keeping every key and list item the user had. */
export function merged(have: unknown, want: unknown): unknown {
  if (isObject(want)) {
    const base = isObject(have) ? { ...have } : {};
    for (const [k, v] of Object.entries(want)) base[k] = merged(base[k], v);
    return base;
  }
  if (Array.isArray(want)) {
    const base = Array.isArray(have) ? [...(have as unknown[])] : [];
    for (const w of want) if (!base.some((h) => JSON.stringify(h) === JSON.stringify(w))) base.push(w);
    return base;
  }
  return want;
}

export async function unmet(openclaw: OpenClaw, settings: readonly Setting[]): Promise<Setting[]> {
  const out: Setting[] = [];
  for (const s of settings) if (!holds(await openclaw.getConfig(s.path), s.value)) out.push(s);
  return out;
}

/** What each path held before MIND first changed it (`null` for unset), kept in `restore[key]` so undo can put it back. */
const recorded = (restore: Record<string, string>, key: string): Record<string, unknown> =>
  restore[key] ? (JSON.parse(restore[key]) as Record<string, unknown>) : {};

export async function applySettings(openclaw: OpenClaw, settings: readonly Setting[], restore: Record<string, string>, key: string): Promise<void> {
  const before = recorded(restore, key);
  const ops = [];
  for (const s of await unmet(openclaw, settings)) {
    const have = await openclaw.getConfig(s.path);
    if (!(s.path in before)) before[s.path] = have ?? null;
    ops.push({ path: s.path, value: merged(have, s.value) });
  }
  restore[key] = JSON.stringify(before);
  await openclaw.setConfig(ops);
}

export async function undoSettings(openclaw: OpenClaw, restore: Record<string, string>, key: string): Promise<void> {
  for (const [path, value] of Object.entries(recorded(restore, key))) {
    if (value === null) await openclaw.unsetConfig(path);
    else await openclaw.setConfig([{ path, value }]);
  }
  restore[key] = '';
}

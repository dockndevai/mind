import type { OpenClaw } from '../openclaw/port.js';

/** A value MIND wants at an OpenClaw config path. Objects and lists are merged into what is there, never replace it. */
export interface Setting {
  path: string;
  value: unknown;
  /** Replace what is there instead of merging, for values whose order matters, such as a command's arguments. */
  exact?: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON with object keys sorted, so two list items match whatever key order OpenClaw saved them in. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** The item of `list` that `item` names by its `id`. OpenClaw reads a model back with its catalogue details filled in, so an item with an id is matched by it. */
const byId = (list: readonly unknown[], item: unknown): number =>
  isObject(item) && typeof item['id'] === 'string' ? list.findIndex((x) => isObject(x) && x['id'] === item['id']) : -1;

/** Whether `have` already holds `want`: objects key by key, lists by holding every wanted item, anything else by equality. */
export function holds(have: unknown, want: unknown): boolean {
  if (isObject(want)) return isObject(have) && Object.entries(want).every(([k, v]) => holds(have[k], v));
  if (Array.isArray(want)) return Array.isArray(have) && want.every((w) => have.some((h) => same(h, w)) || (byId(have, w) >= 0 && holds(have[byId(have, w)], w)));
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
    for (const w of want) {
      const at = byId(base, w);
      if (at >= 0) base[at] = merged(base[at], w);
      else if (!base.some((h) => same(h, w))) base.push(w);
    }
    return base;
  }
  return want;
}

export async function unmet(openclaw: OpenClaw, settings: readonly Setting[]): Promise<Setting[]> {
  const out: Setting[] = [];
  for (const s of settings) {
    const have = await openclaw.getConfig(s.path);
    if (!(s.exact ? same(have, s.value) : holds(have, s.value))) out.push(s);
  }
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
    ops.push({ path: s.path, value: s.exact ? s.value : merged(have, s.value) });
  }
  restore[key] = JSON.stringify(before);
  await openclaw.setConfig(ops);
}

export async function undoSettings(openclaw: OpenClaw, restore: Record<string, string>, key: string): Promise<void> {
  // Newest first, so a path set inside another (tts.providers.x inside tts) is put back before its parent.
  for (const [path, value] of Object.entries(recorded(restore, key)).reverse()) {
    if (value === null) await openclaw.unsetConfig(path);
    else await openclaw.setConfig([{ path, value }]);
  }
  restore[key] = '';
}

const KEYS = [
  'floorA', 'floorB', 'floorLine', 'rug', 'wall', 'wallTrim', 'sky', 'skyGlow', 'desk', 'deskEdge', 'deskShadow',
  'screenOff', 'screenOn', 'screenInk', 'ink', 'inkSoft', 'working', 'waiting', 'idle', 'bubble', 'bubbleInk', 'halo',
  'sofa', 'plant', 'plantDark', 'board', 'boardInk', 'lamp', 'outside',
] as const;

export type Palette = Record<(typeof KEYS)[number], string>;

/** The room is painted from CSS custom properties named --o-<key>, so the stylesheet owns every colour and both themes. */
export function readPalette(el: Element): Palette {
  const style = getComputedStyle(el);
  const out = {} as Palette;
  for (const k of KEYS) out[k] = style.getPropertyValue(`--o-${k}`).trim() || '#888';
  return out;
}

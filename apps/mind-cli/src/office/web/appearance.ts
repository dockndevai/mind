export interface Appearance {
  body: string;
  bodyDark: string;
  skin: string;
  hair: string;
  hairStyle: 0 | 1 | 2 | 3 | 4;
}

/** FNV-1a. Stable across runs, so an agent keeps its look. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Sweatshirt colours picked to stay apart from each other and from the status colours. No purples.
const BODIES = ['#2f8f83', '#d9822b', '#4a7fb5', '#c2503f', '#6d9a3f', '#d4a72c', '#b5604f', '#3d6f8e', '#8a9a3b', '#c46a8a', '#4f8f5e', '#a1673a'];
const SKINS = ['#f2d0b0', '#e0b088', '#c68e62', '#a2693f', '#7a4a2c', '#f6dcc4'];
const HAIRS = ['#2a2118', '#4a3322', '#7a5230', '#b8863b', '#1c2430', '#8c8f94'];

function darken(hex: string, by: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number): number => Math.round(((n >> shift) & 255) * (1 - by));
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

export function appearanceFor(id: string): Appearance {
  const h = hashString(id);
  const body = BODIES[h % BODIES.length] as string;
  return {
    body,
    bodyDark: darken(body, 0.28),
    skin: SKINS[(h >>> 4) % SKINS.length] as string,
    hair: HAIRS[(h >>> 8) % HAIRS.length] as string,
    hairStyle: ((h >>> 12) % 5) as Appearance['hairStyle'],
  };
}

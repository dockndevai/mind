/** One declaration of the OpenClaw versions MIND supports (ADR-0005). */
export const MIND_VERSION = '0.1.0';
export const MIN_OPENCLAW_VERSION = '2026.11.13';
export const TESTED_OPENCLAW_VERSION = '2026.12.4';
/** The persona's model. It runs through the local Claude Code login, not an API key. */
export const DEFAULT_PERSONA_MODEL = 'anthropic/claude-sonnet-5-5';
/** Installs the version MIND is tested against, not `latest`, which may be newer than anything MIND has run on. */
export const OPENCLAW_INSTALL_COMMAND = `npm install -g openclaw@${TESTED_OPENCLAW_VERSION}`;

const OPENCLAW_VERSION = /^(\d{4})\.(\d{1,2})\.(\d+)(?:-beta\.(\d+))?$/;

interface ParsedVersion {
  segments: [number, number, number];
  /** Undefined for a release. A beta sorts below the release it precedes. */
  beta: number | undefined;
}

function parse(version: string): ParsedVersion | null {
  const m = OPENCLAW_VERSION.exec(version);
  if (!m) return null;
  return {
    segments: [Number(m[1]), Number(m[2]), Number(m[3])],
    beta: m[4] === undefined ? undefined : Number(m[4]),
  };
}

export function isOpenClawVersion(value: string): boolean {
  return parse(value) !== null;
}

/** Pull `2026.11.13` out of text such as `OpenClaw 2026.11.13 (4325eea)`. */
export function extractOpenClawVersion(text: string): string | null {
  const m = /\b(\d{4}\.\d{1,2}\.\d+(?:-beta\.\d+)?)\b/.exec(text);
  return m?.[1] ?? null;
}

/** Numeric comparison by segment. Throws on a string that is not `YYYY.M.P[-beta.N]`. */
export function compareOpenClawVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) throw new Error(`Not an OpenClaw version: ${pa ? b : a}`);
  for (let i = 0; i < 3; i++) {
    const d = pa.segments[i]! - pb.segments[i]!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (pa.beta === pb.beta) return 0;
  if (pa.beta === undefined) return 1;
  if (pb.beta === undefined) return -1;
  return pa.beta < pb.beta ? -1 : 1;
}

/**
 * Node ranges MIND supports: 24.22.1 or newer on 24.x, or 26.12.1 or newer. These are the security patch levels
 * OpenClaw asks for (older ones may trust certificates from the October 2026 eMudhra key compromise).
 */
export const SUPPORTED_NODE = '>=24.22.1 <25 or >=26.12.1';

export function isSupportedNode(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])] as const;
  const atLeast = (min: readonly [number, number, number]) => v[0] > min[0] || (v[0] === min[0] && (v[1] > min[1] || (v[1] === min[1] && v[2] >= min[2])));
  return (v[0] === 24 && atLeast([24, 22, 1])) || atLeast([26, 12, 1]);
}

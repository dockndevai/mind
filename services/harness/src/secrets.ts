import type { SecretFinding } from '@openclaw-mind/contracts';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * ARCHITECTURE: Governance, Secret scan. A pure scanner over a unified diff. Only added lines are read, so a secret the
 * change removes is not a finding. A finding carries a masked preview and a fingerprint, never the value.
 */

export interface SecretRule {
  id: string;
  pattern: RegExp;
  /** The capture group that holds the secret. The whole match when unset. */
  group?: number;
  /** Rejects a match that is not a secret after all. */
  accept?: (value: string) => boolean;
}

/** Shannon entropy in bits per character. */
export function entropy(text: string): number {
  if (text === '') return 0;
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / text.length) * Math.log2(n / text.length);
  return bits;
}

/** Words that mark a value as made up. A real key never contains them, a documented sample or a test value always does. */
const SAMPLE = /(example|placeholder|dummy|your[-_ ]|xxxx|0000000|\*{3,}|redacted)/i;
/** The same, plus the words a hand-written test or config value uses. Only the generic rule needs these. */
const PLACEHOLDER = /(example|placeholder|changeme|change[-_]me|your[-_ ]|<[^>]*>|dummy|fake|sample|redacted|xxxx|\*{3,}|todo|lorem|test|secret[-_]?value|password123|1234567|abcdef|\$\{|\{\{|process\.env|os\.environ)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{56}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$/i;
const REPEATED = /(.)\1{7,}/;

/** A token with a known shape: reject only the obvious samples. */
const shaped = (min = 3): ((v: string) => boolean) => (v) => !SAMPLE.test(v) && !REPEATED.test(v) && entropy(v) >= min;

/** A value next to a name like `password`: it must look random, not like a word, an id, a hash or a path. */
function randomLooking(v: string): boolean {
  if (PLACEHOLDER.test(v) || UUID.test(v) || HASH.test(v) || REPEATED.test(v)) return false;
  if (/^(\.{0,2}\/|https?:\/\/|[a-z]+:\/\/)/i.test(v)) return false;
  return /\d/.test(v) && /[a-z]/i.test(v) && entropy(v) >= 3.3;
}

/** Most specific first: a span matched by one rule is not reported again by a later one. */
export const SECRET_RULES: readonly SecretRule[] = [
  { id: 'private-key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, accept: (v) => !SAMPLE.test(v) && !REPEATED.test(v) },
  { id: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, accept: shaped() },
  { id: 'github-token', pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g, accept: shaped() },
  { id: 'anthropic-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, accept: shaped() },
  { id: 'openai-key', pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g, accept: (v) => shaped(3.5)(v) && /\d/.test(v) },
  { id: 'slack-token', pattern: /\bxox[bpars]-[A-Za-z0-9-]{10,}/g, accept: (v) => shaped()(v) && /\d/.test(v) },
  { id: 'stripe-key', pattern: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g, accept: shaped() },
  { id: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, accept: shaped() },
  { id: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, accept: (v) => !SAMPLE.test(v) },
  {
    id: 'generic-secret',
    pattern: /\b[A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']([^"'\s]{16,})["']/gi,
    group: 1,
    accept: randomLooking,
  },
];

const MAX_LINE = 20_000;

/** The first four characters of a value and `***`. Short values show less, so the preview never gives the value away. */
export const maskValue = (value: string): string => `${value.slice(0, Math.min(4, Math.floor(value.length / 4)))}***`;

/** A hash of what the finding is: the same secret in the same file has the same fingerprint wherever its line moves. */
export const fingerprintOf = (rule: string, file: string, value: string): string => createHash('sha256').update(`${rule}\0${file}\0${value}`).digest('hex').slice(0, 16);

interface Hit {
  rule: string;
  value: string;
  start: number;
  end: number;
}

/** The secrets in one line of text. A span a more specific rule took is not taken again. */
function scanText(text: string, rules: readonly SecretRule[]): Hit[] {
  const hits: Hit[] = [];
  for (const rule of rules) {
    for (const m of text.slice(0, MAX_LINE).matchAll(new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`))) {
      const value = m[rule.group ?? 0];
      if (value === undefined || m.index === undefined) continue;
      const start = m.index + (rule.group === undefined ? 0 : m[0].indexOf(value));
      const end = start + value.length;
      if (rule.accept !== undefined && !rule.accept(value)) continue;
      if (hits.some((h) => start < h.end && end > h.start)) continue;
      hits.push({ rule: rule.id, value, start, end });
    }
  }
  return hits;
}

export interface AddedLine {
  file: string;
  /** Line number in the new file. */
  line: number;
  text: string;
}

/** The lines a unified diff adds, with the file and line number each has afterwards. Deleted files and binary files add nothing. */
export function addedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  let file: string | undefined;
  let line = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      inHunk = false;
      file = undefined;
    } else if (!inHunk && raw.startsWith('+++ ')) {
      const name = raw.slice(4).replace(/^"|"$/g, '').replace(/\t.*$/, '');
      file = name === '/dev/null' ? undefined : name.replace(/^b\//, '');
    } else if (raw.startsWith('@@')) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
      line = Number(m?.[1] ?? 0);
      inHunk = m !== null;
    } else if (inHunk && file !== undefined) {
      if (raw.startsWith('+')) out.push({ file, line: line++, text: raw.slice(1) });
      else if (raw.startsWith(' ')) line++;
    }
  }
  return out;
}

/** Everything in the added lines of `diff` that looks like a credential, in file and line order. */
export function scanDiff(diff: string, rules: readonly SecretRule[] = SECRET_RULES): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { file, line, text } of addedLines(diff)) {
    for (const hit of scanText(text, rules)) {
      findings.push({ file, line, rule: hit.rule, preview: maskValue(hit.value), fingerprint: fingerprintOf(hit.rule, file, hit.value) });
    }
  }
  return findings;
}

/** The findings the user has not allowed. */
export const unallowed = (findings: readonly SecretFinding[], allowed: readonly string[] = []): SecretFinding[] => findings.filter((f) => !allowed.includes(f.fingerprint));

/** Findings of several scanners as one list. The first scanner to report a file and line keeps it, and a fingerprint is listed once. */
export function mergeFindings(...lists: readonly (readonly SecretFinding[])[]): SecretFinding[] {
  const out: SecretFinding[] = [];
  for (const f of lists.flat()) {
    if (!out.some((o) => o.fingerprint === f.fingerprint || (o.file === f.file && o.line === f.line))) out.push(f);
  }
  return out;
}

/** The text with every credential-looking value, and every literal in `literals`, replaced. For output a harness keeps or shows. */
export function redactSecrets(text: string, literals: readonly string[] = []): string {
  let out = text;
  for (const v of literals.filter((l) => l.length >= 8).sort((a, b) => b.length - a.length)) out = out.split(v).join('<redacted>');
  return out
    .split('\n')
    .map((line) => {
      let redacted = line;
      for (const hit of scanText(line, SECRET_RULES).sort((a, b) => b.start - a.start)) redacted = `${redacted.slice(0, hit.start)}<redacted>${redacted.slice(hit.end)}`;
      return redacted;
    })
    .join('\n');
}

/** One line of a finding for a person: where and what, never the value. */
export const describeFinding = (f: SecretFinding): string => `${f.file}:${f.line} ${f.rule} ${f.preview}`;

// ---- gitleaks, when it is installed ----------------------------------------------------------------------------

/** Scans the commits `base..head` of the repository at `cwd`. Resolves to nothing when the tool is absent or fails: it adds findings and never blocks on its own failure. */
export type GitleaksPort = (req: { cwd: string; base: string; head: string }) => Promise<SecretFinding[]>;

interface GitleaksRecord {
  RuleID?: string;
  File?: string;
  StartLine?: number;
  Fingerprint?: string;
}

/** gitleaks' JSON report as findings. Its own fingerprint is a location, so it is hashed; its secret is redacted by the flags we pass and ignored here. */
export function parseGitleaksReport(json: string): SecretFinding[] {
  let records: unknown;
  try {
    records = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(records)) return [];
  return (records as GitleaksRecord[])
    .filter((r) => typeof r.File === 'string' && r.File !== '')
    .map((r) => {
      const rule = `gitleaks:${r.RuleID ?? 'unknown'}`;
      const file = r.File as string;
      return { file, line: r.StartLine ?? 0, rule, preview: '***', fingerprint: fingerprintOf(rule, file, r.Fingerprint ?? `${file}:${r.StartLine ?? 0}`) };
    });
}

const execute = (file: string, args: readonly string[], cwd: string): Promise<{ code: number | 'missing'; }> =>
  new Promise((resolve) => {
    execFile(file, [...args], { cwd, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (err) => {
      if (err === null) return resolve({ code: 0 });
      const e = err as NodeJS.ErrnoException & { code?: string | number };
      resolve({ code: e.code === 'ENOENT' ? 'missing' : typeof e.code === 'number' ? e.code : 1 });
    });
  });

/** The real thing: `gitleaks detect` over the commits, if `gitleaks` is on the PATH. Redacted, so no value reaches a file or a log. */
export const runGitleaks: GitleaksPort = async ({ cwd, base, head }) => {
  const dir = await mkdtemp(join(tmpdir(), 'mind-gitleaks-'));
  try {
    const report = join(dir, 'report.json');
    const { code } = await execute('gitleaks', ['detect', '--source', cwd, '--log-opts', `${base}..${head}`, '--report-format', 'json', '--report-path', report, '--redact', '--no-banner', '--no-color'], cwd);
    return code === 'missing' ? [] : parseGitleaksReport(await readFile(report, 'utf8').catch(() => '[]'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

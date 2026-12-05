import { describe, expect, it } from 'vitest';
import { addedLines, mergeFindings, parseGitleaksReport, redactSecrets, scanDiff, unallowed } from '../src/secrets.js';

// Every key here is built from pieces, so this file itself holds nothing a scanner would flag, and none is real.
const AWS = ['AKIA', 'Q7XM2NB4VLP9RT3W'].join('');
const GHP = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const GHO = ['gho', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const GHS = ['ghs', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
const GH_PAT = ['github', '_pat_', '11AbCdEfG0hIjKlMnOpQrS_tUvWxYz1234567890aBcDeFgHiJkLmNoPq'].join('');
const ANTHROPIC = ['sk', '-ant-', 'api03-Xk29fJw8LmQ1vB7nZc4RtYh6Ps5Ud'].join('');
const OPENAI = ['sk', '-', 'Jd82kLm4Qx7ZpW3vRb9TnYc6Hs1Fg5UaEo0NiBt'].join('');
const OPENAI_PROJ = ['sk', '-proj-', 'Jd82kLm4Qx7ZpW3vRb9TnYc6Hs1Fg5UaEo0NiBt'].join('');
const SLACK = ['xox', 'b-', '2849301726-5938172640-Kp3Zx9Lm2Qv7Rt4Yw8Ub1Nc'].join('');
const STRIPE = ['sk', '_live_', 'Zq8Lm2Xv9Kp4Rt7Wn3Yb6Hc1'].join('');
const STRIPE_RESTRICTED = ['rk', '_live_', 'Zq8Lm2Xv9Kp4Rt7Wn3Yb6Hc1'].join('');
const GOOGLE = ['AIza', 'SyD3k9Lm2Qx7Zp4Vr8Tn1Yc6Hs5Fg0UaEoN'].join('');
const PRIVATE_KEY = ['-----BEGIN ', 'RSA PRIVATE KEY', '-----'].join('');
const JWT = ['eyJ', 'hbGciOiJIUzI1NiJ9', '.eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dQw4w9WgXcQ2kLm8Zp3Rt7'].join('');
const GENERIC = 'Xk29fJw8LmQ1vB7nZc4R';

/** A one-file diff that adds `lines`, starting at line 10. */
const adding = (lines: readonly string[], file = 'src/config.ts'): string =>
  [`diff --git a/${file} b/${file}`, 'index 111..222 100644', `--- a/${file}`, `+++ b/${file}`, `@@ -9,0 +10,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n');

const rulesIn = (line: string): string[] => scanDiff(adding([line])).map((f) => f.rule);

describe('the secret scanner finds each kind of credential in added lines', () => {
  const cases: [string, string, string][] = [
    ['aws-access-key', `const id = '${AWS}';`, AWS],
    ['github-token', `GH=${GHP}`, GHP],
    ['github-token', `GH=${GHO}`, GHO],
    ['github-token', `GH=${GHS}`, GHS],
    ['github-token', `GH=${GH_PAT}`, GH_PAT],
    ['anthropic-key', `ANTHROPIC_API_KEY=${ANTHROPIC}`, ANTHROPIC],
    ['openai-key', `OPENAI=${OPENAI}`, OPENAI],
    ['openai-key', `OPENAI=${OPENAI_PROJ}`, OPENAI_PROJ],
    ['slack-token', `slack: ${SLACK}`, SLACK],
    ['stripe-key', `stripe = "${STRIPE}"`, STRIPE],
    ['stripe-key', `stripe = "${STRIPE_RESTRICTED}"`, STRIPE_RESTRICTED],
    ['google-api-key', `key: ${GOOGLE}`, GOOGLE],
    ['private-key', PRIVATE_KEY, PRIVATE_KEY],
    ['jwt', `Authorization: Bearer ${JWT}`, JWT],
    ['generic-secret', `const password = "${GENERIC}";`, GENERIC],
    ['generic-secret', `db_token: '${GENERIC}'`, GENERIC],
    ['generic-secret', `"api_key": "${GENERIC}"`, GENERIC],
  ];

  it.each(cases)('%s: %s', (rule, line, value) => {
    const found = scanDiff(adding([line]));
    expect(found.map((f) => f.rule)).toEqual([rule]);
    expect(found[0]).toMatchObject({ file: 'src/config.ts', line: 10, preview: `${value.slice(0, 4)}***` });
  });

  it('reports the specific rule for a key a generic rule would also match', () => {
    expect(rulesIn(`const apiKey = "${ANTHROPIC}"`)).toEqual(['anthropic-key']);
  });

  it('does not take an Anthropic key for an OpenAI one', () => {
    expect(rulesIn(ANTHROPIC)).toEqual(['anthropic-key']);
  });
});

describe('the secret scanner leaves ordinary text alone', () => {
  const clean = [
    ['a UUID after a secret-looking name', 'const secret = "123e4567-e89b-12d3-a456-426614174000";'],
    ['a sha256 after a token-looking name', 'const token = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";'],
    ['a git sha', 'api_key_commit = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b"'],
    ['a plain placeholder', 'const password = "changeme-changeme-123456";'],
    ['a template for the user to fill in', 'api_key = "your-api-key-goes-here-1234"'],
    ['a test value', 'token: "test-token-value-0123456789"'],
    ['an environment lookup', 'const token = process.env.SERVICE_TOKEN_VALUE_X;'],
    ['an interpolation', 'password = "${DB_PASSWORD_FROM_ENV_01}"'],
    ['a short value', 'password = "hunter2"'],
    ['a word with dashes', 'const token = "authorization-bearer-header-name";'],
    ['a path', 'secret_file = "/etc/ssl/private/server-key-2024.pem"'],
    ['the AWS documentation key', 'AKIAIOSFODNN7EXAMPLE'],
    ['a repeated character', 'AKIA' + 'A'.repeat(16)],
    ['a prefix with nothing after it', 'the ghp_ prefix marks a GitHub token'],
    ['a CSS class', '<div class="sk-circle-fade-in-out-animation-wrapper-large">'],
    ['an empty private key header mention', 'see the BEGIN PRIVATE KEY section of the docs'],
  ];

  it.each(clean)('%s', (_name, line) => {
    expect(scanDiff(adding([line as string]))).toEqual([]);
  });
});

describe('the secret scanner reads a diff the way git writes it', () => {
  const diff = [
    'diff --git a/a.ts b/a.ts',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -1,3 +1,4 @@',
    ' const a = 1;',
    `-const old = "${AWS}";`,
    `+const next = 2;`,
    ' const b = 3;',
    `+const key = "${AWS}";`,
    'diff --git a/gone.ts b/gone.ts',
    'deleted file mode 100644',
    '--- a/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    `-const key = "${AWS}";`,
    'diff --git a/src/new file.ts b/src/new file.ts',
    '--- /dev/null',
    '+++ b/src/new file.ts',
    '@@ -0,0 +1,2 @@',
    '+first',
    `+${GHP}`,
    'diff --git a/logo.png b/logo.png',
    'Binary files a/logo.png and b/logo.png differ',
  ].join('\n');

  it('reports added lines only, with the file and the line each has after the change', () => {
    expect(scanDiff(diff).map((f) => [f.file, f.line, f.rule])).toEqual([
      ['a.ts', 4, 'aws-access-key'],
      ['src/new file.ts', 2, 'github-token'],
    ]);
  });

  it('does not take an added line that starts with ++ for a file header', () => {
    const lines = addedLines(adding(['++ not a header', 'plain']));
    expect(lines.map((l) => l.text)).toEqual(['++ not a header', 'plain']);
  });

  it('finds nothing in a diff that only removes a secret', () => {
    expect(scanDiff(['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,1 +0,0 @@', `-const key = "${AWS}";`].join('\n'))).toEqual([]);
  });
});

describe('a finding never carries the secret', () => {
  const every = [AWS, GHP, ANTHROPIC, OPENAI, SLACK, STRIPE, GOOGLE, JWT, GENERIC];

  it('holds a masked preview and a fingerprint, and nothing else of the value', () => {
    const found = scanDiff(adding(every.map((v) => `x = "${v}"`)));
    expect(found.length).toBeGreaterThanOrEqual(every.length - 1);
    const text = JSON.stringify(found);
    for (const v of every) expect(text, v.slice(0, 6)).not.toContain(v.slice(4));
    for (const f of found) expect(f.preview).toMatch(/^.{4}\*\*\*$/);
  });

  it('gives the same secret in the same file the same fingerprint wherever its line moves, and another file another one', () => {
    const [a] = scanDiff(adding([`k = "${AWS}"`]));
    const [moved] = scanDiff(adding(['', '', `k = "${AWS}"`]));
    const [elsewhere] = scanDiff(adding([`k = "${AWS}"`], 'other.ts'));
    expect(moved?.fingerprint).toBe(a?.fingerprint);
    expect(elsewhere?.fingerprint).not.toBe(a?.fingerprint);
    expect(a?.fingerprint).not.toContain(AWS.slice(4));
  });

  it('drops findings the user allowed, by fingerprint', () => {
    const found = scanDiff(adding([`a = "${AWS}"`, `b = "${GHP}"`]));
    expect(unallowed(found, [found[0]?.fingerprint ?? '']).map((f) => f.rule)).toEqual(['github-token']);
  });

  it('redacts values from text a harness keeps, and any literal it is told about', () => {
    const out = redactSecrets(`ran with ${GHP} and ${AWS}\nplain line\nmy-literal-secret-value`, ['my-literal-secret-value']);
    expect(out).toBe('ran with <redacted> and <redacted>\nplain line\n<redacted>');
  });
});

describe('gitleaks findings merge into the scanner\'s', () => {
  const report = JSON.stringify([
    { RuleID: 'aws-access-token', File: 'src/config.ts', StartLine: 10, Secret: 'REDACTED', Fingerprint: 'abc123:src/config.ts:aws-access-token:10' },
    { RuleID: 'generic-api-key', File: 'src/other.ts', StartLine: 3, Secret: 'REDACTED', Fingerprint: 'abc123:src/other.ts:generic-api-key:3' },
  ]);

  it('parses its report into masked findings with a hashed fingerprint', () => {
    const found = parseGitleaksReport(report);
    expect(found).toMatchObject([
      { file: 'src/config.ts', line: 10, rule: 'gitleaks:aws-access-token', preview: '***' },
      { file: 'src/other.ts', line: 3, rule: 'gitleaks:generic-api-key' },
    ]);
    expect(found[0]?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(parseGitleaksReport('not json')).toEqual([]);
  });

  it('keeps the scanner\'s own finding where both report the same file and line', () => {
    const ours = scanDiff(adding([`k = "${AWS}"`]));
    const merged = mergeFindings(ours, parseGitleaksReport(report));
    expect(merged.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual(['src/config.ts:10 aws-access-key', 'src/other.ts:3 gitleaks:generic-api-key']);
  });
});

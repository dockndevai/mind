import { homedir } from 'node:os';
import { basename } from 'node:path';

/** One word of a command after quoting is removed. `dynamic` means part of it is only known when the shell runs. */
export interface Word {
  text: string;
  dynamic: boolean;
  /** An unquoted `*`, `?` or `[` that the shell expands to file names. */
  glob: boolean;
}

export interface Redirect {
  /** `>` truncates, `>>` appends. Input redirects are not recorded: reading is level 0. */
  op: '>' | '>>';
  target: Word;
}

/** One program with its arguments. Nothing in it is run by the parser. */
export interface SimpleCommand {
  program: Word;
  args: Word[];
  /** Names assigned in front of the program, as in `FOO=1 make`. */
  env: string[];
  redirects: Redirect[];
}

export type Parsed = { ok: true; commands: SimpleCommand[] } | { ok: false; reason: string };

export interface ParseOptions {
  /** Where `~` leads. Defaults to the current user's home. */
  home?: string;
}

const MAX_DEPTH = 6;
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', 'select', '{', '}', '!', '[[', 'coproc']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

class Unparseable extends Error {}
const fail = (reason: string): never => {
  throw new Unparseable(reason);
};

type Item = { kind: 'word'; word: Word } | { kind: 'op'; op: string };

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r';

/** Index of the `)` that closes the `(` at `open`, skipping quotes and nested groups. */
function closeParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i] as string;
    if (c === '\\') i++;
    else if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) break;
      i = j;
    } else if (c === '"') {
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') i++;
        else if (src[i] === '$' && src[i + 1] === '(') i = closeParen(src, i + 1);
        i++;
      }
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return fail('unbalanced parenthesis in a command substitution');
}

/** Index of the closing backtick after `open`, or a failure. */
function closeBacktick(src: string, open: number): number {
  for (let i = open + 1; i < src.length; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === '`') return i;
  }
  return fail('unterminated backtick substitution');
}

interface Expansion {
  /** Source text of the expansion, as the user typed it. */
  raw: string;
  /** Index after it. */
  end: number;
  /** Body of a command substitution, which is a command of its own. */
  sub?: string;
}

/** A `$...` or backtick expansion at `i`, or undefined when the character is a plain `$`. */
function expansionAt(src: string, i: number): Expansion | undefined {
  const c = src[i];
  if (c === '`') {
    const end = closeBacktick(src, i);
    return { raw: src.slice(i, end + 1), end: end + 1, sub: src.slice(i + 1, end).replace(/\\([`\\$])/g, '$1') };
  }
  if (c !== '$') return undefined;
  const n = src[i + 1];
  if (n === '(') {
    const close = closeParen(src, i + 1);
    const raw = src.slice(i, close + 1);
    if (src[i + 2] === '(' && src[close - 1] === ')') {
      if (/\$\(|`/.test(raw)) fail('arithmetic that runs a command is not supported');
      return { raw, end: close + 1 };
    }
    return { raw, end: close + 1, sub: src.slice(i + 2, close) };
  }
  if (n === '{') {
    let depth = 0;
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}' && --depth === 0) {
        const raw = src.slice(i, j + 1);
        if (/\$\(|`/.test(raw)) fail('a parameter expansion that runs a command is not supported');
        return { raw, end: j + 1 };
      }
    }
    return fail('unterminated ${...}');
  }
  if (n !== undefined && /[A-Za-z0-9_]/.test(n)) {
    let j = i + 1;
    while (j < src.length && /[A-Za-z0-9_]/.test(src[j] as string)) j++;
    return { raw: src.slice(i, j), end: j };
  }
  if (n !== undefined && '@*#?!$-'.includes(n)) return { raw: src.slice(i, i + 2), end: i + 2 };
  return undefined;
}

interface Scan {
  items: Item[];
  /** Bodies of command substitutions, each a command line of its own. */
  subs: string[];
}

function scan(src: string, home: string): Scan {
  const items: Item[] = [];
  const subs: string[] = [];
  let text = '';
  let started = false;
  let dynamic = false;
  let glob = false;
  let fd = '';

  const flush = (): void => {
    if (started) items.push({ kind: 'word', word: { text, dynamic, glob } });
    text = '';
    started = false;
    dynamic = false;
    glob = false;
  };
  const op = (o: string): void => {
    items.push({ kind: 'op', op: fd === '' ? o : `${fd}${o}` });
    fd = '';
  };
  const takeExpansion = (e: Expansion): void => {
    text += e.raw;
    dynamic = true;
    started = true;
    if (e.sub !== undefined) subs.push(e.sub);
  };

  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (isSpace(c)) {
      flush();
      i++;
    } else if (c === '\n') {
      flush();
      op(';');
      i++;
    } else if (c === '#' && !started) {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '\\') {
      const n = src[i + 1];
      if (n === undefined) fail('a backslash at the end of the line');
      if (n !== '\n') {
        text += n;
        started = true;
      }
      i += 2;
    } else if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) fail('an unterminated single quote');
      text += src.slice(i + 1, j);
      started = true;
      i = j + 1;
    } else if (c === '"') {
      started = true;
      i++;
      for (;;) {
        const d = src[i];
        if (d === undefined) fail('an unterminated double quote');
        if (d === '"') {
          i++;
          break;
        }
        if (d === '\\') {
          const n = src[i + 1];
          if (n === undefined) fail('an unterminated double quote');
          if (n === '\n') {
            i += 2;
          } else {
            text += '"\\$`'.includes(n as string) ? n : `\\${n}`;
            i += 2;
          }
          continue;
        }
        const e = expansionAt(src, i);
        if (e === undefined) {
          text += d;
          i++;
        } else {
          takeExpansion(e);
          i = e.end;
        }
      }
    } else if (c === '$' && src[i + 1] === "'") {
      let j = i + 2;
      while (j < src.length && src[j] !== "'") j += src[j] === '\\' ? 2 : 1;
      if (j >= src.length) fail('an unterminated $\'...\' string');
      text += src.slice(i, j + 1);
      dynamic = true;
      started = true;
      i = j + 1;
    } else if (c === '$' && src[i + 1] === '"') {
      i++;
    } else if (c === '$' || c === '`') {
      const e = expansionAt(src, i);
      if (e === undefined) {
        text += c;
        started = true;
        i++;
      } else {
        takeExpansion(e);
        i = e.end;
      }
    } else if (c === '~' && !started) {
      const n = src[i + 1];
      if (n === undefined || n === '/' || isSpace(n) || n === '\n' || ';&|<>'.includes(n)) {
        text = home;
        started = true;
        i++;
      } else {
        let j = i + 1;
        while (j < src.length && !isSpace(src[j] as string) && !'/;&|<>\n'.includes(src[j] as string)) j++;
        text = src.slice(i, j);
        dynamic = true;
        started = true;
        i = j;
      }
    } else if (c === '*' || c === '?' || c === '[') {
      glob = true;
      text += c;
      started = true;
      i++;
    } else if (c === '{') {
      // Brace expansion can produce words the text does not show, as in `rm -rf {a,/etc}`.
      let j = i;
      while (j < src.length && !isSpace(src[j] as string) && !'&|;<>()\n'.includes(src[j] as string)) j++;
      if (/\{[^{}]*(,|\.\.)[^{}]*\}/.test(src.slice(i, j))) dynamic = true;
      text += c;
      started = true;
      i++;
    } else if ('&|;<>()'.includes(c)) {
      const two = src.slice(i, i + 2);
      const three = src.slice(i, i + 3);
      if (c === '<' || c === '>') {
        if (started && /^\d+$/.test(text) && !dynamic) {
          fd = text;
          text = '';
          started = false;
        } else flush();
      } else flush();
      if (c === '(' || c === ')') fail('subshells and command groups are not supported');
      if (three === '<<<') {
        op('<<<');
        i += 3;
      } else if (two === '<<') fail('here-documents are not supported');
      else if (two === '<(' || two === '>(') fail('process substitution is not supported');
      else if (c === '<' && src[i + 1] === '&') {
        op('<&');
        i += 2;
      } else if (c === '<') {
        op('<');
        i++;
      } else if (three === '&>>') {
        op('&>>');
        i += 3;
      } else if (two === '&>') {
        op('&>');
        i += 2;
      } else if (two === '&&') {
        op('&&');
        i += 2;
      } else if (c === '&') {
        op('&');
        i++;
      } else if (two === '||') {
        op('||');
        i += 2;
      } else if (two === '|&') {
        op('|&');
        i += 2;
      } else if (c === '|') {
        op('|');
        i++;
      } else if (two === ';;') fail('case statements are not supported');
      else if (c === ';') {
        op(';');
        i++;
      } else if (two === '>>') {
        op('>>');
        i += 2;
      } else if (two === '>|') {
        op('>');
        i += 2;
      } else if (two === '>&') {
        op('>&');
        i += 2;
      } else {
        op('>');
        i++;
      }
    } else {
      text += c;
      started = true;
      i++;
    }
  }
  flush();
  return { items, subs };
}

const SEPARATORS = new Set(['&&', '||', ';', '|', '|&', '&']);
/** A separator that needs a command on both sides. */
const NEEDS_NEXT = new Set(['&&', '||', '|', '|&']);

function toCommands(items: readonly Item[]): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  let words: Word[] = [];
  let redirects: Redirect[] = [];
  let pendingNeed = false;

  const finish = (sep: string | undefined): void => {
    const empty = words.length === 0 && redirects.length === 0;
    if (empty) {
      if (pendingNeed) fail('an operator with no command after it');
      if (sep !== undefined && NEEDS_NEXT.has(sep)) fail(`"${sep}" with no command before it`);
    } else {
      let k = 0;
      const env: string[] = [];
      while (k < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test((words[k] as Word).text)) {
        env.push((words[k] as Word).text.slice(0, (words[k] as Word).text.indexOf('=')));
        k++;
      }
      if (k < words.length) {
        const program = words[k] as Word;
        if (RESERVED.has(program.text) && !program.dynamic) fail(`shell syntax "${program.text}" is not supported`);
        out.push({ program, args: words.slice(k + 1), env, redirects });
      }
    }
    pendingNeed = sep !== undefined && NEEDS_NEXT.has(sep);
    words = [];
    redirects = [];
  };

  for (let k = 0; k < items.length; k++) {
    const it = items[k] as Item;
    if (it.kind === 'word') {
      words.push(it.word);
      continue;
    }
    if (SEPARATORS.has(it.op)) {
      finish(it.op);
      continue;
    }
    // A redirection: `>`, `>>`, `&>`, `&>>`, `2>`, `>&`, `<`, `<&`, `<<<`, each with its target word.
    const next = items[k + 1];
    if (next === undefined || next.kind !== 'word') return fail(`"${it.op}" with no target`);
    k++;
    const bare = it.op.replace(/^\d+/, '');
    if (bare === '<' || bare === '<&' || bare === '<<<') continue;
    if (bare === '>&' && /^(\d+|-)$/.test(next.word.text) && !next.word.dynamic) continue;
    redirects.push({ op: bare === '>>' || bare === '&>>' ? '>>' : '>', target: next.word });
  }
  finish(undefined);
  return out;
}

const DURATION = /^\d+(\.\d+)?[smhd]?$/;

/** Removes a wrapper such as `timeout 5` or `bash -c`, so the command it runs is decided on its own. */
function unwrap(cmd: SimpleCommand, home: string, depth: number): SimpleCommand[] {
  const name = basename(cmd.program.text);
  const rest = cmd.args;
  const inner = (words: Word[], extraEnv: string[] = []): SimpleCommand[] => {
    if (words.length === 0) return [];
    return unwrap({ program: words[0] as Word, args: words.slice(1), env: [...cmd.env, ...extraEnv], redirects: cmd.redirects }, home, depth);
  };
  const isFlag = (w: Word | undefined): boolean => w !== undefined && !w.dynamic && w.text.startsWith('-');
  switch (name) {
    case 'time':
    case 'nohup':
    case 'builtin':
      return inner(rest.slice(isFlag(rest[0]) && rest[0]?.text === '-p' ? 1 : 0));
    case 'command': {
      if (isFlag(rest[0])) return [cmd];
      return inner(rest);
    }
    case 'nice': {
      if (rest[0]?.text === '-n' && rest[1] !== undefined) return inner(rest.slice(2));
      if (isFlag(rest[0]) && /^-\d+$/.test(rest[0]?.text ?? '')) return inner(rest.slice(1));
      if (isFlag(rest[0])) return fail('nice with options other than -n');
      return inner(rest);
    }
    case 'timeout': {
      let k = 0;
      while (isFlag(rest[k])) {
        const flag = (rest[k] as Word).text;
        if (flag === '-k' || flag === '-s') k += 2;
        else if (flag === '--preserve-status' || flag === '--foreground' || flag === '-v') k++;
        else return fail(`timeout option ${flag} is not supported`);
      }
      const dur = rest[k];
      if (dur === undefined || dur.dynamic || !DURATION.test(dur.text)) return fail('timeout without a plain duration');
      return inner(rest.slice(k + 1));
    }
    case 'env': {
      let k = 0;
      const assigned: string[] = [];
      while (rest[k] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test((rest[k] as Word).text)) {
        assigned.push((rest[k] as Word).text.slice(0, (rest[k] as Word).text.indexOf('=')));
        k++;
      }
      if (isFlag(rest[k])) return fail('env with options is not supported');
      return inner(rest.slice(k), assigned);
    }
    case 'xargs': {
      if (isFlag(rest[0])) return fail('xargs with options is not supported');
      const words = inner(rest);
      // Its arguments come from standard input, so none of them is known.
      return words.map((c) => ({ ...c, args: [...c.args, { text: '<stdin>', dynamic: true, glob: false }] }));
    }
    case 'eval':
      return fail('eval runs text that is built when it runs');
    default:
      if (SHELLS.has(name)) {
        const k = rest.findIndex((w) => !w.dynamic && /^-[A-Za-z]*c[A-Za-z]*$/.test(w.text));
        if (k >= 0) {
          const script = rest[k + 1];
          if (script === undefined || script.dynamic) return fail(`${name} -c with a script that is not known until it runs`);
          return parseLine(script.text, home, depth + 1);
        }
      }
      return [cmd];
  }
}

function parseLine(src: string, home: string, depth: number): SimpleCommand[] {
  if (depth > MAX_DEPTH) fail('commands nested too deeply');
  const { items, subs } = scan(src, home);
  const outer = toCommands(items).flatMap((c) => unwrap(c, home, depth));
  const inner = subs.flatMap((s) => parseLine(s, home, depth + 1));
  return [...outer, ...inner];
}

/**
 * Splits a command line into the commands it would run, without running anything. `&&`, `||`, `;`, `|`, `&`
 * and newlines separate commands, a command substitution or a `sh -c` script contributes its own commands,
 * and `timeout`, `env`, `nice` and the like are removed so the command they start is what gets decided.
 * Anything it cannot read with certainty fails with a reason.
 */
export function parseCommand(cmdline: string, opts: ParseOptions = {}): Parsed {
  try {
    const commands = parseLine(cmdline, opts.home ?? homedir(), 0);
    if (commands.length === 0) return { ok: false, reason: 'there is no command in it' };
    return { ok: true, commands };
  } catch (e) {
    if (e instanceof Unparseable) return { ok: false, reason: e.message };
    throw e;
  }
}

/** A command as one line, for the audit trail. */
export const renderCommand = (c: SimpleCommand): string => [c.program, ...c.args].map((w) => (/[\s'"&|;<>()$`\\*?]/.test(w.text) && !w.dynamic ? JSON.stringify(w.text) : w.text)).join(' ');

/** The program's name: a path to a program is reduced to its last segment, a relative path is kept whole. */
export const programName = (text: string): string => (text.startsWith('/') ? basename(text) : text);

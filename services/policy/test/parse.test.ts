import { describe, expect, it } from 'vitest';
import { parseCommand, renderCommand } from '../src/index.js';

const lines = (cmdline: string): string[] => {
  const r = parseCommand(cmdline, { home: '/home/user' });
  if (!r.ok) throw new Error(r.reason);
  return r.commands.map(renderCommand);
};
const reason = (cmdline: string): string => {
  const r = parseCommand(cmdline, { home: '/home/user' });
  if (r.ok) throw new Error(`parsed: ${JSON.stringify(r.commands)}`);
  return r.reason;
};

describe('parseCommand', () => {
  it('splits on every separator', () => {
    expect(lines('a && b || c; d | e |& f & g\nh')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('keeps quoted separators inside the word', () => {
    expect(lines('echo "a && b" \'c; d\' e\\;f')).toEqual(['echo "a && b" "c; d" "e;f"']);
  });

  it('joins adjacent quotes into one word', () => {
    expect(lines('g"i"\'t\' status')).toEqual(['git status']);
  });

  it('reads the commands inside command substitutions and backticks', () => {
    expect(lines('echo $(git status) `ls`')).toEqual(['echo $(git status) `ls`', 'git status', 'ls']);
    expect(lines('echo "$(a && b)"')).toEqual(['echo $(a && b)', 'a', 'b']);
    expect(lines('echo $(echo $(ls))')).toEqual(['echo $(echo $(ls))', 'echo $(ls)', 'ls']);
  });

  it('marks an expansion as unknown and a plain word as known', () => {
    const r = parseCommand('rm $X "$(pwd)" ~/a \'$Y\' ${Z:-d} {a,b} plain');
    if (!r.ok) throw new Error(r.reason);
    const args = (r.commands[0] as { args: { text: string; dynamic: boolean }[] }).args;
    expect(args.map((a) => a.dynamic)).toEqual([true, true, false, false, true, true, false]);
  });

  it('expands ~ to the given home', () => {
    const r = parseCommand('ls ~ ~/x', { home: '/home/user' });
    if (!r.ok) throw new Error(r.reason);
    expect((r.commands[0] as { args: { text: string }[] }).args.map((a) => a.text)).toEqual(['/home/user', '/home/user/x']);
  });

  it('strips leading assignments and wrappers', () => {
    expect(lines('A=1 B=2 make test')).toEqual(['make test']);
    expect(lines('timeout -k 5 30 pnpm test')).toEqual(['pnpm test']);
    expect(lines('nice -n 5 time nohup ls')).toEqual(['ls']);
    expect(lines('env A=1 command git status')).toEqual(['git status']);
    expect(lines('sh -c "ls && git status"')).toEqual(['ls', 'git status']);
  });

  it('records output redirects and ignores descriptor copies and input', () => {
    const r = parseCommand('make > out.log 2>&1 < in.txt 2>> err.log');
    if (!r.ok) throw new Error(r.reason);
    expect((r.commands[0] as { redirects: { op: string; target: { text: string } }[] }).redirects.map((x) => [x.op, x.target.text])).toEqual([['>', 'out.log'], ['>>', 'err.log']]);
  });

  it('does not take a comment for a command', () => {
    expect(lines('ls # && rm -rf /')).toEqual(['ls']);
    expect(lines('echo a#b')).toEqual(['echo a#b']);
  });

  it.each([
    ['echo "a', /unterminated double quote/],
    ["echo 'a", /unterminated single quote/],
    ['echo $(ls', /unbalanced/],
    ['echo `ls', /unterminated backtick/],
    ['a &&', /no command after/],
    ['&& a', /no command before/],
    ['a | | b', /no command/],
    ['(a)', /subshells/],
    ['cat <<EOF', /here-documents/],
    ['cat <(a)', /process substitution/],
    ['ls >', /no target/],
    ['case x in y) a;; esac', /not supported/],
    ['if a; then b; fi', /shell syntax "if"/],
    ['eval ls', /eval/],
    ['timeout abc ls', /plain duration/],
    ['xargs -n1 rm', /xargs with options/],
    ['sh -c "$X"', /not known/],
    ['echo $((1+$(ls)))', /arithmetic/],
    ['echo \\', /backslash/],
    ['', /no command/],
  ])('refuses %j', (cmdline, why) => {
    expect(reason(cmdline)).toMatch(why);
  });

  it('refuses nesting without end', () => {
    expect(reason(`echo ${'$('.repeat(10)}ls${')'.repeat(10)}`)).toMatch(/nested too deeply/);
  });
});

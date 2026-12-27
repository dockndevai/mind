import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cliSkillDirectory } from '../src/tools.js';

/** A stand-in for the installed `mind` CLI. */
async function cli(source: string): Promise<string> {
  const file = join(await mkdtemp(join(tmpdir(), 'mind-cli-dir-')), 'main.mjs');
  await writeFile(file, source);
  return file;
}

describe('the public directory through the mind CLI', () => {
  it('passes the words after --, so they are never read as options', async () => {
    const d = cliSkillDirectory('/home/m', await cli("console.log(JSON.stringify([{ source: 'a/b', skill: process.argv.slice(2).join('|'), installs: 1 }]));"));
    expect((await d.search('--home /tmp'))[0]?.skill).toBe('skill|find|--json|--home|/home/m|--|--home /tmp');
  });

  it('says what the CLI said when it fails', async () => {
    const d = cliSkillDirectory('/home/m', await cli("console.error('a/b has no skill named x'); process.exit(1);"));
    await expect(d.fetch({ source: 'a/b', skill: 'x' })).rejects.toThrow('a/b has no skill named x');
  });

  it('keeps the skills package out of everything an extension bundles, because OpenClaw will not pack it', async () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    for (const group of ['extensions', 'services', 'packages']) {
      for (const name of await readdir(join(root, group))) {
        const pkg = await readFile(join(root, group, name, 'package.json'), 'utf8').catch(() => '{}');
        const { dependencies = {}, devDependencies = {} } = JSON.parse(pkg) as Record<string, Record<string, string> | undefined>;
        expect(Object.keys({ ...dependencies, ...devDependencies }), `${group}/${name}`).not.toContain('skills');
      }
    }
  });
});

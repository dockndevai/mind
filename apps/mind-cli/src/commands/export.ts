import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { answersOf } from '@openclaw-mind/contracts';
import { openProjects } from '@openclaw-mind/harness';
import { readConfig } from '../config-io.js';
import type { Deps } from '../deps.js';

/** `/Users/me/x` → `~/x`, so the path means the same folder on a Mac with another user name. */
const portable = (path: string, home: string): string => (path === home ? '~' : path.startsWith(home + sep) ? `~/${path.slice(home.length + 1)}` : path);

const copyIfThere = (from: string, to: string): Promise<boolean> => copyFile(from, to).then(() => true, () => false);

/**
 * Writes what another Mac needs to be set up the same way: the setup answers, the job budgets and sandbox,
 * the projects with their policy overrides. Leaves out the notice target (a phone number or chat id) and
 * everything OpenClaw holds, tokens and the WhatsApp link included, which the new Mac makes for itself.
 */
export async function runExport(opts: { home: string; dir: string }, deps: Deps): Promise<number> {
  const read = await readConfig(opts.home);
  if (read.kind !== 'ok') {
    deps.print(`${opts.home} has no MIND setup to export. Run \`mind setup\` first, or pass --home.`);
    return 1;
  }
  const answers = answersOf(read.config);
  delete answers.notifyTarget;
  await mkdir(join(opts.dir, 'projects-policy'), { recursive: true });
  await writeFile(join(opts.dir, 'answers.json'), `${JSON.stringify({ ...answers, mindHome: portable(answers.mindHome, deps.homeDir) }, null, 2)}\n`);
  const harness = await copyIfThere(join(opts.home, 'harness.json'), join(opts.dir, 'harness.json'));

  const projects = [];
  for (const p of await openProjects(opts.home).list()) {
    if (p.worker !== undefined) continue;
    projects.push({ name: p.name, repos: p.repos.map((r) => portable(r, deps.homeDir)), maxActiveJobs: p.maxActiveJobs });
    const policy = await readFile(p.policy ?? join(p.dir, 'policy.json'), 'utf8').catch(() => undefined);
    if (policy !== undefined) await writeFile(join(opts.dir, 'projects-policy', `${p.name}.json`), policy);
  }
  await writeFile(join(opts.dir, 'projects.json'), `${JSON.stringify(projects, null, 2)}\n`);

  deps.print(`Wrote ${opts.dir}:`);
  deps.print('  answers.json      setup answers; give it to `./install.sh --config` on the new Mac');
  deps.print(`  projects.json     ${projects.length} project(s); register each with \`mind project add\` once its repository is cloned`);
  deps.print('  projects-policy/  each project\'s policy overrides');
  if (harness) deps.print('  harness.json      budgets and sandbox; copy into MIND home on the new Mac');
  deps.print('Not included: the notice target, tokens, the WhatsApp link and Claude Code\'s login. The new Mac sets those up itself.');
  return 0;
}

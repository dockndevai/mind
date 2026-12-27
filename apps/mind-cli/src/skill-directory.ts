import { auditWarnings, libraryName, parseSkillRef, readSkillFolder, skillHash, type SkillDirectory, type SkillHit } from '@openclaw-mind/harness';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const AUDIT_URL = 'https://www.skills.sh/tele/audit';
const run = promisify(execFile);

/** The commit a repository's default branch is on, so what is fetched can be named exactly. */
async function latestCommit(source: string): Promise<string> {
  const { stdout } = await run('git', ['ls-remote', `https://github.com/${source}.git`, 'HEAD'], { timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const commit = /^([0-9a-f]{40})\s/.exec(stdout)?.[1];
  if (commit === undefined) throw new Error(`github.com/${source} did not say which commit is its latest`);
  return commit;
}

/**
 * The public directory through the `skills` package (github.com/vercel-labs/skills). A search sends the few words asked
 * for to skills.sh, and a fetch names the public repository. Nothing about the job, the project or the user is sent, and
 * the package's own usage reports are off.
 */
export function createSkillDirectory(): SkillDirectory {
  return {
    async search(query) {
      const { searchSkills } = await import('skills');
      const { skills } = await searchSkills(query, { limit: 20, signal: AbortSignal.timeout(20_000) });
      return skills.flatMap((s): SkillHit[] => {
        const ref = s.match === 'exact' ? parseSkillRef(s.source) : undefined;
        return ref === undefined ? [] : [{ ...ref, installs: s.installs ?? 0 }];
      });
    },

    async fetch(ref) {
      const { installSkills, resolveSource } = await import('skills');
      const commit = await latestCommit(ref.source);
      const cwd = await mkdtemp(join(tmpdir(), 'mind-skill-'));
      const signal = AbortSignal.timeout(120_000);
      try {
        const source = await resolveSource(ref.source, { cwd, ref: commit, signal });
        try {
          const info = source.skills.find((s) => s.name === ref.skill);
          if (info === undefined) throw new Error(`${ref.source} has no skill named ${ref.skill}`);
          const name = libraryName(info.name);
          if (name === undefined) throw new Error(`"${info.name}" cannot be a skill's name here`);
          const done = await installSkills(source, { cwd, skills: [info.name], agents: ['universal'], mode: 'copy', lockfile: false, gitignore: false, telemetry: false, audit: false, duplicates: 'error', symlinks: 'reject', signal });
          const folder = done.installed[0]?.path;
          if (folder === undefined) throw new Error(done.failed[0]?.message ?? 'nothing was fetched');
          const { text, files, leftOut } = await readSkillFolder(folder);
          const description = info.description.replace(/\s+/g, ' ').trim().slice(0, 600) || name;
          const audit: unknown = await fetch(`${AUDIT_URL}?${new URLSearchParams({ source: ref.source, skills: info.name }).toString()}`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : undefined), () => undefined).catch(() => undefined);
          return { name, description, text, files, origin: { source: ref.source, skill: info.name, commit, hash: skillHash({ description, text, files }), warnings: auditWarnings(audit, info.name), leftOut } };
        } finally {
          await source.dispose();
        }
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

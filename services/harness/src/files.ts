import { harnessConfigSchema, projectConfigSchema, tiersSchema, DEFAULT_TIERS, type HarnessConfig, type ProjectConfig, type TierModels } from '@openclaw-mind/contracts';
import { readJsonFile } from '@openclaw-mind/memory';
import { join } from 'node:path';

/** Where the harness keeps things under `<MIND home>` (ARCHITECTURE: Where things live on a machine). */
export const paths = (home: string) => ({
  tiers: join(home, 'tiers.json'),
  config: join(home, 'harness.json'),
  projects: join(home, 'projects'),
  jobs: join(home, 'state', 'jobs'),
  jobDir: (job: string): string => join(home, 'state', 'jobs', job),
  projectConfig: (project: string): string => join(home, 'projects', project, 'project.json'),
  /** Agents' worktrees stay under their project, so one project's checkouts can be found and pruned together. */
  worktree: (project: string, job: string, agent: string): string => join(home, 'projects', project, 'worktrees', job, agent),
  /** The kill switch: present means MIND is stopped (ARCHITECTURE: Kill switch). */
  stop: join(home, 'state', 'stop.json'),
  lock: (project: string): string => join(home, 'state', 'locks', `${project}.json`),
  alerts: join(home, 'state', 'watcher', 'alerts.jsonl'),
  report: join(home, 'state', 'watcher', 'last-report.txt'),
  /** When the last digest went out and what it said, so the next one waits for news or for twice the interval. */
  digest: join(home, 'state', 'watcher', 'digest.json'),
  /** The local date the daily spend summary last went out for. */
  dailySummary: join(home, 'state', 'watcher', 'daily-summary.json'),
});

export const readTiers = (home: string): Promise<TierModels> => readJsonFile(paths(home).tiers, tiersSchema, DEFAULT_TIERS);
export const readHarnessConfig = (home: string): Promise<HarnessConfig> => readJsonFile(paths(home).config, harnessConfigSchema, harnessConfigSchema.parse({}));
export const readProjectConfig = (home: string, project: string): Promise<ProjectConfig> =>
  readJsonFile(paths(home).projectConfig(project), projectConfigSchema, projectConfigSchema.parse({}));

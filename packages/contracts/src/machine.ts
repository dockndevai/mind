import { z } from 'zod';

/**
 * ARCHITECTURE: Machine inventory. What `mind machine scan` writes about the user's checkouts to
 * `<MIND home>/state/machine/repos.json`. Holds no credentials: a remote URL is stored with its userinfo, query and fragment removed.
 */
export const REPO_KINDS = ['repo', 'worktree', 'submodule'] as const;
export type RepoKind = (typeof REPO_KINDS)[number];

export const repoRecordSchema = z.object({
  path: z.string(),
  name: z.string(),
  /** A `.git` directory is a repo. A `.git` file is a linked worktree or a submodule. */
  kind: z.enum(REPO_KINDS),
  /** The repo this one sits inside, when it is nested in another. */
  nestedIn: z.string().optional(),
  /** For a linked worktree: the main checkout it belongs to. */
  mainCheckout: z.string().optional(),
  /** The `origin` remote, or the first remote, without credentials. */
  remote: z.string().optional(),
  /** `owner/repo` taken from the remote. */
  remoteName: z.string().optional(),
  branch: z.string().optional(),
  detached: z.boolean().optional(),
  upstream: z.string().optional(),
  ahead: z.number().int().optional(),
  behind: z.number().int().optional(),
  /** Absent when git could not say. */
  dirty: z.boolean().optional(),
  /** Changed and untracked paths. */
  changedFiles: z.number().int().optional(),
  lastCommitAt: z.string().optional(),
  lastCommitSubject: z.string().optional(),
  /** The MIND project that registered this repository. */
  project: z.string().optional(),
});
export type RepoRecord = z.infer<typeof repoRecordSchema>;

export const reposFileSchema = z.object({
  version: z.literal(1),
  scannedAt: z.string(),
  roots: z.array(z.string()),
  maxDepth: z.number().int(),
  repos: z.array(repoRecordSchema),
  /** Directories the walk could not read, and whether the time budget cut it short. */
  unreadable: z.number().int().default(0),
  truncated: z.boolean().default(false),
});
export type ReposFile = z.infer<typeof reposFileSchema>;

/** `<MIND home>/machine.json`, optional: where to look for repositories. */
export const machineConfigSchema = z.object({
  roots: z.array(z.string().min(1)).min(1).optional(),
  maxDepth: z.number().int().min(1).max(8).optional(),
});
export type MachineConfig = z.infer<typeof machineConfigSchema>;

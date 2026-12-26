import { actionRuleSchema, commandRuleSchema, policySchema, type ActionRule, type CommandRule, type Level, type Policy, type RoleCeiling, type RuleCondition } from '@openclaw-mind/contracts';

/** Agents the harness starts for a job. They cannot ask the user, so anything that needs approval is denied. */
export const JOB_ROLES = ['planner', 'plan-reviewer', 'reviewer', 'builder', 'test-author', 'helper', 'executor', 'watcher'] as const;
const PERSONA = ['persona'];

/** Roles that never write the repository, whatever a project says. The value is the highest level they may reach. */
export const READ_ONLY_ROLES: Readonly<Record<string, Level>> = { planner: 0, 'plan-reviewer': 0, watcher: 0, reviewer: 1 };

const ROLE_CEILINGS: Record<string, RoleCeiling> = {
  persona: { maxLevel: 3, write: true, onAsk: 'ask' },
  planner: { maxLevel: 0, write: false, onAsk: 'deny' },
  'plan-reviewer': { maxLevel: 0, write: false, onAsk: 'deny' },
  watcher: { maxLevel: 0, write: false, onAsk: 'deny' },
  // A reviewer runs the project's tests but changes nothing.
  reviewer: { maxLevel: 1, write: false, onAsk: 'deny' },
  builder: { maxLevel: 1, write: true, onAsk: 'deny' },
  'test-author': { maxLevel: 1, write: true, onAsk: 'deny' },
  helper: { maxLevel: 1, write: true, onAsk: 'deny' },
  // As configured: a project raises this in its policy.json.
  executor: { maxLevel: 1, write: true, onAsk: 'deny' },
};

type RuleOptions = { when?: RuleCondition; writes?: boolean; locked?: boolean; roles?: readonly string[]; anyOf?: string[]; unknownMatches?: true };
type Draft = Omit<CommandRule, 'writes' | 'locked' | 'origin'> & Partial<Pick<CommandRule, 'writes' | 'locked'>>;

function rule(id: string, program: string, args: string[], level: Level, effect: CommandRule['effect'], reason: string, o: RuleOptions = {}): Draft {
  return {
    id,
    match: { program, ...(args.length > 0 ? { args } : {}), ...(o.anyOf === undefined ? {} : { anyOf: o.anyOf }), ...(o.unknownMatches === undefined ? {} : { unknownMatches: true as const }) },
    ...(o.when === undefined ? {} : { when: o.when }),
    level,
    effect,
    reason,
    ...(o.writes === undefined ? {} : { writes: o.writes }),
    ...(o.locked === undefined ? {} : { locked: o.locked }),
    ...(o.roles === undefined ? {} : { roles: [...o.roles] }),
  };
}

const IN_WORKTREE: RuleCondition = { worktree: true };
const SCRIPTS = ['test', 'build', 'lint', 'typecheck', 'check', 'format', 'compile'];
const FORCE_FLAGS = ['--force', '-f', '--force-with-lease', '--force-if-includes', '--mirror', '--delete', '-d', '--prune', '+*', ':*'];

function readRules(): Draft[] {
  const out: Draft[] = [];
  // What the harness lets every role run to look around, and what the persona's allowlist starts with.
  for (const p of ['ls', 'pwd', 'rg', 'grep', 'head', 'tail', 'wc', 'diff']) out.push(rule(`read-${p}`, p, [], 0, 'allow', 'Reads files and prints the result.'));
  out.push(rule('read-find', 'find', [], 0, 'allow', 'Lists files.'));
  out.push(rule('find-acts', 'find', [], 3, 'deny', 'find can delete files or run a program on each match.', { anyOf: ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprintf', '-fls'] }));
  out.push(rule('rg-pre', 'rg', [], 3, 'deny', 'rg --pre runs a program on every file.', { anyOf: ['--pre'] }));
  for (const p of ['cat', 'echo', 'date', 'which', 'stat', 'du', 'sort', 'uniq', 'cut', 'basename', 'dirname', 'realpath', 'file', 'tree', 'printf', 'true', 'false'])
    out.push(rule(`read-${p}`, p, [], 0, 'allow', 'Reads files or prints text.', { roles: PERSONA }));
  // For jobs only: the persona's shell has no sandbox, and its allowlist goes by program name.
  out.push(rule('read-javap', 'javap', [], 0, 'allow', 'Prints what a compiled Java class declares.', { roles: JOB_ROLES }));
  out.push(rule('javap-jvm-option', 'javap', [], 3, 'deny', 'javap -J passes options to the Java machine, which can load and run code.', { anyOf: ['-J*'], locked: true }));
  out.push(rule('read-strings', 'strings', [], 0, 'allow', 'Prints the text in a file.', { roles: JOB_ROLES }));
  // Only listing and printing: any other unzip writes files.
  out.push(rule('read-unzip-list', 'unzip', ['-l'], 0, 'allow', 'Lists what is in an archive.', { roles: JOB_ROLES }));
  out.push(rule('read-unzip-print', 'unzip', ['-p'], 0, 'allow', 'Prints a file from an archive without unpacking it.', { roles: JOB_ROLES }));
  // A role that changes code can already run `node` in the same sandbox, so `sed` adds nothing it could not do.
  out.push(rule('read-sed', 'sed', ['-n'], 0, 'allow', 'Prints lines of a file.', { roles: JOB_ROLES }));
  out.push(rule('edit-sed', 'sed', [], 1, 'allow', 'Prints or edits files in the worktree.', { when: IN_WORKTREE, writes: true, roles: JOB_ROLES }));
  out.push(rule('read-ffmpeg-version', 'ffmpeg', ['-version'], 0, 'allow', 'Prints the version.', { roles: JOB_ROLES }));
  out.push(rule('read-ffprobe', 'ffprobe', [], 0, 'allow', 'Prints what a media file holds.', { roles: JOB_ROLES }));
  // As with `sed`: the sandbox confines what it writes and what it reaches.
  out.push(rule('edit-ffmpeg', 'ffmpeg', [], 1, 'allow', 'Makes media files in the worktree.', { when: IN_WORKTREE, writes: true, roles: JOB_ROLES }));
  for (const p of ['echo', 'printf']) out.push(rule(`edit-${p}`, p, [], 1, 'allow', 'Prints text, or writes it to a file in the worktree.', { when: IN_WORKTREE, writes: true, roles: JOB_ROLES }));
  out.push(rule('edit-chmod-exec', 'chmod', ['+x'], 1, 'allow', 'Marks a file in the worktree as a program.', { when: IN_WORKTREE, writes: true, roles: JOB_ROLES }));
  // Checks a file or compares two values, and only sets an exit code. A command inside `$( )` is judged on its own.
  out.push(rule('read-test', 'test', [], 0, 'allow', 'Checks a file or a value.', { roles: JOB_ROLES }));
  out.push(rule('read-cd', 'cd', [], 0, 'allow', 'Changes the directory later commands in the line run in.'));
  out.push(rule('read-command-v', 'command', ['-v'], 0, 'allow', 'Looks up a program without running it.', { roles: PERSONA }));
  out.push(rule('git-output-file', 'git', [], 3, 'deny', 'git --output writes its result to a file, wherever that is.', { anyOf: ['--output'], writes: true, locked: true }));
  for (const s of ['status', 'diff', 'log', 'show', 'ls-files', 'rev-parse', 'blame', 'grep']) out.push(rule(`git-${s}`, 'git', [s], 0, 'allow', 'Reads the repository.'));
  out.push(rule('git-branch-show-current', 'git', ['branch', '--show-current'], 0, 'allow', 'Reads the repository.'));
  for (const s of ['ls-tree', 'cat-file', 'describe', 'shortlog', 'rev-list', 'merge-base', 'for-each-ref']) out.push(rule(`git-${s}`, 'git', [s], 0, 'allow', 'Reads the repository.', { roles: PERSONA }));
  for (const [id, args] of [['gh-pr-view', ['pr', 'view']], ['gh-pr-list', ['pr', 'list']], ['gh-pr-diff', ['pr', 'diff']], ['gh-pr-checks', ['pr', 'checks']], ['gh-issue-view', ['issue', 'view']], ['gh-issue-list', ['issue', 'list']], ['gh-repo-view', ['repo', 'view']]] as const)
    out.push(rule(id, 'gh', [...args], 0, 'allow', 'Reads from the forge.', { roles: PERSONA }));
  return out;
}

function gitRules(): Draft[] {
  const out: Draft[] = [];
  for (const s of ['add', 'commit', 'rm', 'mv', 'restore']) out.push(rule(`git-${s}`, 'git', [s], 1, 'allow', 'Changes the agent\'s own worktree.', { when: IN_WORKTREE, writes: true }));
  out.push(rule('git-check-ignore', 'git', ['check-ignore'], 0, 'allow', 'Reads the repository.', { roles: JOB_ROLES }));
  out.push(rule('git-update-index-exec', 'git', ['update-index', '--chmod=+x'], 1, 'allow', 'Marks a file in the worktree as a program.', { when: IN_WORKTREE, writes: true, roles: JOB_ROLES }));
  out.push(rule('git-branch-create', 'git', ['branch'], 1, 'allow', 'Creates or lists branches in the worktree.', { when: IN_WORKTREE, writes: true, roles: PERSONA }));
  out.push(rule('git-checkout-b', 'git', ['checkout', '-b'], 1, 'allow', 'Creates a branch in the worktree. Job agents get their branch from the harness.', { when: IN_WORKTREE, writes: true, roles: PERSONA }));
  out.push(rule('git-switch-c', 'git', ['switch', '-c'], 1, 'allow', 'Creates a branch in the worktree. Job agents get their branch from the harness.', { when: IN_WORKTREE, writes: true, roles: PERSONA }));
  out.push(rule('git-branch-delete', 'git', ['branch'], 3, 'deny', 'Deleting or renaming a branch loses work others may rely on.', { anyOf: ['-d', '-D', '--delete', '-m', '-M', '--move', '-f', '--force'], writes: true, locked: true }));
  out.push(rule('git-reset-hard-shared', 'git', ['reset', '--hard'], 3, 'deny', 'Rewrites history on a shared branch, or on a branch that is not known to be the agent\'s own.', { when: { branch: 'shared' }, writes: true, locked: true }));
  out.push(rule('git-reset-hard-own', 'git', ['reset', '--hard'], 1, 'allow', 'Discards changes on the agent\'s own branch.', { when: { worktree: true, branch: 'own' }, writes: true, roles: PERSONA }));
  out.push(rule('git-push', 'git', ['push'], 3, 'ask', 'Publishes commits to a remote. Job agents never push: the harness does.', { writes: true }));
  out.push(rule('git-push-force', 'git', ['push'], 3, 'deny', 'A forced push, a delete or a mirror rewrites a remote.', { anyOf: FORCE_FLAGS, writes: true, locked: true, unknownMatches: true }));
  for (const [s, why] of [
    ['merge', 'Merges branches.'],
    ['rebase', 'Rewrites history.'],
    ['reset', 'Moves the branch or discards changes.'],
    ['clean', 'Deletes untracked files.'],
    ['worktree', 'Manages worktrees the harness owns.'],
    ['remote', 'Changes where the repository pushes.'],
    ['config', 'Changes git settings.'],
    ['fetch', 'Talks to a remote.'],
    ['pull', 'Fetches and merges from a remote.'],
    ['clone', 'Downloads a repository.'],
    ['tag', 'Creates or deletes tags.'],
    ['update-ref', 'Moves refs directly.'],
    ['checkout', 'Switches branch or discards changes.'],
    ['switch', 'Switches branch.'],
    ['stash', 'Hides changes.'],
  ] as const)
    out.push(rule(`git-${s}-ask`, 'git', [s], 2, 'ask', why, { writes: true }));
  return out;
}

function packageRules(): Draft[] {
  const out: Draft[] = [];
  for (const pm of ['npm', 'pnpm', 'yarn']) {
    for (const s of SCRIPTS) {
      // `npm test` is the only script npm lets you run without `run`.
      if (pm !== 'npm' || s === 'test') out.push(rule(`${pm}-${s}`, pm, [s], 1, 'allow', 'Runs the project\'s own script.', { when: IN_WORKTREE }));
      out.push(rule(`${pm}-run-${s}`, pm, ['run', s], 1, 'allow', 'Runs the project\'s own script.', { when: IN_WORKTREE }));
    }
    // `npm ci` only exists for npm, and it installs exactly what the lockfile says.
    for (const s of ['install', 'i', ...(pm === 'npm' ? [] : ['ci']), 'add', 'update', 'up', 'upgrade', 'remove', 'rm', 'uninstall', 'link', 'unlink', 'dlx', 'create'])
      out.push(rule(`${pm}-${s}`, pm, [s], 2, 'ask', 'Changes installed packages, which run code from the network.', { writes: true }));
    out.push(rule(`${pm}-publish`, pm, ['publish'], 3, 'ask', 'Publishes a package.'));
    out.push(rule(`${pm}-run-deploy`, pm, ['run', 'deploy'], 3, 'ask', 'Looks like a deploy.'));
  }
  out.push(rule('pnpm-deploy', 'pnpm', ['deploy'], 3, 'ask', 'Looks like a deploy.'));
  // A fresh worktree has no node_modules, so a job could not run its tests. Installing what the lockfile pins adds
  // nothing new to the project, so these are level 1. Every other install stays level 2. `writes` is false because
  // only node_modules changes, and a reviewer has to run the builder's tests.
  const locked = 'Installs exactly the dependencies the lockfile pins into the worktree. It adds and upgrades nothing.';
  out.push(rule('npm-ci', 'npm', ['ci'], 1, 'allow', locked, { when: IN_WORKTREE }));
  out.push(rule('pnpm-install-frozen', 'pnpm', ['install', '--frozen-lockfile'], 1, 'allow', locked, { when: IN_WORKTREE }));
  out.push(rule('pnpm-i-frozen', 'pnpm', ['i', '--frozen-lockfile'], 1, 'allow', locked, { when: IN_WORKTREE }));
  out.push(rule('yarn-install-frozen', 'yarn', ['install', '--frozen-lockfile'], 1, 'allow', locked, { when: IN_WORKTREE }));
  out.push(rule('yarn-install-immutable', 'yarn', ['install', '--immutable'], 1, 'allow', locked, { when: IN_WORKTREE }));
  for (const s of SCRIPTS) out.push(rule(`pnpm-r-${s}`, 'pnpm', ['-r', s], 1, 'allow', 'Runs the workspace\'s own script.', { when: IN_WORKTREE }));
  for (const tool of ['vitest', 'tsc', 'jest', 'eslint', 'prettier']) {
    out.push(rule(`pnpm-exec-${tool}`, 'pnpm', ['exec', tool], 1, 'allow', 'Runs a local development tool.', { when: IN_WORKTREE }));
    out.push(rule(`npx-${tool}`, 'npx', [tool], 1, 'allow', 'Runs a local development tool.', { when: IN_WORKTREE }));
  }
  for (const tool of ['tsc', 'vitest', 'jest', 'pytest']) out.push(rule(`run-${tool}`, tool, [], 1, 'allow', 'Runs a development tool on the project.', { when: IN_WORKTREE }));
  for (const p of ['node', 'python', 'python3']) out.push(rule(`run-${p}`, p, [], 1, 'allow', 'Runs project code in the worktree. A program can reach beyond it: ADR-0006.', { when: IN_WORKTREE }));
  // Maven's goals and plugins are open-ended, as `node` is, and the sandbox confines both. The persona does not build, so
  // the rule names the roles that do: its allowlist goes by program name.
  out.push(rule('mvn', 'mvn', [], 1, 'allow', 'Builds and tests the project with Maven.', { when: IN_WORKTREE, roles: ['builder', 'test-author', 'helper', 'executor', 'reviewer'] }));
  for (const [id, args] of [['mvn-deploy', ['deploy']], ['mvn-clean-deploy', ['clean', 'deploy']], ['mvn-release-prepare', ['release:prepare']], ['mvn-release-perform', ['release:perform']]] as const)
    out.push(rule(id, 'mvn', [...args], 3, 'ask', 'Publishes a package.', { writes: true }));
  for (const [p, subs] of [['make', ['test', 'build', 'lint', 'check']], ['cargo', ['test', 'build', 'check', 'clippy']], ['go', ['test', 'build', 'vet']]] as const)
    for (const s of subs) out.push(rule(`${p}-${s}`, p, [s], 1, 'allow', 'Runs the project\'s own build or tests.', { when: IN_WORKTREE }));
  return out;
}

function systemRules(): Draft[] {
  const out: Draft[] = [];
  const inside = (id: string, p: string, reason: string): void => {
    out.push(rule(`${id}-inside`, p, [], 1, 'allow', reason, { when: { worktree: true, paths: 'inside' }, writes: true }));
    out.push(rule(`${id}-outside`, p, [], 3, 'deny', `${p} outside the agent's worktree is never allowed.`, { when: { paths: 'outside' }, writes: true, locked: true }));
  };
  inside('rm', 'rm', 'Deletes inside the worktree.');
  inside('rmdir', 'rmdir', 'Deletes inside the worktree.');
  inside('mv', 'mv', 'Moves files inside the worktree.');
  inside('cp', 'cp', 'Copies files inside the worktree.');
  inside('mkdir', 'mkdir', 'Creates directories inside the worktree.');
  inside('touch', 'touch', 'Creates files inside the worktree.');
  for (const [p, why] of [['sudo', 'Runs a command as another user.'], ['su', 'Becomes another user.'], ['doas', 'Runs a command as another user.'], ['dd', 'Writes raw bytes to disks and files.'], ['mkfs', 'Formats a disk.'], ['shutdown', 'Stops the machine.'], ['reboot', 'Restarts the machine.']] as const)
    out.push(rule(`never-${p}`, p, [], 3, 'deny', why, { locked: true }));
  for (const [p, level, why] of [
    ['curl', 2, 'Reaches the network.'],
    ['wget', 2, 'Reaches the network.'],
    ['kill', 2, 'Stops a process.'],
    ['pkill', 2, 'Stops processes by name.'],
    ['open', 2, 'Opens files and URLs in other applications.'],
    ['docker', 2, 'Manages containers and images.'],
    ['gh', 3, 'Acts on the forge.'],
    ['ssh', 3, 'Runs commands on another machine.'],
    ['scp', 3, 'Copies files to or from another machine.'],
    ['rsync', 3, 'Copies files to or from another machine.'],
  ] as const)
    out.push(rule(`system-${p}`, p, [], level, 'ask', why));
  return out;
}

function deployRules(): Draft[] {
  const out: Draft[] = [];
  const deploy = (id: string, p: string, args: string[], why = 'Changes live infrastructure.', anyOf?: string[]): void => {
    out.push(rule(id, p, args, 3, 'ask', why, anyOf === undefined ? {} : { anyOf }));
  };
  for (const s of ['apply', 'delete', 'create', 'patch', 'replace', 'scale', 'rollout', 'set', 'drain', 'cordon', 'taint', 'annotate', 'label', 'edit', 'exec', 'run']) deploy(`kubectl-${s}`, 'kubectl', [s]);
  for (const s of ['apply', 'destroy', 'import', 'taint', 'untaint']) deploy(`terraform-${s}`, 'terraform', [s]);
  for (const s of ['upgrade', 'install', 'uninstall', 'rollback']) deploy(`helm-${s}`, 'helm', [s]);
  deploy('az-change', 'az', [], 'Creates, changes or deletes cloud resources.', ['create', 'delete', 'update', 'deploy', 'set', 'add', 'remove', 'start', 'stop', 'restart', 'purge', 'assign']);
  deploy('aws-change', 'aws', [], 'Creates, changes or deletes cloud resources.', ['create-*', 'delete-*', 'put-*', 'update-*', 'terminate-*', 'run-instances', 'deploy', 'rm', 'cp', 'sync']);
  deploy('gcloud-change', 'gcloud', [], 'Creates, changes or deletes cloud resources.', ['create', 'delete', 'deploy', 'update']);
  deploy('docker-push', 'docker', ['push'], 'Publishes an image.');
  for (const p of ['vercel', 'flyctl', 'fly', 'railway', 'heroku', 'netlify', 'serverless', 'sls', 'ansible-playbook']) deploy(`deploy-${p}`, p, [], 'Looks like a deploy.');
  return out;
}

function defaultActions(): Omit<ActionRule, 'locked' | 'origin'>[] & Partial<Pick<ActionRule, 'locked'>>[] {
  const a = (id: string, action: string, level: Level, effect: ActionRule['effect'], reason: string, o: { locked?: boolean; roles?: readonly string[] } = {}) => ({
    id,
    action,
    level,
    effect,
    reason,
    ...(o.locked === undefined ? {} : { locked: o.locked }),
    ...(o.roles === undefined ? {} : { roles: [...o.roles] }),
  });
  return [
    a('action-comment', 'pr.comment', 1, 'allow', 'Commenting on a pull request or issue is reversible.'),
    a('action-issue-comment', 'issue.comment', 1, 'allow', 'Commenting on a pull request or issue is reversible.'),
    a('action-pr-open', 'pr.open', 1, 'allow', 'Opening a pull request is reversible.'),
    a('action-branch-push', 'branch.push', 1, 'allow', 'The harness pushes an agent\'s own branch; the agent\'s shell never does.'),
    a('action-message', 'message.teammate', 0, 'allow', 'Messaging a teammate on the bus is reversible.'),
    a('action-force-push', 'branch.force-push', 3, 'deny', 'A forced push rewrites a remote.', { locked: true }),
    a('action-merge-job', 'pr.merge', 3, 'deny', 'Job agents never merge.', { locked: true, roles: JOB_ROLES }),
    a('action-close-job', 'pr.close', 3, 'deny', 'Job agents never close pull requests.', { locked: true, roles: JOB_ROLES }),
    a('action-close-issue-job', 'issue.close', 3, 'deny', 'Job agents never close issues.', { locked: true, roles: JOB_ROLES }),
    a('action-merge', 'pr.merge', 3, 'ask', 'Merging cannot be undone cleanly.', { roles: PERSONA }),
    a('action-close', 'pr.close', 3, 'ask', 'Closing a pull request ends the discussion.', { roles: PERSONA }),
    a('action-close-issue', 'issue.close', 3, 'ask', 'Closing an issue is visible to others.', { roles: PERSONA }),
    a('action-deploy', 'deploy*', 3, 'ask', 'A deploy changes what users see.'),
    a('action-data-delete', 'data.delete*', 3, 'ask', 'Deleted data may not come back.'),
    a('action-publish', 'publish*', 3, 'ask', 'Publishing is visible outside.'),
    a('action-spend', 'spend*', 3, 'ask', 'Spending money cannot be undone.'),
    a('action-delete-outside', 'file.delete.outside-worktree', 3, 'deny', 'Agents delete only inside their worktree.', { locked: true }),
    a('action-grant', 'permission.grant', 3, 'deny', 'A worker cannot grant itself anything.', { locked: true, roles: JOB_ROLES }),
    a('action-widen', 'assignment.widen', 3, 'deny', 'A worker cannot widen its own assignment.', { locked: true, roles: JOB_ROLES }),
    a('action-delegate', 'permission.delegate', 1, 'allow', 'The persona assigns permissions the user already granted.', { roles: PERSONA }),
    a('action-policy-edit', 'policy.edit', 3, 'deny', 'Policy changes only when the user edits the files.', { locked: true }),
  ];
}

/** Package registries, so a builder can restore what the lockfile or the `pom.xml` pins. A project's `policy.json` adds more. */
export const DEFAULT_ALLOWED_DOMAINS = ['registry.npmjs.org', 'registry.yarnpkg.com', 'repo.maven.apache.org', 'repo1.maven.org'] as const;

/** The policy every project starts from. A fresh copy each call, validated, with defaults filled in. */
export function defaultPolicy(): Policy {
  return policySchema.parse({
    rules: [...readRules(), ...gitRules(), ...packageRules(), ...systemRules(), ...deployRules()].map((r) => commandRuleSchema.parse(r)),
    actions: defaultActions().map((a) => actionRuleSchema.parse(a)),
    roles: ROLE_CEILINGS,
    sharedBranches: ['main', 'master', 'develop', 'trunk', 'release/*', 'production', 'prod'],
    approvalTtlMs: 60 * 60 * 1000,
    network: { allowedDomains: [...DEFAULT_ALLOWED_DOMAINS] },
  });
}

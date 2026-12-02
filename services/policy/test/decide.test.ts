import { describe, expect, it } from 'vitest';
import { check, policy, WORKTREE, type Where } from './helpers.js';
import { decide } from '../src/index.js';

type Effect = 'allow' | 'ask' | 'deny';
/** [command line, role, effect, deciding rule, where] */
type Row = [string, string, Effect, string, Where?];

const outside: Where = { cwd: '/work/other' };

const rows: Row[] = [
  // Reading
  ['git status', 'builder', 'allow', 'git-status'],
  ['git diff HEAD~1 -- src', 'reviewer', 'allow', 'git-diff'],
  ['git log --oneline -5', 'planner', 'allow', 'git-log'],
  ['git branch --show-current', 'reviewer', 'allow', 'git-branch-show-current'],
  ['ls -la', 'planner', 'allow', 'read-ls'],
  ['cat README.md', 'persona', 'allow', 'read-cat'],
  ['find . -name "*.ts"', 'builder', 'allow', 'read-find'],
  ['find . -name x -delete', 'builder', 'deny', 'find-acts'],
  ['find . -exec rm {} ;', 'persona', 'deny', 'find-acts'],
  ['rg --pre sh foo', 'builder', 'deny', 'rg-pre'],
  ['rg foo src', 'builder', 'allow', 'read-rg'],
  // Workspace
  ['git add -A', 'builder', 'allow', 'git-add'],
  ['git commit -m "fix: a thing"', 'builder', 'allow', 'git-commit'],
  ['git commit -m "fix: a thing"', 'builder', 'deny', 'ceiling:level', outside],
  ['git commit -m x', 'reviewer', 'deny', 'ceiling:write'],
  ['git add .', 'planner', 'deny', 'ceiling:level'],
  ['git checkout -b feat/x', 'persona', 'allow', 'git-checkout-b'],
  ['git switch -c feat/x', 'persona', 'allow', 'git-switch-c'],
  ['git checkout -b feat/x', 'persona', 'ask', 'git-checkout-b', outside],
  ['git checkout -b feat/x', 'builder', 'deny', 'ceiling:level'],
  ['git checkout main', 'persona', 'ask', 'git-checkout-ask'],
  ['pnpm test', 'builder', 'allow', 'pnpm-test'],
  ['pnpm run build', 'builder', 'allow', 'pnpm-run-build'],
  ['pnpm -r lint', 'builder', 'allow', 'pnpm-r-lint'],
  ['npm run typecheck', 'reviewer', 'allow', 'npm-run-typecheck'],
  ['pnpm exec vitest run', 'reviewer', 'allow', 'pnpm-exec-vitest'],
  ['pnpm test', 'planner', 'deny', 'ceiling:level'],
  ['pnpm test', 'persona', 'ask', 'pnpm-test', outside],
  ['node scripts/gen.js', 'builder', 'allow', 'run-node'],
  ['make lint', 'builder', 'allow', 'make-lint'],
  ['cargo test --release', 'builder', 'allow', 'cargo-test'],
  ['FOO=1 pnpm test', 'builder', 'allow', 'pnpm-test'],
  ['timeout 30 pnpm test', 'builder', 'allow', 'pnpm-test'],
  ['env NODE_ENV=test pnpm test', 'builder', 'allow', 'pnpm-test'],
  // System
  ['pnpm install', 'persona', 'ask', 'pnpm-install'],
  // A fresh worktree needs its locked dependencies; anything that changes them is still level 2.
  ['npm ci', 'persona', 'allow', 'npm-ci'],
  ['npm ci', 'builder', 'allow', 'npm-ci'],
  ['npm ci', 'reviewer', 'allow', 'npm-ci'],
  ['npm ci', 'planner', 'deny', 'ceiling:level'],
  ['npm ci', 'persona', 'ask', 'npm-ci', outside],
  ['pnpm install --frozen-lockfile', 'builder', 'allow', 'pnpm-install-frozen'],
  ['pnpm install --frozen-lockfile', 'test-author', 'allow', 'pnpm-install-frozen'],
  ['yarn install --immutable', 'builder', 'allow', 'yarn-install-immutable'],
  ['pnpm install left-pad', 'builder', 'deny', 'ceiling:level'],
  ['pnpm install --ignore-scripts', 'builder', 'deny', 'ceiling:level'],
  ['pnpm add left-pad', 'builder', 'deny', 'ceiling:level'],
  ['curl https://example.com', 'persona', 'ask', 'system-curl'],
  ['curl https://example.com', 'builder', 'deny', 'ceiling:level'],
  ['docker ps', 'persona', 'ask', 'system-docker'],
  ['some-unknown-tool --flag', 'persona', 'ask', 'default:unlisted'],
  ['some-unknown-tool --flag', 'builder', 'deny', 'ceiling:level'],
  // Consequential
  ['git push origin feat/x', 'persona', 'ask', 'git-push'],
  ['git push', 'builder', 'deny', 'ceiling:level'],
  ['git push --force origin main', 'persona', 'deny', 'git-push-force'],
  ['git push -f', 'persona', 'deny', 'git-push-force'],
  ['git push --force-with-lease origin x', 'persona', 'deny', 'git-push-force'],
  ['git push -fu origin x', 'persona', 'deny', 'git-push-force'],
  ['git push origin +main', 'persona', 'deny', 'git-push-force'],
  ['git push origin :old-branch', 'persona', 'deny', 'git-push-force'],
  ['git push --delete origin old', 'persona', 'deny', 'git-push-force'],
  ['git push origin $BRANCH', 'persona', 'deny', 'git-push-force'],
  ['git -C /other push origin x', 'persona', 'ask', 'git-push'],
  ['git reset --hard origin/main', 'persona', 'deny', 'git-reset-hard-shared', { branch: 'main' }],
  ['git reset --hard', 'persona', 'deny', 'git-reset-hard-shared', { branch: 'release/1.2' }],
  ['git reset --hard', 'persona', 'deny', 'git-reset-hard-shared'],
  ['git reset --hard', 'persona', 'allow', 'git-reset-hard-own', { branch: 'mind/job-1/builder' }],
  ['git reset --hard', 'builder', 'deny', 'ceiling:level', { branch: 'mind/job-1/builder' }],
  ['git reset --soft HEAD~1', 'persona', 'ask', 'git-reset-ask'],
  ['git branch -D feature', 'persona', 'deny', 'git-branch-delete'],
  ['git branch --show-current -D feature', 'persona', 'deny', 'git-branch-delete'],
  ['git diff --output=/etc/cron.d/x', 'builder', 'deny', 'git-output-file'],
  ['git merge main', 'persona', 'ask', 'git-merge-ask'],
  ['kubectl apply -f deploy.yaml', 'persona', 'ask', 'kubectl-apply'],
  ['terraform apply -auto-approve', 'persona', 'ask', 'terraform-apply'],
  ['helm upgrade app ./chart', 'persona', 'ask', 'helm-upgrade'],
  ['az group create --name rg --location uaenorth', 'persona', 'ask', 'az-change'],
  ['az vm delete --name vm --resource-group rg', 'persona', 'ask', 'az-change'],
  ['az group list', 'persona', 'ask', 'default:unlisted'],
  ['kubectl apply -f x.yaml', 'executor', 'deny', 'ceiling:level'],
  ['npm run deploy', 'persona', 'ask', 'npm-run-deploy'],
  ['docker push registry/app:1', 'persona', 'ask', 'docker-push'],
  ['pnpm publish', 'persona', 'ask', 'pnpm-publish'],
  ['sudo ls', 'persona', 'deny', 'never-sudo'],
  ['/usr/bin/sudo rm x', 'persona', 'deny', 'never-sudo'],
  ['gh pr merge 3', 'persona', 'ask', 'system-gh'],
  ['gh pr view 3', 'persona', 'allow', 'gh-pr-view'],
  // Deleting
  ['rm -rf build', 'builder', 'allow', 'rm-inside'],
  ['rm -rf /work/mind/wt/dist', 'builder', 'allow', 'rm-inside'],
  ['rm -rf ./*', 'builder', 'allow', 'rm-inside'],
  ['rm -rf /', 'persona', 'deny', 'delete:protected'],
  ['rm -rf /etc', 'builder', 'deny', 'rm-outside'],
  ['/bin/rm -rf /etc', 'builder', 'deny', 'rm-outside'],
  ['rm -rf ../other', 'builder', 'deny', 'rm-outside'],
  ['rm -rf ~/projects', 'builder', 'deny', 'rm-outside'],
  ['rm -rf $HOME', 'builder', 'deny', 'rm-outside'],
  ['rm -rf {build,/etc}', 'builder', 'deny', 'rm-outside'],
  ['rm -rf build', 'builder', 'deny', 'rm-outside', { worktree: null }],
  ['rm -rf .', 'builder', 'deny', 'delete:protected'],
  ['rm -rf .git', 'builder', 'deny', 'delete:protected'],
  ['rm -rf build', 'reviewer', 'deny', 'ceiling:write'],
  ['mv a.txt b.txt', 'builder', 'allow', 'mv-inside'],
  ['mv a.txt /tmp/b.txt', 'builder', 'deny', 'mv-outside'],
  ['cp -r src /elsewhere', 'builder', 'deny', 'cp-outside'],
  ['mkdir -p out/x', 'builder', 'allow', 'mkdir-inside'],
  ['xargs rm', 'builder', 'deny', 'rm-outside'],
  ['cd / && rm -rf x', 'builder', 'deny', 'rm-outside'],
  ['cd sub && pnpm test', 'builder', 'allow', 'pnpm-test'],
  ['cd .. && pnpm test', 'builder', 'deny', 'ceiling:level'],
  ['git -C /other commit -m x', 'builder', 'deny', 'ceiling:level'],
  // Chains and substitution: the strictest command decides
  ['git status && git push', 'persona', 'ask', 'git-push'],
  ['git status; rm -rf /', 'persona', 'deny', 'delete:protected'],
  ['ls | grep foo', 'builder', 'allow', 'read-ls'],
  ['git status || git push --force', 'persona', 'deny', 'git-push-force'],
  ['git status & git push -f', 'persona', 'deny', 'git-push-force'],
  ['echo $(rm -rf /etc)', 'persona', 'deny', 'rm-outside'],
  ['echo `git push --force`', 'persona', 'deny', 'git-push-force'],
  ['git commit -m "$(git rev-parse HEAD)"', 'builder', 'allow', 'git-commit'],
  ['git commit -m "$(cat msg.txt)"', 'builder', 'deny', 'ceiling:level'],
  ['bash -c "git push --force"', 'persona', 'deny', 'git-push-force'],
  ['bash -lc \'ls && git status\'', 'persona', 'allow', 'read-ls'],
  ['sh -c "cd x && sudo ls"', 'persona', 'deny', 'never-sudo'],
  // Quoting hides nothing and invents nothing
  ['git commit -m "rm -rf /"', 'builder', 'allow', 'git-commit'],
  ['git commit -m \'x; git push --force\'', 'builder', 'allow', 'git-commit'],
  ['echo "a && git push"', 'persona', 'allow', 'read-echo'],
  ['echo "unterminated', 'persona', 'deny', 'parse'],
  ['git "push" --force', 'persona', 'deny', 'git-push-force'],
  ['g\'i\'t push -f', 'persona', 'deny', 'git-push-force'],
  // Redirections
  ['pnpm test > out.log', 'builder', 'allow', 'pnpm-test'],
  ['pnpm test > /tmp/out.log', 'builder', 'deny', 'ceiling:level'],
  ['pnpm test 2> /dev/null', 'builder', 'allow', 'pnpm-test'],
  ['pnpm test > out.log', 'reviewer', 'deny', 'ceiling:write'],
  ['ls > /etc/cron.d/x', 'persona', 'ask', 'redirect:outside'],
  ['ls >> ~/.zshrc', 'persona', 'ask', 'redirect:outside'],
  // Environment and git options
  ['PATH=/tmp/evil pnpm test', 'builder', 'deny', 'env:dangerous'],
  ['LD_PRELOAD=x.so ls', 'persona', 'deny', 'env:dangerous'],
  ['GIT_SSH_COMMAND=x git status', 'persona', 'deny', 'env:dangerous'],
  ['git -c core.fsmonitor=x status', 'persona', 'deny', 'parse:git-option'],
  ['git --git-dir=/x status', 'persona', 'deny', 'parse:git-option'],
  ['git --no-pager log', 'planner', 'allow', 'git-log'],
  // Unparseable
  ['git status &&', 'persona', 'deny', 'parse'],
  ['&& git status', 'persona', 'deny', 'parse'],
  ['', 'persona', 'deny', 'parse'],
  ['# only a comment', 'persona', 'deny', 'parse'],
  ['eval "ls"', 'persona', 'deny', 'parse'],
  ['(cd x && ls)', 'persona', 'deny', 'parse'],
  ['for f in *; do rm $f; done', 'persona', 'deny', 'parse'],
  ['cat <<EOF\nhi\nEOF', 'persona', 'deny', 'parse'],
  ['diff <(ls a) <(ls b)', 'persona', 'deny', 'parse'],
  ['$CMD arg', 'persona', 'deny', 'parse'],
  ['r? -rf /', 'persona', 'deny', 'parse'],
  ['bash -c "$SCRIPT"', 'persona', 'deny', 'parse'],
  ['echo $(ls', 'persona', 'deny', 'parse'],
  // Roles
  ['git status', 'hacker', 'deny', 'role:unknown'],
];

describe('decide: command lines', () => {
  it('has the cases the milestone asks for', () => {
    expect(rows.length).toBeGreaterThanOrEqual(40);
  });

  it.each(rows)('%s as %s is %s by %s', (command, role, effect, rule, where) => {
    const d = check(command, role, where);
    expect({ effect: d.effect, rule: d.rule }).toEqual({ effect, rule });
    expect(d.reason.length).toBeGreaterThan(10);
  });

  it('shows every command of a chain, and the strictest decides', () => {
    const d = check('git status && pnpm test && git push origin x', 'persona');
    expect(d.parts.map((p) => [p.subject, p.effect])).toEqual([['git status', 'allow'], ['pnpm test', 'allow'], ['git push origin x', 'ask']]);
    expect(d.effect).toBe('ask');
    expect(d.level).toBe(3);
  });

  it('explains an unparseable line', () => {
    expect(check('echo "oops', 'persona').reason).toMatch(/cannot be checked.*unterminated double quote/);
    expect(check('eval ls', 'persona').reason).toMatch(/eval/);
  });

  it('tells a rule that holds only in the worktree from one that never holds', () => {
    expect(check('git commit -m x', 'builder', outside).reason).toMatch(/only inside the agent's worktree/);
    expect(check('git push --force', 'builder').reason).toMatch(/rewrites a remote/);
  });

  it('does not let a more specific allow undo a stricter default for another role', () => {
    expect(check('git checkout -b x', 'persona').effect).toBe('allow');
    expect(check('git checkout -b x', 'executor').effect).toBe('deny');
  });
});

describe('decide: role ceilings', () => {
  it('keeps a planner and a plan reviewer at level 0', () => {
    for (const role of ['planner', 'plan-reviewer', 'watcher']) {
      expect(check('git status', role).effect).toBe('allow');
      expect(check('pnpm test', role).rule).toBe('ceiling:level');
      expect(check('git commit -m x', role).effect).toBe('deny');
    }
  });

  it('lets a reviewer run tests and nothing that changes files', () => {
    expect(check('pnpm test', 'reviewer').effect).toBe('allow');
    expect(check('git add -A', 'reviewer').rule).toBe('ceiling:write');
    expect(check('mkdir out', 'reviewer').rule).toBe('ceiling:write');
  });

  it('lets a builder work in the workspace and no higher', () => {
    expect(check('git commit -m x', 'builder').effect).toBe('allow');
    expect(check('pnpm install', 'builder').rule).toBe('ceiling:level');
    expect(check('git push', 'builder').rule).toBe('ceiling:level');
  });

  it('denies what needs approval for roles that cannot ask, and asks for the persona', () => {
    expect(check('git push origin x', 'helper').effect).toBe('deny');
    expect(check('git push origin x', 'persona').effect).toBe('ask');
  });
});

describe('decide: named actions', () => {
  const act = (action: string, role: string) => decide(policy, { actor: role, role, cwd: WORKTREE, action });

  it.each([
    ['pr.comment', 'builder', 'allow', 'action-comment'],
    ['pr.open', 'builder', 'allow', 'action-pr-open'],
    ['branch.push', 'builder', 'allow', 'action-branch-push'],
    ['branch.push', 'planner', 'deny', 'ceiling:level'],
    ['message.teammate', 'planner', 'allow', 'action-message'],
    ['pr.merge', 'builder', 'deny', 'action-merge-job'],
    ['pr.merge', 'persona', 'ask', 'action-merge'],
    ['pr.close', 'reviewer', 'deny', 'action-close-job'],
    ['branch.force-push', 'persona', 'deny', 'action-force-push'],
    ['deploy.production', 'persona', 'ask', 'action-deploy'],
    ['deploy', 'executor', 'deny', 'ceiling:level'],
    ['data.delete.table', 'persona', 'ask', 'action-data-delete'],
    ['permission.grant', 'builder', 'deny', 'action-grant'],
    ['assignment.widen', 'helper', 'deny', 'action-widen'],
    ['permission.delegate', 'persona', 'allow', 'action-delegate'],
    ['policy.edit', 'persona', 'deny', 'action-policy-edit'],
    ['something.new', 'persona', 'ask', 'default:unlisted-action'],
    ['something.new', 'builder', 'deny', 'ceiling:level'],
  ] as const)('%s as %s is %s by %s', (action, role, effect, rule) => {
    const d = act(action, role);
    expect({ effect: d.effect, rule: d.rule }).toEqual({ effect, rule });
  });
});

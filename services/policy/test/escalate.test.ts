import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeToolRules, decide, DEFAULT_ALLOWED_DOMAINS, defaultPolicy, loadPolicy, openclawAllowlist, openPolicy } from '../src/index.js';
import { tempHome } from './helpers.js';

const WT = '/work/mind/wt';
const as = (role: string, command: string) => ({ actor: role, role, cwd: WT, worktree: WT, branch: 'mind/j1/builder', command });

describe('escalate: a refused tool call, judged again as if the agent could ask', () => {
  it('files a request for a level 2 command, with the exact commands that would run, and audits the ask', async () => {
    const svc = openPolicy(await tempHome());
    const e = await svc.escalate({ input: as('builder', 'pnpm add left-pad && pnpm test'), jobId: 'j1', project: 'p' });
    expect(e.approval).toMatchObject({ status: 'pending', actor: 'builder', role: 'builder', jobId: 'j1', project: 'p', action: 'pnpm add left-pad && pnpm test', level: 2 });
    expect(e.grants).toEqual(['pnpm add left-pad && pnpm test', 'pnpm add left-pad', 'pnpm test']);
    expect(e.decision.effect).toBe('ask');
    expect((await svc.audit.query({ jobId: 'j1' })).map((r) => [r.effect, r.rule])).toEqual([['ask', 'pnpm-add']]);
  });

  it('returns the waiting request when asked again, and files nothing once it is answered', async () => {
    const svc = openPolicy(await tempHome());
    const first = await svc.escalate({ input: as('builder', 'pnpm add left-pad'), jobId: 'j1', project: 'p' });
    const again = await svc.escalate({ input: as('builder', 'pnpm add left-pad'), jobId: 'j1', project: 'p' });
    expect(again.approval?.id).toBe(first.approval?.id);
    await (await svc.approvals('p')).resolve(first.approval?.id as string, 'no');
    const after = await svc.escalate({ input: as('builder', 'pnpm add left-pad'), jobId: 'j1', project: 'p' });
    expect(after.approval).toBeUndefined();
    expect(after.refused).toBe('answered');
  });

  it('does not offer what policy denies, what is level 3, or what a read-only role may never do', async () => {
    const svc = openPolicy(await tempHome());
    for (const [role, command] of [['builder', 'sudo ls'], ['builder', 'git push --force origin main'], ['builder', 'terraform apply'], ['builder', 'git push origin feat'], ['planner', 'pnpm add left-pad'], ['builder', 'sh -c "pnpm add x"'], ['builder', 'pnpm add left-*'], ['nobody', 'ls']] as const) {
      const e = await svc.escalate({ input: as(role, command), jobId: 'j1', project: 'p' });
      expect(e.approval, `${role}: ${command}`).toBeUndefined();
      expect(e.refused, `${role}: ${command}`).toBe('not-askable');
    }
    expect(await (await svc.approvals('p')).list()).toEqual([]);
  });

  it('does not ask about what is already allowed', async () => {
    const svc = openPolicy(await tempHome());
    const e = await svc.escalate({ input: as('builder', 'git status'), jobId: 'j1', project: 'p' });
    expect(e.approval).toBeUndefined();
    expect(e.decision.effect).toBe('allow');
  });
});

describe('Maven', () => {
  const p = defaultPolicy();
  it('runs for the roles that build or check code, in their worktree', () => {
    for (const role of ['builder', 'reviewer', 'test-author']) expect(decide(p, as(role, 'mvn -q clean verify -DskipITs')).effect, role).toBe('allow');
    expect(claudeToolRules(p, 'builder', WT).allow).toContain('Bash(mvn *)');
    expect(decide(p, { ...as('builder', 'mvn test'), cwd: '/elsewhere' }).effect).toBe('deny');
  });
  it('never publishes, and stays closed to the planner and the persona', () => {
    for (const c of ['mvn deploy', 'mvn clean deploy', 'mvn release:perform']) expect(decide(p, as('builder', c)).effect, c).toBe('deny');
    expect(claudeToolRules(p, 'builder', WT).deny).toContain('Bash(mvn deploy *)');
    expect(decide(p, as('planner', 'mvn test')).effect).toBe('deny');
    expect(openclawAllowlist(p).patterns).not.toContain('mvn');
  });
});

describe('looking inside an archive', () => {
  it('lets a builder list and print without asking, and never unpack without a yes', () => {
    const p = defaultPolicy();
    for (const c of ['unzip -l target/x.jar', "unzip -p /m2/k.jar org/k/Urls.class | strings | grep -iE 'theme'"]) expect(decide(p, as('builder', c)).effect, c).toBe('allow');
    for (const c of ['unzip target/x.jar', 'unzip -o x.zip -d /tmp/y']) expect(decide(p, as('builder', c)).effect, c).not.toBe('allow');
    expect(openclawAllowlist(p).patterns).not.toContain('unzip');
  });
});

describe('sed', () => {
  it('runs for a role that changes code, and only prints for the others', () => {
    const p = defaultPolicy();
    const edit = "sed -i '' 's#it/a.json#it/b.json#g' src/test/A.java";
    expect(decide(p, as('builder', edit)).effect).toBe('allow');
    expect(claudeToolRules(p, 'builder', WT).allow).toContain('Bash(sed *)');
    expect(decide(p, as('reviewer', edit)).effect).toBe('deny');
    expect(decide(p, as('reviewer', 'sed -n 1,20p src/A.java')).effect).toBe('allow');
    expect(claudeToolRules(p, 'reviewer', WT).allow).not.toContain('Bash(sed *)');
    expect(openclawAllowlist(p).patterns).not.toContain('sed');
  });
});

describe('ffmpeg', () => {
  it('lets a job check the version and a builder make media files without asking, and leaves docker blocked', () => {
    const p = defaultPolicy();
    for (const c of ['ffmpeg -version | head -1', 'ffprobe -v error demo/out/a.mp4', 'ffmpeg -i a.webm demo/out/a.mp4']) expect(decide(p, as('builder', c)).effect, c).toBe('allow');
    expect(claudeToolRules(p, 'builder', WT).deny).toContain('Bash(docker *)');
    expect(decide(p, as('reviewer', 'ffmpeg -version')).effect).toBe('allow');
    expect(decide(p, as('reviewer', 'ffmpeg -i a.webm b.mp4')).effect).toBe('deny');
    expect(openclawAllowlist(p).patterns).not.toContain('ffmpeg');
  });
});

describe('a test command the harness runs itself', () => {
  it('may be a script handed to a shell, which no agent can be offered, but not a line for the shell to read', async () => {
    const o = openPolicy(await tempHome());
    const ask = async (actor: string, command: string) => (await o.escalate({ input: { ...as('builder', command), actor }, jobId: 'j', project: 'p' })).approval?.context;
    for (const c of ['sh run.sh', 'bash demo/run.sh --fast', './run.sh']) expect(await ask('harness', c), c).toContain("on the machine itself, outside the agents' sandbox");
    for (const c of ['sh -c "./run.sh"', 'eval ./run.sh', 'sh run.sh && sh -c "x"', 'git -C /tmp clean', 'sudo ls', 'git push']) expect(await ask('harness', c), c).toBeUndefined();
    expect(await ask('builder', 'sh run.sh')).toBeUndefined();
    expect(await ask('builder', './run.sh')).toMatch(/^The builder on job j wants to run/);
  });
});

describe('marking a script as a program', () => {
  it('leaves writing a small file to a builder, and not outside the worktree or to a reader', () => {
    const p = defaultPolicy();
    expect(decide(p, as('builder', "mkdir -p out && printf '{}' > out/a.json && node check.mjs")).effect).toBe('allow');
    expect(decide(p, as('builder', 'echo x > /etc/hosts')).effect).toBe('deny');
    expect(decide(p, as('reviewer', 'echo x > a.txt')).effect).toBe('deny');
  });

  it('is a builder\'s to do without asking, and any other chmod is not', () => {
    const p = defaultPolicy();
    for (const c of ['chmod +x demo/run.sh', 'git update-index --chmod=+x demo/run.sh', 'git check-ignore -v demo/out']) expect(decide(p, as('builder', c)).effect, c).toBe('allow');
    for (const c of ['chmod 777 demo/run.sh', 'chmod u+s demo/run.sh', 'git update-index --assume-unchanged a']) expect(decide(p, as('builder', c)).effect, c).toBe('deny');
    expect(decide(p, as('reviewer', 'chmod +x demo/run.sh')).effect).toBe('deny');
    // A check of a file only sets an exit code, but what runs inside `$( )` is judged on its own.
    expect(decide(p, as('builder', `test "$(grep -c '' out/v.txt)" = 1`)).effect).toBe('allow');
    expect(decide(p, as('builder', 'test "$(curl https://example.com)" = 1')).effect).not.toBe('allow');
    expect(openclawAllowlist(p).patterns).not.toContain('chmod');
  });
});

describe('javap', () => {
  const p = defaultPolicy();
  it('runs for every job role without asking, wherever the library is', () => {
    const line = 'javap -p -cp /Users/u/.m2/repository/k.jar org.k.Form';
    for (const role of ['planner', 'plan-reviewer', 'builder', 'reviewer', 'helper']) {
      expect(decide(p, as(role, line)).effect, role).toBe('allow');
      expect(claudeToolRules(p, role, WT).allow, role).toContain('Bash(javap *)');
      expect(claudeToolRules(p, role, WT).deny, role).not.toContain('Bash(javap *)');
    }
  });
  it('never passes options to the Java machine, and stays off the persona\'s allowlist', () => {
    for (const c of ['javap -J-javaagent:x.jar A', 'javap -p -J-Xmx1g A']) expect(decide(p, as('builder', c)).effect, c).toBe('deny');
    expect(claudeToolRules(p, 'builder', WT).deny).toEqual(expect.arrayContaining(['Bash(javap -J*)', 'Bash(javap * -J*)']));
    expect(openclawAllowlist(p).patterns).not.toContain('javap');
  });
});

describe('network in the policy', () => {
  it('defaults to the package registries and adds what a project allows', async () => {
    const home = await tempHome();
    expect(defaultPolicy().network?.allowedDomains).toEqual([...DEFAULT_ALLOWED_DOMAINS]);
    await mkdir(join(home, 'projects', 'p'), { recursive: true });
    await writeFile(join(home, 'projects', 'p', 'policy.json'), JSON.stringify({ network: { allowedDomains: ['pypi.org', 'registry.npmjs.org'] } }));
    expect((await loadPolicy(home, 'p')).network?.allowedDomains).toEqual([...DEFAULT_ALLOWED_DOMAINS, 'pypi.org']);
    expect((await loadPolicy(home, 'other')).network?.allowedDomains).toEqual([...DEFAULT_ALLOWED_DOMAINS]);
  });
});

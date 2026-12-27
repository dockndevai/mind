import { REVIEW_VERDICTS, TIERS, type Tier } from '@openclaw-mind/contracts';
import { createClaudeRunner, importSkill, isTrusted, parseSkillRef, readHarnessConfig, readTiers, refText, reviewSkillAuto, type AgentRunner, type SkillDirectory } from '@openclaw-mind/harness';
import { openAgents } from '@openclaw-mind/agents';
import { readFile } from 'node:fs/promises';
import { createSkillDirectory } from '../skill-directory.js';

type Print = (line: string) => void;

export async function runSkills(opts: { home: string }, print: Print): Promise<number> {
  const agents = openAgents(opts.home);
  const [library, proposals, flagged] = await Promise.all([agents.library.list(), agents.skills.list('proposed'), agents.flagFailingSkills()]);
  print('Library:');
  if (library.length === 0) print('  none');
  for (const s of library) print(`  ${s.name}  v${s.version}  accepted ${s.acceptedAt.slice(0, 10)} ${s.origin === undefined ? `from proposal ${s.fromProposal}` : `from ${s.origin.source} at ${s.origin.commit.slice(0, 10)}`}`);
  print('Pending proposals:');
  if (proposals.length === 0) print('  none');
  for (const p of proposals) {
    const state = p.review === undefined ? 'awaiting review' : `reviewed by ${p.review.by}: ${p.review.verdict}`;
    const tools = p.needsNewTools.length === 0 ? '' : `  needs tools ${p.needsNewTools.join(',')} (${p.userApproval === undefined ? 'user has not approved' : 'user approved'})`;
    print(`  ${p.id}  ${p.name}  by ${p.proposedBy}  ${p.origin === undefined ? `evidence ${p.evidenceJob}` : `from ${p.origin.source}`}  ${state}${tools}`);
  }
  if (flagged.length > 0) {
    print('Flagged for removal (keep appearing in failed jobs):');
    for (const f of flagged) print(`  ${f.name}  ${f.failed}/${f.total} failed  equipped by ${f.equippedBy.join(',') || 'nobody'}`);
  }
  return 0;
}

export interface SkillOptions {
  home: string;
  /** find, add, remove, propose, review, approve, accept or equip. */
  action: string | undefined;
  /** Arguments after the action. */
  args: string[];
  text: string | undefined;
  file: string | undefined;
  by: string | undefined;
  evidence: string | undefined;
  needsTools: string | undefined;
  verdict: string | undefined;
  notes: string | undefined;
  /** The model the reviewer ran on. It must be one of the models in `tiers.json`. */
  model: string | undefined;
  /** Run the high tier's model over the proposal and record what it says. */
  auto?: boolean;
  /** `add`: yes to a publisher that is not trusted, or to an audit warning. */
  yes?: boolean;
  /** The runner for `--auto` and `add`. Tests pass a stub. */
  runner?: AgentRunner;
  /** `find`: print the hits as JSON. */
  json?: boolean;
  /** The public skills directory. Tests pass their own. */
  directory?: SkillDirectory;
}

/** The highest tier whose configured model is `model`, or undefined when no tier runs it. */
async function tierOf(home: string, model: string): Promise<Tier | undefined> {
  const tiers = await readTiers(home);
  return [...TIERS].reverse().find((t) => tiers[t] === model);
}

const USAGE = `Usage:
  mind skill find <words>            searches the public skills directory (skills.sh)
  mind skill add <owner/repo@skill> [--yes]
                                     fetches one, has the high tier's model review it and adds it to the library.
                                     Run it again later to take a newer version. --yes is for a publisher that is not in
                                     skills.trusted of harness.json, or a security audit warning
  mind skill remove <name>           takes a skill out of the library
  mind skill propose <name> (--text "<procedure>" | --file <path>) --by <agent> --evidence <job> [--needs-tools a,b]
  mind skill review <proposal> --auto
                                     runs the high tier's model from tiers.json over the proposal and records its verdict
                                     with the model the run reported. Accept needs this review.
  mind skill review <proposal> --verdict approve|reject --by <agent> --model <model> [--notes "<text>"]
                                     records a verdict you typed in. It cannot be accepted: its model is not checked
  mind skill approve <proposal>      the user approves the new tools a proposal needs
  mind skill accept <proposal>       writes an approved proposal into the library
  mind skill equip <resident> <skill>`;

export async function runSkill(o: SkillOptions, print: Print): Promise<number> {
  const agents = openAgents(o.home);
  const [first, second] = o.args;
  const usage = (): number => {
    print(USAGE);
    return 2;
  };
  switch (o.action) {
    case 'find': {
      if (first === undefined) return usage();
      const [hits, cfg] = await Promise.all([(o.directory ?? createSkillDirectory()).search(o.args.join(' ')), readHarnessConfig(o.home)]);
      if (o.json === true) {
        print(JSON.stringify(hits));
        return 0;
      }
      if (hits.length === 0) print('Nothing found.');
      for (const h of hits) print(`${refText(h)}  ${h.installs} installs${isTrusted(h.source, cfg.skills.trusted) ? '  trusted' : ''}`);
      return 0;
    }
    // For the mind-agents extension, which cannot load the `skills` package itself. It fetches and changes nothing.
    case 'fetch': {
      const ref = parseSkillRef(first ?? '');
      if (ref === undefined) return usage();
      print(JSON.stringify(await (o.directory ?? createSkillDirectory()).fetch(ref)));
      return 0;
    }
    case 'add': {
      const ref = parseSkillRef(first ?? '');
      if (ref === undefined) return usage();
      print(`Fetching ${refText(ref)} and having it reviewed. This takes a few minutes.`);
      const deps = { home: o.home, directory: o.directory ?? createSkillDirectory(), runner: o.runner ?? createClaudeRunner(), by: 'user' };
      let r = await importSkill(deps, ref);
      if (r.outcome === 'needs_user' && o.yes === true) {
        await agents.skills.approveByUser(r.proposal.id);
        r = await importSkill(deps, ref);
      }
      if (r.outcome === 'needs_user') {
        print(`Not added: ${r.why}. Run it again with --yes to have it reviewed and added anyway.`);
        return 1;
      }
      if (r.outcome === 'rejected' || r.outcome === 'declined') {
        print(`Not added: the reviewer refused it.${r.outcome === 'rejected' ? `\n${r.why}` : ''}`);
        return 1;
      }
      const cost = r.outcome === 'added' && r.costUsd !== undefined ? ` The review cost $${r.costUsd.toFixed(2)}.` : '';
      print(`${r.outcome === 'current' ? 'The library already has the latest' : 'Added'} ${r.skill.name} v${r.skill.version}.${cost}`);
      return 0;
    }
    case 'remove': {
      if (first === undefined) return usage();
      await agents.library.remove(first);
      print(`Removed ${first} from the library.`);
      return 0;
    }
    case 'propose': {
      if (first === undefined || o.by === undefined || o.evidence === undefined || (o.text === undefined) === (o.file === undefined)) return usage();
      const text = o.text ?? (await readFile(o.file as string, 'utf8'));
      const p = await agents.skills.propose({
        name: first,
        text,
        proposedBy: o.by,
        evidenceJob: o.evidence,
        needsNewTools: (o.needsTools ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      });
      print(`Proposed ${p.name} as ${p.id}. It needs a review by someone other than ${p.proposedBy}.`);
      return 0;
    }
    case 'review': {
      if (o.auto === true) {
        if (first === undefined || o.verdict !== undefined || o.by !== undefined || o.model !== undefined || o.notes !== undefined) return usage();
        print(`Reviewing ${first} on the high tier. This takes a few minutes.`);
        const r = await reviewSkillAuto(o.home, first, { runner: o.runner ?? createClaudeRunner() });
        const cost = r.costUsd === undefined ? '' : ` Cost $${r.costUsd.toFixed(2)}.`;
        print(`${r.proposal.name}: ${r.proposal.review?.verdict} on the ${r.tier} tier by ${r.model}. Status is ${r.proposal.status}.${cost}`);
        if (r.proposal.review?.notes) print(r.proposal.review.notes);
        if (r.proposal.review?.verdict === 'approve') print(`You can now run: mind skill accept ${r.proposal.id}`);
        return 0;
      }
      const verdict = REVIEW_VERDICTS.find((v) => v === o.verdict);
      if (first === undefined || o.by === undefined || verdict === undefined || o.model === undefined) return usage();
      const tier = await tierOf(o.home, o.model);
      if (tier === undefined) {
        print(`${o.model} is not a model in tiers.json, so its tier is unknown. Review on the high tier's model.`);
        return 2;
      }
      const p = await agents.skills.review(first, verdict, o.by, { tier, model: o.model }, o.notes ?? '');
      print(`${p.name}: ${verdict} by ${o.by} on the ${tier} tier. Status is ${p.status}.${tier === 'high' ? '' : ' It cannot be accepted: acceptance needs a review on the high tier.'}${tier === 'high' ? ` It cannot be accepted either: the model was typed in. Run mind skill review ${first} --auto.` : ''}`);
      return 0;
    }
    case 'approve': {
      if (first === undefined) return usage();
      const p = await agents.skills.approveByUser(first);
      print(`Recorded your approval of ${p.name}${p.needsNewTools.length === 0 ? ' (it needs no new tools)' : ` and its tools: ${p.needsNewTools.join(', ')}`}.`);
      return 0;
    }
    case 'accept': {
      if (first === undefined) return usage();
      const s = await agents.skills.accept(first);
      print(`Accepted ${s.name} v${s.version} into the library.`);
      return 0;
    }
    case 'equip': {
      if (first === undefined || second === undefined) return usage();
      const r = await agents.equip(first, second);
      print(`${r.id} now has ${r.equipped.join(', ')}.`);
      return 0;
    }
    default:
      return usage();
  }
}

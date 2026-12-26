import { execFile } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { readJsonFile, writeJsonAtomic } from '@openclaw-mind/memory';
import { ASKED_IN_CHAT, openPolicy } from '@openclaw-mind/policy';
import { z } from 'zod';
import { opsPaths } from './files.js';

/** Runs `docker` with these arguments and returns its stdout. Rejects with docker's own message. */
export type DockerRun = (args: readonly string[]) => Promise<string>;

export const runDocker: DockerRun = (args) =>
  new Promise((resolve, reject) => {
    execFile('docker', [...args], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err === null) return resolve(stdout);
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('Docker is not installed on this machine.'));
      if (/cannot connect to the docker daemon|docker daemon running/i.test(stderr)) return reject(new Error('Docker is not running, so there is nothing to look at. Start Docker and ask again.'));
      reject(new Error(`docker ${args.slice(0, 2).join(' ')} failed: ${stderr.trim() || err.message}`));
    });
  });

const imageRow = z.object({ ID: z.string(), Repository: z.string(), Tag: z.string(), Digest: z.string(), Size: z.string() });
const askedImage = z.object({ ref: z.string(), id: z.string(), size: z.string() });
type Image = z.infer<typeof askedImage>;
const askedSchema = z.object({ approvalId: z.string(), images: z.array(askedImage) });

export interface DockerPlan {
  /** Images no container uses whose exact contents a registry still serves, so removing one costs a download at most. */
  removable: Image[];
  kept: { ref: string; size: string; why: string }[];
}

const NONE = '<none>';
/** Docker Desktop's own images. It hides the containers that use them. */
const DESKTOP = /^(docker\/desktop-|registry\.k8s\.io\/)/;

/** Looks at every image and changes nothing. An image that cannot be shown to be replaceable is kept. */
export async function planDockerCleanup(docker: DockerRun): Promise<DockerPlan> {
  const [listed, ids] = await Promise.all([docker(['images', '--digests', '--no-trunc', '--format', '{{json .}}']), docker(['ps', '-aq', '--no-trunc'])]);
  const containers = ids.split('\n').filter((l) => l !== '');
  const used = new Set(containers.length === 0 ? [] : (await docker(['container', 'inspect', '--format', '{{.Image}}', ...containers])).split('\n').filter((l) => l !== ''));
  const rows = listed.split('\n').filter((l) => l !== '').map((l) => imageRow.parse(JSON.parse(l)));
  const plan: DockerPlan = { removable: [], kept: [] };
  const judged = await Promise.all(
    rows.map(async (r): Promise<{ image: Image; why?: string }> => {
      const image = { ref: `${r.Repository}:${r.Tag}`, id: r.ID, size: r.Size };
      if (used.has(r.ID)) return { image, why: 'a container uses it' };
      if (DESKTOP.test(r.Repository)) return { image, why: 'it is part of Docker Desktop' };
      if (r.Repository === NONE || r.Tag === NONE) return { image: { ...image, ref: r.ID.slice(0, 19) }, why: 'it has no name, so it cannot be downloaded again' };
      const served = r.Digest !== NONE && (await docker(['manifest', 'inspect', `${r.Repository}@${r.Digest}`]).then(() => true, () => false));
      return served ? { image } : { image, why: 'it was built here, or its registry did not confirm it can be downloaded again' };
    }),
  );
  for (const { image, why } of judged) {
    if (why === undefined) plan.removable.push(image);
    else plan.kept.push({ ref: image.ref, size: image.size, why });
  }
  plan.removable.sort((a, b) => a.ref.localeCompare(b.ref));
  return plan;
}

export interface DockerCleanup {
  outcome: 'nothing' | 'waiting' | 'declined' | 'done';
  approvalId?: string;
  images?: { ref: string; size: string }[];
  removed?: string[];
  notRemoved?: { ref: string; why: string }[];
  kept?: DockerPlan['kept'];
  message: string;
}

/** An answer older than this no longer counts: the user is asked again about what is there now. */
const ANSWER_GOOD_MS = 60 * 60_000;
const TELL = 'It removes only these images. Containers, volumes (the data) and images built on this machine stay.';

const totalOf = async (docker: DockerRun): Promise<string> =>
  (await docker(['system', 'df', '--format', '{{.Type}}\t{{.Size}}'])).split('\n').find((l) => l.startsWith('Images\t'))?.split('\t')[1] ?? 'unknown';

/**
 * Removes unused images, with the user's yes. The first call lists them and files the request. After the answer, the
 * next call removes exactly the images that were listed, leaving out any that is in use or has changed since. One yes is
 * one cleanup. Nothing is ever forced, so Docker itself refuses an image that a container needs.
 */
export async function dockerCleanup(home: string, docker: DockerRun = runDocker, now: () => Date = () => new Date()): Promise<DockerCleanup> {
  const file = opsPaths(home).dockerCleanup;
  const approvals = await openPolicy(home, { now }).approvals();
  const waiting = (id: string, images: Image[], kept?: DockerPlan['kept']): DockerCleanup => ({
    outcome: 'waiting',
    approvalId: id,
    images: images.map(({ ref, size }) => ({ ref, size })),
    ...(kept === undefined ? {} : { kept }),
    message: `Nothing is removed yet. Show the user this list with the sizes and ask for a yes or no. ${TELL} On their answer call mind_approval_answer with ${id}, and after a yes call mind_docker_cleanup again to do it.`,
  });

  const asked = await readJsonFile(file, askedSchema.nullable(), null);
  if (asked !== null) {
    const answer = await approvals.get(asked.approvalId);
    if (answer?.status === 'pending') return waiting(asked.approvalId, asked.images);
    // Taking the file is taking the answer: of two calls, one gets it.
    await unlink(file);
    const fresh = answer?.resolvedAt !== undefined && now().getTime() - Date.parse(answer.resolvedAt) < ANSWER_GOOD_MS;
    if (fresh && answer.status === 'denied') return { outcome: 'declined', message: 'The user said no, so nothing was removed.' };
    if (fresh && answer.status === 'approved') return remove(docker, asked.images);
  }

  const plan = await planDockerCleanup(docker);
  if (plan.removable.length === 0) return { outcome: 'nothing', kept: plan.kept, message: 'There is no image that is both unused and safe to download again, so there is nothing to clean up.' };
  const approval = await approvals.request({
    actor: 'persona',
    role: 'persona',
    action: `docker image rm ${plan.removable.map((i) => i.ref).join(' ')}`,
    level: 2,
    rule: `${ASKED_IN_CHAT}docker-cleanup`,
    reason: 'it removes unused images, which would have to be downloaded again',
  });
  await writeJsonAtomic(file, { approvalId: approval.id, images: plan.removable });
  return waiting(approval.id, plan.removable, plan.kept);
}

async function remove(docker: DockerRun, approved: readonly Image[]): Promise<DockerCleanup> {
  const [before, plan] = await Promise.all([totalOf(docker), planDockerCleanup(docker)]);
  const removed: string[] = [];
  const notRemoved: { ref: string; why: string }[] = [];
  for (const image of approved) {
    if (!plan.removable.some((i) => i.ref === image.ref && i.id === image.id)) {
      notRemoved.push({ ref: image.ref, why: plan.kept.find((k) => k.ref === image.ref)?.why ?? 'it is gone or has changed since the user was asked' });
      continue;
    }
    try {
      await docker(['image', 'rm', image.ref]);
      removed.push(image.ref);
    } catch (e) {
      notRemoved.push({ ref: image.ref, why: e instanceof Error ? e.message : String(e) });
    }
  }
  const after = await totalOf(docker);
  return {
    outcome: 'done',
    removed,
    notRemoved,
    message: `Removed ${removed.length} of ${approved.length} images. Docker counts ${after} of images now, ${before} before.${notRemoved.length === 0 ? '' : ' Tell the user which stayed and why.'}`,
  };
}

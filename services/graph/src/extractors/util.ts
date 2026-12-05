import { createHash } from 'node:crypto';
import { entityId, parseEntityId, type EntityType } from '@openclaw-mind/contracts';

/** An id when the key fits the type, else undefined: a record with an odd name costs only its own node. */
export const idOf = (type: EntityType, key: string | undefined): string | undefined => {
  if (key === undefined) return undefined;
  try {
    return entityId(type, key);
  } catch {
    return undefined;
  }
};

/** The id of a lesson: its source and ten hex digits of its rule with case and punctuation ignored, so a reworded repeat is the same lesson. */
export const lessonId = (source: string, text: string): string | undefined =>
  idOf('Lesson', `${source}:${createHash('sha1').update(text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()).digest('hex').slice(0, 10)}`);

/** `issue:<owner/name>#<n>` from a GitHub issue URL. */
export const issueFromUrl = (url: string | undefined): string | undefined => {
  const m = url === undefined ? null : /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)\/?$/.exec(url);
  return m === null ? undefined : idOf('Issue', `${m[1]}#${m[2]}`);
};

/** A time as ISO, or undefined. Source times are already schema-checked; this guards the ones that are not. */
export const isoOf = (t: string | undefined): string | undefined => {
  if (t === undefined) return undefined;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
};

export { parseEntityId };

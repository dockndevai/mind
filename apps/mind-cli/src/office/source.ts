import type { OfficeSnapshot } from '@openclaw-mind/contracts';

export type OfficeSourceId = OfficeSnapshot['source'];

/** The source cannot see the system it watches. The message is shown to the user as written. */
export class OfficeSourceUnavailable extends Error {}

/** Where office snapshots come from. The server polls `read` and never cares which source it is. */
export interface OfficeSource {
  readonly id: OfficeSourceId;
  readonly intervalMs: number;
  /** Throws OfficeSourceUnavailable when the system behind the source cannot be reached. */
  read(): Promise<OfficeSnapshot>;
}

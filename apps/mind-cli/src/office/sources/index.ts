import type { OpenClaw } from '../../openclaw/port.js';
import type { OfficeSource, OfficeSourceId } from '../source.js';
import { createDemoSource } from './demo.js';
import { createJobsSource, mergeSources } from './mind.js';
import { createOpenClawSource } from './openclaw.js';
import type { SessionReader } from './openclaw-store.js';

export interface SourceContext {
  openclaw: OpenClaw;
  /** MIND home, where job directories live. */
  home: string;
  /** Merge OpenClaw's agents into the `mind` source. Off when OpenClaw is not wanted. */
  withOpenclaw: boolean;
  /** A fast way to read OpenClaw's sessions. Without one the source uses the `openclaw` command. */
  sessions?: SessionReader;
}

/** One entry per source id. Adding a source means adding a line here. */
export const sourceRegistry: { [K in OfficeSourceId]: (ctx: SourceContext) => OfficeSource } = {
  openclaw: ({ openclaw, sessions }) => createOpenClawSource(openclaw, Date.now, sessions),
  demo: () => createDemoSource(),
  mind: ({ openclaw, home, withOpenclaw, sessions }) => mergeSources(createJobsSource(home), withOpenclaw ? createOpenClawSource(openclaw, Date.now, sessions) : undefined),
};

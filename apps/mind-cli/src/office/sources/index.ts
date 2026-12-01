import type { OpenClaw } from '../../openclaw/port.js';
import type { OfficeSource, OfficeSourceId } from '../source.js';
import { createDemoSource } from './demo.js';
import { createOpenClawSource } from './openclaw.js';

export interface SourceContext {
  openclaw: OpenClaw;
}

/** One entry per source id. Adding a source means adding a line here. */
export const sourceRegistry: { [K in OfficeSourceId]: (ctx: SourceContext) => OfficeSource } = {
  openclaw: ({ openclaw }) => createOpenClawSource(openclaw),
  demo: () => createDemoSource(),
};

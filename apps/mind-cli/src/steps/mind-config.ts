import { isDeepStrictEqual } from 'node:util';
import { expectedConfig, persistApplied, readConfig } from '../config-io.js';
import type { Step } from '../step.js';

export const mindConfig: Step = {
  id: 'mind-config',
  title: 'mind.config.json',
  async check(ctx) {
    const read = await readConfig(ctx.answers.mindHome);
    if (read.kind === 'absent') return { kind: 'needed', reason: 'mind.config.json is missing' };
    if (read.kind === 'invalid') return { kind: 'needed', reason: `mind.config.json is invalid: ${read.reason}` };
    const want = expectedConfig(ctx, read.config);
    return isDeepStrictEqual(read.config, want) ? { kind: 'satisfied' } : { kind: 'needed', reason: 'mind.config.json is out of date' };
  },
  async apply(ctx) {
    ctx.applied.add('mind-config');
    await persistApplied(ctx);
  },
};

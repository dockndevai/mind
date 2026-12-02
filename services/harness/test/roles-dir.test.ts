import { describe, expect, it } from 'vitest';
import { createStubRunner, openHarness } from '../src/index.js';
import { fixture } from './helpers.js';

describe('a harness opened without rolesDir', () => {
  it('creates, reads and cancels jobs but refuses to run a phase, naming the cause', async () => {
    const { home, repo } = await fixture();
    const harness = openHarness({ home, runners: { stub: createStubRunner(), claude: createStubRunner() } });
    const job = await harness.create({ repo, title: 'No templates', runner: 'stub' });
    expect((await harness.jobs.read(job.id)).phase).toBe('plan');
    await expect(harness.advance(job.id)).rejects.toThrow(/without rolesDir/);
    expect((await harness.cancel(job.id)).phase).toBe('cancelled');
  });
});

export * from './agent-specs.js';
export * from './alerts.js';
export * from './awake.js';
export * from './budget-report.js';
export * from './budgets.js';
export * from './checks.js';
export * from './daily-summary.js';
export * from './digest.js';
export * from './estimate.js';
export * from './events.js';
export * from './files.js';
export * from './git.js';
export * from './harness.js';
export * from './instructions.js';
export * from './learning-lessons.js';
export * from './ledger.js';
export * from './machine.js';
export * from './parallel.js';
export * from './progress.js';
export * from './projects.js';
export * from './reflect.js';
export * from './runner.js';
export * from './runners/claude.js';
export * from './runners/stub.js';
export * from './skill-review.js';
export * from './spend.js';
export * from './stop.js';
export * from './store.js';
export * from './tiers.js';
export * from './watcher.js';
export * from './workers/index.js';
export * from './worktrees.js';

import { createClaudeRunner } from './runners/claude.js';
import { createStubRunner } from './runners/stub.js';
import type { RunnerRegistry } from './runner.js';

/** The runners `mind job` chooses between. */
export const defaultRunners = (): RunnerRegistry => ({ stub: createStubRunner(), claude: createClaudeRunner() });

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@openclaw-mind/contracts': fileURLToPath(new URL('./packages/contracts/src/index.ts', import.meta.url)),
      '@openclaw-mind/agents': fileURLToPath(new URL('./services/agents/src/index.ts', import.meta.url)),
      '@openclaw-mind/harness': fileURLToPath(new URL('./services/harness/src/index.ts', import.meta.url)),
      '@openclaw-mind/policy': fileURLToPath(new URL('./services/policy/src/index.ts', import.meta.url)),
      '@openclaw-mind/notify': fileURLToPath(new URL('./services/notify/src/index.ts', import.meta.url)),
      '@openclaw-mind/inventory': fileURLToPath(new URL('./services/inventory/src/index.ts', import.meta.url)),
      '@openclaw-mind/triage': fileURLToPath(new URL('./services/triage/src/index.ts', import.meta.url)),
      '@openclaw-mind/ops': fileURLToPath(new URL('./services/ops/src/index.ts', import.meta.url)),
      '@openclaw-mind/graph': fileURLToPath(new URL('./services/graph/src/index.ts', import.meta.url)),
      '@openclaw-mind/memory': fileURLToPath(new URL('./services/memory/src/index.ts', import.meta.url)),
    },
  },
  // Many tests run whole jobs with real git and processes. On a busy machine that passes vitest's 5 seconds.
  test: { testTimeout: 20_000, globalSetup: ['./scripts/vitest-tmp.ts'], include: ['packages/*/test/**/*.test.ts', 'services/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'extensions/*/test/**/*.test.ts'] },
});

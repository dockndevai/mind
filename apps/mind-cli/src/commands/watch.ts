import { defaultRunners, openHarness, openWatcher, readHarnessConfig, type Harness } from '@openclaw-mind/harness';
import { rolesDir } from '../paths.js';

type Print = (line: string) => void;

/**
 * The watcher's detecting half. `--once` sweeps and exits. Otherwise it sweeps every `intervalSeconds`
 * from `harness.json` until it is stopped, printing only what is new.
 */
export async function runWatch(
  opts: { home: string; once: boolean; signal?: AbortSignal },
  print: Print,
  makeHarness: (home: string) => Harness = (home) => openHarness({ home, runners: defaultRunners(), rolesDir }),
): Promise<number> {
  const watcher = openWatcher({ home: opts.home, harness: makeHarness(opts.home) });
  const report = await watcher.sweep();
  print(report.text.trimEnd());
  if (opts.once) return 0;
  const { intervalSeconds } = (await readHarnessConfig(opts.home)).watcher;
  print(`Sweeping every ${intervalSeconds}s. Press Ctrl+C to stop.`);
  const stopped = (): boolean => opts.signal?.aborted === true;
  while (!stopped()) {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, intervalSeconds * 1000);
      opts.signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    });
    if (stopped()) break;
    const next = await watcher.sweep();
    if (next.raised.length > 0 || next.promoted.length > 0 || next.lost.length > 0) print(next.text.trimEnd());
  }
  return 0;
}

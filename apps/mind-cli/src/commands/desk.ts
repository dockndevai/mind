import { deskAnswers, ensureDesk } from '@openclaw-mind/harness';

type Print = (line: string) => void;

/** `mind desk`: starts the OpenHands desk when it is not running, and says where it is. `open` shows it in the browser. */
export async function runDesk(opts: { home: string; driver: string; open?: (url: string) => Promise<unknown>; waitMs?: number }, print: Print): Promise<number> {
  const url = await ensureDesk(opts.home, opts.driver);
  if (url === undefined) {
    print('OpenHands is not installed in this MIND home. Install it with: mind setup');
    return 1;
  }
  const deadline = Date.now() + (opts.waitMs ?? 40_000);
  while (!(await deskAnswers(url))) {
    if (Date.now() > deadline) {
      print(`The OpenHands desk did not start. Its log is ${opts.home}/openhands/state/desk.log`);
      return 1;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  print(`The OpenHands desk is at ${url} (this machine only). It shows jobs and cannot change them.`);
  await opts.open?.(url);
  return 0;
}

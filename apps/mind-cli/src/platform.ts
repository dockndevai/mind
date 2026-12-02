/** The operating systems MIND runs on (ADR-0019 adds Linux to the macOS of v1). Everything that differs between them branches on this. */
export type Platform = 'darwin' | 'linux';

export const platformOf = (p: NodeJS.Platform = process.platform): Platform | undefined => (p === 'darwin' || p === 'linux' ? p : undefined);

/** What keeps a user's background process running. */
export const SERVICE_MANAGER: Record<Platform, string> = { darwin: 'launchd', linux: 'systemd' };

export function requirePlatform(p: NodeJS.Platform = process.platform): Platform {
  const found = platformOf(p);
  if (found === undefined) throw new Error(`MIND runs on macOS and Linux. ${p} is not supported.`);
  return found;
}

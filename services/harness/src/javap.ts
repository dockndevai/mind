import { execFile } from 'node:child_process';
import { access, chmod, constants, mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

/**
 * `javap` for a job's agents, who read the classes in a library before they build on them. On macOS `/usr/bin/javap`
 * only looks for a JDK and hands over to it, and that search fails inside the sandbox. Each job gets a small `javap`
 * of its own, first on the agent's PATH, that runs the real one directly.
 */

const run = promisify(execFile);
const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** The JDK macOS would pick, found out here because an agent in the sandbox cannot. */
const macJdk = (): Promise<string | undefined> => run('/usr/libexec/java_home', []).then((r) => r.stdout.trim() || undefined, () => undefined);

/** A real `javap`, or undefined when no JDK is found. The macOS placeholder in `/usr/bin` does not count. */
export async function findJavap(path: string, javaHome: string | undefined, systemJdk: () => Promise<string | undefined> = macJdk): Promise<string | undefined> {
  const isProgram = (file: string): Promise<boolean> => access(file, constants.X_OK).then(() => true, () => false);
  const onPath = path.split(delimiter).filter((d) => d !== '' && (process.platform !== 'darwin' || d !== '/usr/bin'));
  for (const file of [...(javaHome ? [join(javaHome, 'bin', 'javap')] : []), ...onPath.map((d) => join(d, 'javap'))]) if (await isProgram(file)) return file;
  const system = await systemJdk();
  // Homebrew keeps its JDK off PATH, and macOS does not know about it.
  for (const home of [...(system === undefined ? [] : [system]), '/opt/homebrew/opt/openjdk', '/usr/local/opt/openjdk']) if (await isProgram(join(home, 'bin', 'javap'))) return join(home, 'bin', 'javap');
  return undefined;
}

/** `-J` passes an option to the Java machine itself, which can load and run code. Policy denies it, and so does this. */
export const javapWrapper = (javap: string): string => `#!/bin/sh
# Written by MIND for this job's agents. See services/harness/src/javap.ts.
for arg in "$@"; do
  case "$arg" in -J*) echo "javap: -J options are not allowed in a job" >&2; exit 2 ;; esac
done
exec ${quote(javap)} "$@"
`;

/** Puts the job's own `javap` first on `path` and returns the variable to set. Nothing when no JDK is found. */
export async function prepareJavap(jobDir: string, path: string, javaHome: string | undefined, systemJdk?: () => Promise<string | undefined>): Promise<Record<string, string>> {
  const javap = await findJavap(path, javaHome, systemJdk);
  if (javap === undefined) return {};
  const bin = join(jobDir, 'java', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'javap'), javapWrapper(javap));
  await chmod(join(bin, 'javap'), 0o755);
  return { PATH: `${bin}${delimiter}${path}` };
}

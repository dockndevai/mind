import { access, chmod, constants, mkdir, readdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

/**
 * Maven inside a job agent's sandbox. Java ignores the proxy variables the sandbox sets, so a plain `mvn` cannot
 * download anything there, and it would read the user's `~/.m2/settings.xml`, which can hold publishing passwords.
 * Each job gets a small `mvn` of its own, first on the agent's PATH, that runs the real one with a settings file it
 * writes from the sandbox's proxy, and a repository in the job's directory that falls back to `~/.m2/repository` for
 * reading. An agent therefore never writes to the user's own repository.
 */

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** The first `mvn` on `path`, or undefined when Maven is not installed. */
export async function findMaven(path: string): Promise<string | undefined> {
  for (const dir of path.split(delimiter).filter((d) => d !== '')) {
    const file = join(dir, 'mvn');
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  return undefined;
}

/**
 * The wrapper. The proxy's port and login exist only once the agent's command runs, so the settings file is written
 * then. Maven reads the login from the environment itself but wants a literal port. Downloads run one at a time: the
 * proxy asks for the login on each new connection, and Maven fails some of them when several start together.
 */
export function mavenWrapper(mvn: string, dir: string, userRepository: string): string {
  return `#!/bin/sh
# Written by MIND for this job's agents. See services/harness/src/maven.ts.
dir=${quote(dir)}
proxy=
if [ -n "$CLOUDSDK_PROXY_PORT" ]; then
  proxy="<proxies><proxy><id>sandbox</id><protocol>http</protocol><host>127.0.0.1</host><port>$CLOUDSDK_PROXY_PORT</port><username>\\\${env.CLOUDSDK_PROXY_USERNAME}</username><password>\\\${env.CLOUDSDK_PROXY_PASSWORD}</password><nonProxyHosts>localhost|127.0.0.1</nonProxyHosts></proxy></proxies>"
fi
printf '<settings>%s</settings>\\n' "$proxy" > "$dir/settings.xml.$$" && mv "$dir/settings.xml.$$" "$dir/settings.xml"
exec ${quote(mvn)} -s "$dir/settings.xml" "-Dmaven.repo.local=$dir/repository" ${quote(`-Dmaven.repo.local.tail=${userRepository}`)} -Dmaven.artifact.threads=1 -Daether.connector.basic.threads=1 "$@"
`;
}

/** Sets Maven up for a job's agents and returns the variables they need. Nothing when Maven is not installed. */
export async function prepareMaven(jobDir: string, userHome: string, path: string): Promise<Record<string, string>> {
  const mvn = await findMaven(path);
  if (mvn === undefined) return {};
  const dir = join(jobDir, 'maven');
  const bin = join(dir, 'bin');
  const tmp = join(dir, 'tmp');
  await Promise.all([mkdir(bin, { recursive: true }), mkdir(tmp, { recursive: true })]);
  await writeFile(join(bin, 'mvn'), mavenWrapper(mvn, dir, join(userHome, '.m2', 'repository')));
  await chmod(join(bin, 'mvn'), 0o755);
  // Java's own temp directory is outside what the sandbox lets it write, so tests that make temp files would fail.
  return { PATH: `${bin}${delimiter}${path}`, JDK_JAVA_OPTIONS: `"-Djava.io.tmpdir=${tmp}"` };
}

/** The user's Maven settings files, copies included. They can hold publishing passwords and signing passphrases, so no agent reads them. */
export async function mavenSecrets(userHome: string): Promise<string[]> {
  const dir = join(userHome, '.m2');
  return (await readdir(dir).catch(() => [])).filter((f) => f.startsWith('settings')).map((f) => join(dir, f));
}

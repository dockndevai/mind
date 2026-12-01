import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getToolPluginMetadata } from 'openclaw/plugin-sdk/tool-plugin';
import { MIN_OPENCLAW_VERSION, TESTED_OPENCLAW_VERSION } from '@openclaw-mind/contracts';
import entry from '../src/index.js';

interface PackageJson {
  version: string;
  peerDependencies: { openclaw: string };
  devDependencies: { openclaw: string };
  openclaw: { extensions: string[]; compat: { pluginApi: string; minGatewayVersion: string }; build: { openclawVersion: string } };
}
interface Manifest {
  id: string;
  version: string;
  contracts: { tools: string[] };
}

const read = <T>(name: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), 'utf8')) as T;
const pkg = read<PackageJson>('package.json');
const manifest = read<Manifest>('openclaw.plugin.json');

describe('declared OpenClaw range', () => {
  it('comes from packages/contracts/src/versions.ts', () => {
    expect(pkg.openclaw.compat.pluginApi).toBe(`>=${MIN_OPENCLAW_VERSION}`);
    expect(pkg.openclaw.compat.minGatewayVersion).toBe(MIN_OPENCLAW_VERSION);
    expect(pkg.peerDependencies.openclaw).toBe(`>=${MIN_OPENCLAW_VERSION}`);
  });

  it('is built and tested against the version MIND pins', () => {
    expect(pkg.openclaw.build.openclawVersion).toBe(TESTED_OPENCLAW_VERSION);
    expect(pkg.devDependencies.openclaw).toBe(TESTED_OPENCLAW_VERSION);
  });
});

describe('plugin identity', () => {
  it('ships a manifest that matches the entry', () => {
    const meta = getToolPluginMetadata(entry);
    expect(meta?.id).toBe(manifest.id);
    expect(manifest.contracts.tools).toEqual(meta?.tools.map((t) => t.name));
    expect(manifest.version).toBe(pkg.version);
  });

  it('loads the compiled entry', () => {
    expect(pkg.openclaw.extensions).toEqual(['./dist/index.js']);
  });
});

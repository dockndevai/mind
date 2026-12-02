#!/usr/bin/env node
// Bundles the built `mind` CLI and its templates into a folder, the same files `mind setup` installs as
// <MIND home>/runtime. A worker machine needs only this folder, Node, git and the Claude Code CLI: no checkout, no OpenClaw.
// Usage: node scripts/build-worker-runtime.mjs <out dir>      (run `pnpm build` first)
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = process.argv[2];
if (out === undefined) {
  console.error('usage: node scripts/build-worker-runtime.mjs <out dir>');
  process.exit(2);
}
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const { bundleRuntime } = await import(pathToFileURL(join(root, 'apps', 'mind-cli', 'dist', 'runtime.js')).href).catch(() => {
  console.error('run pnpm build first');
  process.exit(2);
});
const files = await bundleRuntime();
await rm(out, { recursive: true, force: true });
for (const [path, text] of files) {
  await mkdir(dirname(join(out, path)), { recursive: true });
  await writeFile(join(out, path), text);
}
console.log(`wrote ${files.size} files to ${out}`);

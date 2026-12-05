# Writing a MIND extension

A MIND extension is an OpenClaw plugin under `extensions/<name>/`. It is a thin adapter: it translates between OpenClaw's plugin interface and MIND logic ([ADR-0004](../adr/0004-business-logic-outside-openclaw.md)). OpenClaw stays unmodified ([ADR-0001](../adr/0001-openclaw-stays-unmodified.md)).

Published extensions are listed in [releasing.md](releasing.md).

Before you write one, classify the capability with the table in [ARCHITECTURE.md](../../ARCHITECTURE.md#choosing-a-delivery-mechanism). Configuration, a skill or an MCP server is lighter than a plugin and is preferred when it fits.

The extensions are `mind-core` (status), `mind-memory` (lessons, decisions, ledger), `mind-agents` (residents, skill proposals, hiring preview), `mind-projects` (project registry and boards), `mind-observability` (cost, who is doing what), `mind-budget` (spend against limits), `mind-learning` (lessons and reflection), `mind-triage` (GitHub issue triage), `mind-schedules` (recurring work), `mind-ops` (system health and the morning report), `mind-graph` (cross-cutting questions over everything MIND knows) and `mind-execution` (jobs). `extensions/mind-core` is the template. It is a real extension (the `mind_status` tool) kept small enough to copy.

## Copy the template

```bash
cp -R extensions/mind-core extensions/mind-<name>
rm -rf extensions/mind-<name>/{dist,node_modules}
```

Then change these, in this order.

1. **`package.json`**: `name` (`@openclaw-mind/mind-<name>`), `description`, `version`. Leave `openclaw.compat`, `openclaw.build`, `peerDependencies.openclaw` and `devDependencies.openclaw` alone. A test in `test/package.test.ts` fails when they drift from `packages/contracts/src/versions.ts`.
2. **`src/index.ts`**: the plugin `id` (use `mind-<name>`), `name`, `description`, `configSchema`, and the tools. Tool names are the stable API. Make them lowercase, specific, and prefixed with `mind_`.
3. **`src/<logic>.ts`**: the logic, pure, with a unit test next to `test/status.test.ts`. The adapter reads files, calls services and hands plain values to the pure module. Replace `src/status.ts` and its test.
4. **`README.md`**: what the tools return.
5. **Regenerate the manifest.** `openclaw.plugin.json` is generated from the `defineToolPlugin` declaration, so never edit it by hand:

   ```bash
   pnpm install
   pnpm --filter @openclaw-mind/mind-<name> plugin:build   # tsc, then `openclaw plugins build`
   pnpm --filter @openclaw-mind/mind-<name> plugin:validate
   ```

   Commit `openclaw.plugin.json` and any change to `package.json` that it makes.
6. **Register it for setup.** Add one row to `MIND_EXTENSIONS` in `apps/mind-cli/src/extensions.ts`:

   ```ts
   { name: 'mind-<name>', path: join(extensionsDir, 'mind-<name>'), configFor: (answers) => ({ /* plugins.entries.mind-<name>.config */ }) },
   ```

   `name` must equal the plugin `id`. `configFor` must satisfy the `configSchema` in `src/index.ts`.
7. **Check it.** `pnpm check`, then `pnpm e2e`. The install test finds every directory under `extensions/`, so a new extension is installed, loaded and uninstalled on a throwaway OpenClaw profile without editing the script.

An extension that calls a service lists it under `devDependencies` as `workspace:*`, like `@openclaw-mind/contracts`. `plugins pack` bundles it into the archive. Config beyond `mindHome` is allowed when the plugin cannot find it itself: `mind-execution` also takes `mindCli`, the built CLI that runs jobs in the background.

## What setup does with an extension

The `mind-extensions` step walks `MIND_EXTENSIONS` and for each row:

| Check | Repair |
|---|---|
| Installed at the version in the extension's `package.json` | `openclaw plugins pack`, then `plugins install npm-pack:<archive> --force --accept-capabilities` |
| Configured with `configFor(answers)` | `config set plugins.entries.<name>.config` |
| Enabled | `plugins enable <name> --accept-capabilities` |
| Loads without errors and registers the tools its manifest declares | Reinstall |

Setup records which extensions it installed in `mind.config.json` (`restore["mind-extensions"]`). `mind uninstall` removes only those. If OpenClaw already has a plugin with the same id that MIND did not install, the step is blocked with the command that removes it.

`mind doctor` runs the same checks, so it fails with the error and a fix when an extension does not load.

Setup passes `--accept-capabilities` because the code comes from the user's own checkout and `mind setup` is the consent. OpenClaw asks for capability consent on any local plugin. A new capability in an extension therefore reaches OpenClaw without a second prompt, so review capability changes in the pull request.

An extension must be built before `mind setup` runs (`install.sh` does this). Setup stops with `run pnpm build` when `dist/index.js` is missing.

## How the extension reaches OpenClaw

OpenClaw copies a directory install wholesale, including pnpm's `node_modules`. `openclaw plugins pack` instead writes an archive of the compiled entry and the manifest with the extension's dependencies (`zod`, `typebox`) bundled in. Installing that archive needs no registry access and no `npm install` at setup time. It needs `esbuild` in the extension's `devDependencies`.

OpenClaw links its own install in as the `openclaw` peer dependency, so the plugin runs against the SDK of the OpenClaw that loads it. The `openclaw` devDependency exists only for type checking and is pinned to the tested version.

## Compatibility

OpenClaw documents its plugin SDK as experimental, so MIND tests every release it supports.

- `MIN_OPENCLAW_VERSION` and `TESTED_OPENCLAW_VERSION` in `packages/contracts/src/versions.ts` are the single declaration. The extension's package metadata must match them.
- `pnpm e2e` installs, loads and removes the extensions on the OpenClaw on your `PATH`.
- `scripts/compat.sh <version-or-tag>` runs that test against another release, installed under a temporary npm prefix. Run it with `beta` before raising the pin, and raise `MIN_OPENCLAW_VERSION`, `TESTED_OPENCLAW_VERSION`, each extension's `openclaw.*` metadata and CI together.

## OpenClaw facts this relies on

Verified against OpenClaw 2026.11.13. Re-check them when you raise the pin.

| Fact | Source |
|---|---|
| A tool-only plugin uses `defineToolPlugin` from `openclaw/plugin-sdk/tool-plugin`; `openclaw plugins build` writes `openclaw.plugin.json` and keeps `openclaw.extensions` pointed at `./dist/index.js`; `plugins validate` and `plugins build --check` catch drift | https://docs.openclaw.ai/plugins/tool-plugins |
| Every plugin needs a manifest; tools are declared in `contracts.tools`; plugin APIs are experimental, so pin and test the hosts you declare | https://docs.openclaw.ai/plugins/building-plugins |
| `openclaw.compat.pluginApi` and `minGatewayVersion` declare the supported host range | https://docs.openclaw.ai/plugins/sdk-setup |
| A local plugin install needs `--force` to run non-interactively and `--accept-capabilities` for capability consent. A plugin whose config is required installs disabled until configured | https://docs.openclaw.ai/cli/plugins/install |
| `plugins uninstall --force` removes settings, record and files and leaves `plugins.entries.<id>.enabled: false`; installing again does not re-enable it | https://docs.openclaw.ai/cli/plugins/uninstall-and-update |
| `plugins inspect <id> --runtime --json` loads the plugin and lists registered tools; `plugins doctor --json` lists `pluginErrors` and exits 1 on a load failure | https://docs.openclaw.ai/cli/plugins/inspect-and-diagnose |
| `plugins pack` bundles dependencies into one archive. It refuses code that reads module-relative files (`new URL(..., import.meta.url)`, `require.resolve`), so a bundled service takes such paths from its caller (found while packing `mind-execution`; observed on 2026.11.13, not in the docs) | https://docs.openclaw.ai/cli/plugins/authoring |

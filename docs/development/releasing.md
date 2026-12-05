# Releasing extensions to ClawHub

MIND publishes the extensions that are useful without MIND. The owner runs the publish. The agents and scripts in this repository only prepare it.

## What gets published

An extension is publishable when a person who has never run `mind setup` can install it, point it at an empty directory and get value. Every extension takes `mindHome` as config, so the test is what the tools do with that directory.

| Extension | Published | Reason |
|---|---|---|
| `mind-memory` | yes | Lessons, decisions and the routing record are self-contained files under `<mindHome>/state`, created on first write. The package bundles `services/memory` and `contracts`, so it needs nothing else. `mind_ledger` reads a file that only MIND's job harness writes, so outside MIND it returns an empty ledger. |
| `mind-core` | no | `mind_status` reads `mind.config.json`, which `mind setup` writes. Without it the tool only reports an error. It stays the in-repo template ([extensions.md](extensions.md)). |
| `mind-agents` | no | Residents, skill proposals and hiring previews work on MIND's roster, skill library and harness. Nothing exists without `mind residents seed` and the harness. |
| `mind-execution` | no | Starts jobs by spawning the `mind` CLI that setup installs in `<MIND home>/runtime`, and answers approvals through MIND's policy service. |
| `mind-projects` | no | The project registry and boards are the harness's job store. |
| `mind-observability` | no | `mind_cost` and `mind_whos_doing_what` read the harness's job and cost records and the watcher's alerts. |
| `mind-budget` | no | `mind_budget` reads the harness's job records and `harness.json` and changes nothing. |
| `mind-schedules` | no | Schedules create MIND jobs and start the `mind` CLI that setup installs, and the watcher fires them. |
| `mind-graph` | no | Reads `state/graph`, which the watcher derives from the harness's job store and MIND's other state files. |
| `mind-ops` | no | Reads `state/ops` and runs the `mind` CLI that setup installs in `<MIND home>/runtime`; the checks ask the local OpenClaw. |

Revisit the list when an extension stops depending on the harness. The list lives in `PUBLISHABLE` in `scripts/release-dry-run.sh`.

## How OpenClaw publishes

OpenClaw 2026.11.13 has no publish command. `openclaw plugins` can `pack`, `validate`, `lint`, `build` and `search` ClawHub, and `install` from it. Publishing is done by the separate `clawhub` CLI (`npm i -g clawhub`):

```bash
clawhub login
clawhub package publish <folder-or-owner/repo[@ref]> --dry-run
clawhub package publish <folder-or-owner/repo[@ref]>
```

ClawHub validates owner scope, package name, version, file limits and source metadata before it creates a release, and keeps the release hidden until its review and verification finish. Publishing needs `openclaw.compat` and `openclaw.build` in `package.json`, which every MIND extension has and a test keeps in step with `packages/contracts/src/versions.ts`.

MIND publishes a folder, not the workspace extension directory. The workspace package lists `@openclaw-mind/*` as `workspace:*` dev dependencies and its `dist` imports them. `openclaw plugins pack` bundles them and the runtime dependencies into one `dist/index.js`, and the dry run unpacks that archive and adds the README, `LICENSE`, `NOTICE` and the registry fields (`repository`, `homepage`, `bugs`, `keywords`) that `pack` drops.

## The dry run

```bash
pnpm install
scripts/release-dry-run.sh            # scratch dir is a new temp dir and is kept
scripts/release-dry-run.sh /tmp/rel   # or name one that does not exist yet
```

For each publishable extension it builds, checks that `openclaw.plugin.json` is current, runs `plugins validate` and `plugins lint`, packs, assembles the publish folder, validates and lints that folder, and prints the archive's size and SHA-256 and the folder's files. It then prints the `clawhub` commands for the owner and runs none of them. It uses `--profile mind-release-dry-run`, never logs in and never uploads.

`plugins lint` prints runtime-compatibility warnings about `new Function` in the bundled zod and typebox. They do not fail the lint and OpenClaw says they do not block installation. They are the cost of bundling those two libraries.

## The owner's publish steps

1. Make sure the source is public and pushed. ClawHub reads source metadata and the `repository` field points at `github.com/dockndevai/mind`, which is private at the time of writing. Check out the commit to release on a clean tree.
2. Bump `version` in the extension's `package.json` and run `pnpm --filter @openclaw-mind/<id> plugin:build` so `openclaw.plugin.json` carries the same version. The dry run fails when they differ. ClawHub will not accept a version twice.
3. `scripts/release-dry-run.sh`. Read its output.
4. `npm i -g clawhub`, then `clawhub login` as `dockndevai`. The dry run renames the published package to `@dockndevai/<id>`, the publisher that account owns; the workspace keeps its `@openclaw-mind` names.
5. Run the printed `clawhub package publish <folder> ... --dry-run`. It passes `--family code-plugin`, `--source-path`, and `--source-repo` with `--source-commit`; clawhub 0.27.0 refuses one of the last two without the other.
6. Run the printed `clawhub package publish <folder>`.
7. Check it. `openclaw plugins search mind-memory`, then install it on a throwaway profile with `openclaw --profile try plugins install @dockndevai/mind-memory`.

## Not verified

The dry run cannot call `clawhub`: it needs a login and was not installed here. The `clawhub` flags above come from OpenClaw's published docs, not from running it. Whether the `@openclaw-mind` scope can be claimed, and whether ClawHub accepts a folder with no git metadata, is for step 5 to tell.

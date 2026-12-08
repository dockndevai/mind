#!/usr/bin/env bash
# Checks prerequisites, builds the CLI and hands over to `mind setup`.
# All real work lives in the CLI (apps/mind-cli), where it is typed and tested.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

die() {
  printf 'mind: %s\n' "$*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin | Linux) ;;
  *) die "MIND runs on macOS and Linux. $(uname -s) is not supported." ;;
esac

command -v git >/dev/null 2>&1 || die "git is not installed. Install it (macOS: xcode-select --install, Debian or Ubuntu: sudo apt-get install git), then run ./install.sh again."

command -v node >/dev/null 2>&1 || die "Node.js is not installed. Install Node >=24.22.1 <25 or >=26.12.1, then run ./install.sh again."
# Keep in step with isSupportedNode in packages/contracts/src/versions.ts.
node -e '
  const v = process.versions.node.split(".").map(Number);
  const atLeast = (a, b, c) => v[0] > a || (v[0] === a && (v[1] > b || (v[1] === b && v[2] >= c)));
  process.exit((v[0] === 24 && atLeast(24, 22, 1)) || atLeast(26, 12, 1) ? 0 : 1);
' || {
  how="install Node 26.12.1 or newer (https://nodejs.org)"
  if [[ -n "${NVM_DIR:-}" && "$(command -v node)" == "$NVM_DIR"/* ]]; then how="run: nvm install 26 && nvm alias default 26"
  elif command -v brew >/dev/null 2>&1 && [[ "$(command -v node)" == "$(brew --prefix)"/* ]]; then how="run: brew upgrade node"
  fi
  die "Node $(node --version) is too old: MIND and OpenClaw need >=24.22.1 <25 or >=26.12.1, for a certificate security fix. To upgrade, $how. Then run ./install.sh again."
}

command -v pnpm >/dev/null 2>&1 || die "pnpm is not installed. Run: corepack enable pnpm"

pnpm install
pnpm build

# Install OpenClaw, or upgrade it when it is older than MIND supports, to the version MIND is tested with.
openclaw_target="$(node --input-type=module -e '
  const { MIN_OPENCLAW_VERSION: min, TESTED_OPENCLAW_VERSION: tested, compareOpenClawVersions, extractOpenClawVersion } = await import("./packages/contracts/dist/versions.js");
  const have = extractOpenClawVersion(process.argv[1] ?? "");
  if (have === null || compareOpenClawVersions(have, min) < 0) console.log(tested);
' "$(openclaw --version 2>/dev/null || true)")"
if [[ -n "$openclaw_target" ]]; then
  printf 'mind: installing OpenClaw %s\n' "$openclaw_target"
  npm install -g "openclaw@$openclaw_target" || die "Could not install OpenClaw. If npm needs permission, run: sudo npm install -g openclaw@$openclaw_target. Then run ./install.sh again."
fi

# A config written by an older OpenClaw can hold keys the new one rejects, and then every openclaw command fails.
# OpenClaw's own doctor moves them to their new names and keeps a backup of the file.
if ! validate_out="$(openclaw config validate 2>&1)" && [[ "$validate_out" != *"Config file not found"* ]]; then
  printf '%s\nmind: OpenClaw config has settings from an older version. Migrating them with: openclaw doctor --non-interactive\n' "$validate_out"
  openclaw doctor --non-interactive || true
  openclaw config validate || die "OpenClaw's config is still invalid. Run: openclaw doctor --fix, then ./install.sh again."
fi

exec node apps/mind-cli/dist/main.js setup "$@"

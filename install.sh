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

command -v node >/dev/null 2>&1 || die "Node.js is not installed. Install Node >=24.16 <25 or >=26.1, then run ./install.sh again."
# Keep in step with isSupportedNode in packages/contracts/src/versions.ts.
node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit((major === 24 && minor >= 16) || major > 26 || (major === 26 && minor >= 1) ? 0 : 1);
' || die "Node $(node --version) is not supported. Install Node >=24.16 <25 or >=26.1, then run ./install.sh again."

command -v pnpm >/dev/null 2>&1 || die "pnpm is not installed. Run: corepack enable pnpm"

pnpm install
pnpm build

exec node apps/mind-cli/dist/main.js setup "$@"

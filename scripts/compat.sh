#!/usr/bin/env bash
# Run the install test against one OpenClaw release, so a new release can be tested before the pin moves (ADR-0005).
#
#   scripts/compat.sh <version-or-dist-tag>     e.g. 2026.11.13, latest, beta
#
# The release is installed under a temporary npm prefix and put first on PATH. The global install and the default
# OpenClaw profile are never touched: the install test itself only uses a throwaway profile.
# Requires `pnpm build` to have been run. Exits 0 when the install test passes.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ $# -eq 1 && -n "$1" ]] || { echo "usage: scripts/compat.sh <openclaw-version-or-dist-tag>" >&2; exit 2; }
SPEC="$1"

PREFIX="$(mktemp -d)"
trap 'rm -rf "$PREFIX"' EXIT

echo "Installing openclaw@$SPEC into $PREFIX"
npm install --global --prefix "$PREFIX" --no-audit --no-fund --loglevel=error "openclaw@$SPEC"
export PATH="$PREFIX/bin:$PATH"

VERSION="$(openclaw --version)"
echo "Testing against: $VERSION ($(command -v openclaw))"
[[ "$(command -v openclaw)" == "$PREFIX/"* ]] || { echo "FAIL: the temporary install is not first on PATH" >&2; exit 1; }

if bash scripts/e2e-install.sh; then
  printf '\nCOMPAT PASS  openclaw@%s  %s\n' "$SPEC" "$VERSION"
else
  printf '\nCOMPAT FAIL  openclaw@%s  %s\n' "$SPEC" "$VERSION" >&2
  exit 1
fi

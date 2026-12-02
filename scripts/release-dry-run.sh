#!/usr/bin/env bash
# Release dry run for the extensions MIND publishes to ClawHub.
# For each one: build, check the generated manifest is current, validate, lint, pack into a scratch directory,
# unpack the archive into a publish folder with README, LICENSE and NOTICE, and re-validate that folder.
# Prints the exact `clawhub` commands the owner would run. Runs none of them: it never logs in, uploads or publishes.
# Usage: scripts/release-dry-run.sh [out-dir]   (out-dir must not exist; default is a new temp dir, kept)
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"

# Extensions that work without the rest of MIND. See docs/development/releasing.md for why this list is short.
PUBLISHABLE=(mind-memory)

OUT="${1:-$(mktemp -d "${TMPDIR:-/tmp}/mind-release.XXXXXX")}"
if [[ $# -gt 0 ]]; then
  [[ ! -e "$OUT" ]] || { printf 'FAIL: %s exists\n' "$OUT" >&2; exit 1; }
  mkdir -p "$OUT"
fi
# A throwaway profile, so no step can touch the real ~/.openclaw state.
OC=(openclaw --profile mind-release-dry-run)

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
step() { printf 'ok   %s\n' "$*"; }

command -v openclaw >/dev/null || fail "openclaw is not on PATH"
COMMIT="$(git rev-parse HEAD)"
[[ -z "$(git status --porcelain)" ]] || printf 'warn working tree is not clean; publish from a clean commit\n'

pnpm build >/dev/null
step "pnpm build"

declare -a COMMANDS=()
for id in "${PUBLISHABLE[@]}"; do
  ext="$ROOT/extensions/$id"
  pkg="$ext/package.json"
  name="$(node -p "require('$pkg').name")"
  version="$(node -p "require('$pkg').version")"
  echo "== $name@$version"

  # Metadata ClawHub and npm readers need.
  node -e '
    const p = require(process.argv[1]), m = require(process.argv[2]);
    const missing = ["name","version","description","license","repository","homepage","keywords"].filter((k) => !p[k] || (Array.isArray(p[k]) && p[k].length === 0));
    if (missing.length) throw new Error("package.json lacks " + missing.join(", "));
    if (p.license !== "Apache-2.0") throw new Error("license is " + p.license);
    if (p.private) throw new Error("package is private");
    if (!p.openclaw?.compat?.pluginApi || !p.openclaw?.compat?.minGatewayVersion || !p.openclaw?.build?.openclawVersion) throw new Error("openclaw.compat and openclaw.build are required for ClawHub");
    if (m.version !== p.version) throw new Error("openclaw.plugin.json version " + m.version + " differs from package.json " + p.version);
  ' "$pkg" "$ext/openclaw.plugin.json" || fail "$id metadata"
  [[ -f "$ext/README.md" ]] || fail "$id has no README.md"
  step "metadata and README"

  (cd "$ext" && "${OC[@]}" plugins build --entry ./dist/index.js --check >/dev/null) || fail "$id: manifest out of date, run pnpm --filter $name plugin:build"
  step "manifest is current"
  (cd "$ext" && "${OC[@]}" plugins validate --entry ./dist/index.js >/dev/null) || fail "$id: validate"
  step "plugins validate"
  # lint exits non-zero on errors. Warnings about runtime code generation come from bundled zod and typebox.
  lint_out="$(cd "$ext" && "${OC[@]}" plugins lint 2>&1)" || { printf '%s\n' "$lint_out" >&2; fail "$id: lint"; }
  step "plugins lint: $(printf '%s\n' "$lint_out" | grep -E '^Inspected' | tail -1)"

  archive="$OUT/$id-$version.tgz"
  (cd "$ext" && "${OC[@]}" plugins pack --out "$archive" --json >"$OUT/$id.pack.json") || fail "$id: pack"
  step "plugins pack: $(node -p "const r=require('$OUT/$id.pack.json');r.bytes+' bytes, sha256 '+r.sha256")"

  # The archive holds the bundled dist, manifest and package.json. ClawHub also wants the README and licence files.
  pub="$OUT/publish/$id"
  mkdir -p "$pub"
  tar xzf "$archive" -C "$pub" --strip-components=1
  cp "$ext/README.md" "$ROOT/LICENSE" "$ROOT/NOTICE" "$pub/"
  # `plugins pack` keeps only the fields it needs to run the plugin. Copy the registry-facing ones back.
  node -e '
    const fs = require("fs"), [src, dst] = process.argv.slice(1);
    const s = JSON.parse(fs.readFileSync(src, "utf8")), d = JSON.parse(fs.readFileSync(dst, "utf8"));
    const out = {};
    for (const [k, v] of Object.entries(d)) { out[k] = v; if (k === "description") for (const f of ["keywords", "homepage", "bugs", "repository"]) out[f] = s[f]; }
    fs.writeFileSync(dst, JSON.stringify(out, null, 2) + "\n");
  ' "$pkg" "$pub/package.json"
  # ClawHub publishes under the owner's publisher handle; the workspace keeps its @openclaw-mind names.
  sed -i.bak "s#@openclaw-mind/$id#@dockndevai/$id#g" "$pub/package.json" "$pub/README.md" && rm -f "$pub"/*.bak
  # A published package must stand alone: no workspace dependency may survive into it.
  if grep -q 'workspace:' "$pub/package.json"; then fail "$id: workspace: dependency in the packed package.json"; fi
  node -e 'const p=require(process.argv[1]);if(p.license!=="Apache-2.0"||!p.repository||!p.keywords?.length)process.exit(1)' "$pub/package.json" || fail "$id: publish package.json lacks licence, repository or keywords"
  (cd "$pub" && "${OC[@]}" plugins validate --root . --entry ./dist/index.js >/dev/null) || fail "$id: validate the publish folder"
  (cd "$pub" && "${OC[@]}" plugins lint --root . >/dev/null 2>&1) || fail "$id: lint the publish folder"
  step "publish folder $pub validates and lints"
  (cd "$pub" && find . -type f | sort | sed 's/^/       /')

  # clawhub requires --source-repo and --source-commit together.
  args="--family code-plugin --source-repo dockndevai/mind --source-commit $COMMIT --source-path extensions/$id"
  COMMANDS+=("clawhub package publish $pub $args --dry-run" "clawhub package publish $pub $args")
done

echo
echo "Nothing was uploaded. Source commit: $COMMIT"
echo "Scratch directory (kept): $OUT"
echo "Owner's publish commands (not run), after \`npm i -g clawhub && clawhub login\`:"
printf '  %s\n' "${COMMANDS[@]}"

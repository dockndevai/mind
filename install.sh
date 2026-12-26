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

# Voice notes stay on this Mac: whisper.cpp transcribes them, so they never depend on a provider key whose credit runs
# out, and ffmpeg turns spoken replies into WhatsApp voice notes. Setup turns transcription on when whisper-cli and the
# model are both here. A failure only warns: voice is optional.
whisper_model_sha256=60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe
install_voice() {
  local dir="${MIND_HOME:-$HOME/mind-home}/models/whisper"
  local model="$dir/ggml-base.bin"
  local missing=()
  command -v whisper-cli >/dev/null 2>&1 || missing+=(whisper-cpp)
  command -v ffmpeg >/dev/null 2>&1 || missing+=(ffmpeg)
  if ((${#missing[@]})); then
    command -v brew >/dev/null 2>&1 || { printf 'mind: Homebrew is not installed, so voice notes will not work on this Mac. Install Homebrew (https://brew.sh), then run ./install.sh again.\n' >&2; return 0; }
    printf 'mind: installing %s for voice notes\n' "${missing[*]}"
    brew install "${missing[@]}" || { printf 'mind: could not install %s. Run: brew install %s, then ./install.sh again.\n' "${missing[*]}" "${missing[*]}" >&2; return 0; }
  fi
  [[ -f "$model" ]] && return 0
  printf 'mind: downloading the Whisper speech model (148 MB) to %s\n' "$model"
  mkdir -p "$dir"
  if curl -fL --progress-bar --retry 3 -o "$model.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin &&
    [[ "$(shasum -a 256 "$model.part" | cut -d' ' -f1)" == "$whisper_model_sha256" ]]; then
    mv "$model.part" "$model"
  else
    rm -f "$model.part"
    printf 'mind: could not download the Whisper model, or it did not match its checksum. Voice notes will not be transcribed on this Mac until ./install.sh runs again.\n' >&2
  fi
}
[[ "$(uname -s)" == Darwin ]] && install_voice

# `mind` runs the CLI of this clone. A `mind` that belongs to something else is left alone.
install_command() {
  local dir file marker='# MIND command, written by install.sh'
  dir="$(npm prefix -g)/bin"
  file="$dir/mind"
  if [[ -e "$file" || -L "$file" ]] && ! grep -qF "$marker" "$file" 2>/dev/null; then
    printf 'mind: %s belongs to another program, so it was left alone. Run MIND with: node %q\n' "$file" "$PWD/apps/mind-cli/dist/main.js" >&2
    return 0
  fi
  if ! { mkdir -p "$dir" && printf '#!/bin/sh\n%s\nexec node %q "$@"\n' "$marker" "$PWD/apps/mind-cli/dist/main.js" >"$file" && chmod +x "$file"; } 2>/dev/null; then
    printf 'mind: could not write %s. Run MIND with: node %q\n' "$file" "$PWD/apps/mind-cli/dist/main.js" >&2
  fi
}
install_command

exec node apps/mind-cli/dist/main.js setup "$@"

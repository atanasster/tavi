#!/usr/bin/env bash
# The owner's profile on Linux arm64. Two places to run it:
#
#   docker  (default) A node:<version>-bookworm container for linux/arm64, limited to the memory and cores of the board
#           class it imitates (BOARD_MEMORY, default 4g; BOARD_CPUS, default 4). The tree is copied in read-only, installed
#           with --frozen-lockfile and built, then scripts/profile-serve.mjs and scripts/serve-loads.mjs run there. A
#           container on Apple silicon is not a board: its reports are labelled docker-arm64 and say so.
#   board   TAVI_BOARD_HOST=<ssh host>: pushes the release tarballs from release/<version>/ (pnpm run build, then
#           node scripts/pack-release.mjs), installs them with install.sh into a throwaway TAVI_HOME on the board, and
#           runs the profiler there against that install with --executable and --client. BOARD_MODEL names the board in
#           the reports (default: the device tree's model, else the host's machine name).
#
# docker is the default even with TAVI_BOARD_HOST set when `docker` is named. Labels are letters, digits, dots and dashes.
# Reports go to $OUT (default reports/tier0) as <label>-<machine>.json and its load listing, serve-loads-<machine>.json
# for the built tree in docker, serve-loads-<label>-<machine>.json for an installed release. Arguments after
# `--` go to scripts/profile-serve.mjs (default: --unit-flags --gc --serve-arg=--profile --serve-arg=device).
#
# --release <folder> (docker) profiles a packed release (node scripts/pack-release.mjs) instead of the built tree: the
# container installs it with install.sh, TAVI_INSTALL_PROFILE and TAVI_PACKS passed through (device installs core
# alone), and profiles that install as board mode does; its load listing is serve-loads-<label>-<machine>.json. In
# board mode it names the release to push (default release/<version>/); board mode passes TAVI_INSTALL_PROFILE and
# TAVI_PACKS through and names its load listing the same way.
# --ledger (docker) runs scripts/capability-ledger.mjs on the built tree instead, its arguments after `--`, and writes
# ledger-<machine>.json.
# Usage: scripts/profile-linux.sh [docker|board] [--label <name>] [--release <folder>] [--ledger] [-- <args>...]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${OUT:-$ROOT/reports/tier0}"
NODE_VERSION="${NODE_VERSION:-24.15.0}"
BOARD_MEMORY="${BOARD_MEMORY:-4g}"
BOARD_CPUS="${BOARD_CPUS:-4}"
MODE="docker"
[[ -n "${TAVI_BOARD_HOST:-}" ]] && MODE="board"
LABEL="profile"
RELEASE=""
LEDGER=0

if [[ $# -gt 0 && ("$1" == "docker" || "$1" == "board") ]]; then MODE="$1"; shift; fi
while [[ $# -gt 0 ]]; do
  case "$1" in
    --label) LABEL="${2:?--label takes a name}"; shift 2 ;;
    --release) RELEASE="$(cd "${2:?--release takes a folder}" && pwd)"; shift 2 ;;
    --ledger) LEDGER=1; shift ;;
    --) shift; break ;;
    *) echo "unknown option: $1 (profiler arguments go after --)" >&2; exit 2 ;;
  esac
done
case "$LABEL" in *[!A-Za-z0-9.-]* | "") echo "--label takes letters, digits, dots and dashes: $LABEL" >&2; exit 2 ;; esac
[[ $LEDGER -eq 1 && -n "$RELEASE" ]] && { echo "--ledger measures the built tree: it takes no --release" >&2; exit 2; }
PROFILE_ARGS=("$@")
[[ ${#PROFILE_ARGS[@]} -eq 0 && $LEDGER -eq 0 ]] && PROFILE_ARGS=(--unit-flags --gc --serve-arg=--profile --serve-arg=device)
mkdir -p "$OUT"

# The profiler's arguments, each quoted for the remote or container shell.
quoted=""
for arg in "${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"}"; do quoted="$quoted $(printf '%q' "$arg")"; done

if [[ "$MODE" == "docker" ]]; then
  MACHINE="docker-arm64"
  IMAGE="tavi-profile-linux:node$NODE_VERSION"
  docker build -q --platform=linux/arm64 -t "$IMAGE" - <<DOCKERFILE >/dev/null
FROM node:$NODE_VERSION-bookworm
RUN npm install -g pnpm@12.16.1 && useradd -m runner && mkdir -p /home/runner/work && chown runner /home/runner/work
USER runner
DOCKERFILE
  if [[ -n "$RELEASE" ]]; then
    # The release, installed as install.sh installs it, with the profiling scripts beside it; nothing is built.
    docker run --rm --platform=linux/arm64 --memory="$BOARD_MEMORY" --cpus="$BOARD_CPUS" -e CI=1 \
      -e TAVI_INSTALL_PROFILE="${TAVI_INSTALL_PROFILE:-}" -e TAVI_PACKS="${TAVI_PACKS:-}" \
      -v "$ROOT/scripts:/scripts:ro" -v "$RELEASE:/release:ro" "$IMAGE" bash -euc "
        exec 3>&1 1>&2
        mkdir -p ~/run/scripts ~/out && cd ~/run
        cp /scripts/profile-serve.mjs /scripts/serve-loads.mjs scripts/ && cp -R /scripts/profile scripts/profile
        TAVI_HOME=\$PWD/home TAVI_BIN_DIR=\$PWD/bin TAVI_SKIP_CHROMIUM=1 TAVI_NO_PATH=1 TAVI_RELEASE_BASE=/release sh /release/install.sh
        APP=\$PWD/home/app/node_modules
        node scripts/profile-serve.mjs --machine $MACHINE --label $LABEL-$MACHINE --out-dir ~/out \
          --executable \$APP/@tavi/cli/dist/executable.mjs --client \$APP/@tavi/client/dist/node.mjs $quoted
        node scripts/serve-loads.mjs --profile device --out ~/out/serve-loads-$LABEL-$MACHINE.json \
          --executable \$APP/@tavi/cli/dist/executable.mjs --client \$APP/@tavi/client/dist/node.mjs
        rm -f ~/out/*.heapsnapshot
        tar -C ~/out -cf - . >&3" | tar -C "$OUT" -xf -
    echo "Reports in $OUT (machine: $MACHINE; the release in $RELEASE, installed in a container on this computer)."
    exit 0
  fi
  if [[ $LEDGER -eq 1 ]]; then
    MEASURE="node scripts/capability-ledger.mjs --machine $MACHINE --out ~/out/ledger-$MACHINE.json $quoted"
  else
    MEASURE="node scripts/profile-serve.mjs --machine $MACHINE --label $LABEL-$MACHINE --out-dir ~/out $quoted
      node scripts/serve-loads.mjs --profile device --out ~/out/serve-loads-$MACHINE.json"
  fi
  # The reports come back as a tar stream on stdout, so no bind mount has to be writable by the container's user;
  # everything else the container prints goes to stderr.
  docker run --rm --platform=linux/arm64 --memory="$BOARD_MEMORY" --cpus="$BOARD_CPUS" -e CI=1 -e COREPACK_ENABLE_STRICT=0 \
    -v "$ROOT:/src:ro" -v "tavi-profile-linux-store:/home/runner/work" "$IMAGE" bash -euc "
      exec 3>&1 1>&2
      mkdir -p ~/work/tavi ~/out && cd ~/work/tavi
      tar -C /src --exclude=node_modules --exclude=.git --exclude='*/dist' --exclude=.turbo --exclude=./reports --exclude=./release -cf - . | tar -xf -
      pnpm install --frozen-lockfile --prefer-offline >/tmp/install.log 2>&1 || { tail -50 /tmp/install.log; exit 1; }
      pnpm run build >/tmp/build.log 2>&1 || { tail -60 /tmp/build.log; exit 1; }
      $MEASURE
      rm -f ~/out/*.heapsnapshot
      tar -C ~/out -cf - . >&3" | tar -C "$OUT" -xf -
  echo "Reports in $OUT (machine: $MACHINE; a container on this computer, not a board)."
  exit 0
fi

: "${TAVI_BOARD_HOST:?board mode needs TAVI_BOARD_HOST=<ssh host>}"
[[ $LEDGER -eq 1 ]] && { echo "--ledger runs in docker mode only" >&2; exit 2; }
VERSION="$(node -p "require('$ROOT/apps/cli/package.json').version")"
RELEASE="${RELEASE:-$ROOT/release/$VERSION}"
[[ -f "$RELEASE/SHA256SUMS" ]] || { echo "no release in $RELEASE: run pnpm run build, then node scripts/pack-release.mjs" >&2; exit 2; }
REMOTE="tavi-profile-$VERSION"
ssh "$TAVI_BOARD_HOST" "rm -rf ~/$REMOTE && mkdir -p ~/$REMOTE/release ~/$REMOTE/scripts/profile ~/$REMOTE/out"
scp -q "$RELEASE"/* "$TAVI_BOARD_HOST:$REMOTE/release/"
scp -q "$ROOT/scripts/profile-serve.mjs" "$ROOT/scripts/serve-loads.mjs" "$TAVI_BOARD_HOST:$REMOTE/scripts/"
scp -q "$ROOT/scripts/profile/"*.mjs "$TAVI_BOARD_HOST:$REMOTE/scripts/profile/"
MACHINE="${BOARD_MODEL:-$(ssh "$TAVI_BOARD_HOST" "tr -d '\\0' </proc/device-tree/model 2>/dev/null || uname -m")}"
MACHINE="$(printf '%s' "$MACHINE" | tr -cs 'A-Za-z0-9.' '-' | sed 's/-*$//' | tr 'A-Z' 'a-z')"
# shellcheck disable=SC2029 # the remote command is built here on purpose
ssh "$TAVI_BOARD_HOST" "set -eu
  cd ~/$REMOTE
  TAVI_INSTALL_PROFILE='${TAVI_INSTALL_PROFILE:-}' TAVI_PACKS='${TAVI_PACKS:-}' TAVI_HOME=\$PWD/home TAVI_BIN_DIR=\$PWD/bin TAVI_SKIP_CHROMIUM=1 TAVI_NO_PATH=1 TAVI_RELEASE_BASE=\$PWD/release sh release/install.sh >/dev/null
  APP=\$PWD/home/app/node_modules
  node scripts/profile-serve.mjs --machine $MACHINE --label $LABEL-$MACHINE --out-dir out \
    --executable \$APP/@tavi/cli/dist/executable.mjs --client \$APP/@tavi/client/dist/node.mjs $quoted
  node scripts/serve-loads.mjs --profile device --out out/serve-loads-$LABEL-$MACHINE.json \
    --executable \$APP/@tavi/cli/dist/executable.mjs --client \$APP/@tavi/client/dist/node.mjs"
scp -q "$TAVI_BOARD_HOST:$REMOTE/out/*.json" "$OUT/"
echo "Reports in $OUT (machine: $MACHINE)."

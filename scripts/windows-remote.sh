#!/usr/bin/env bash
# Mirror this working tree to a Windows machine over SSH and build, test or run commands there.
#
#   scripts/windows-remote.sh sync                 copy the working tree (tracked + untracked, not ignored)
#   scripts/windows-remote.sh test [vitest args]   sync, install, build, then `pnpm test` (or vitest on the args)
#   scripts/windows-remote.sh run <command...>     sync, then run a cmd.exe command in the mirror
#   scripts/windows-remote.sh exec <command...>    run a command in the mirror without syncing
#   scripts/windows-remote.sh console <command...> run a command in the logged-on user's interactive Session 1
#   scripts/windows-remote.sh push <file...>       copy files (a release tarball, say) to <mirror>\.drop
#   scripts/windows-remote.sh shell                interactive shell in the mirror
#
# TAVI_WIN_HOST is the ssh host (default `tavi-win`, an alias in ~/.ssh/config); TAVI_WIN_DIR is the mirror
# (default C:/tavi). The host's login shell must be cmd.exe, OpenSSH for Windows' default: binary stdin
# reaches tar.exe intact through cmd, not through Windows PowerShell.
set -euo pipefail

HOST="${TAVI_WIN_HOST:-tavi-win}"
DIR="${TAVI_WIN_DIR:-C:/tavi}"
WIN_DIR="${DIR//\//\\}"
ROOT="$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)"

remote() { ssh "$HOST" "cd /d \"$WIN_DIR\" && $*"; }

sync() {
  cd "$ROOT"
  ssh "$HOST" "if not exist \"$WIN_DIR\\.windows-remote\" mkdir \"$WIN_DIR\\.windows-remote\""
  local list
  list="$(mktemp)"
  trap 'rm -f "$list"' RETURN
  # Tracked and untracked-but-not-ignored files that exist (a tracked file deleted locally is left out).
  git ls-files -co --exclude-standard -z | while IFS= read -r -d '' f; do
    [[ -f $f ]] && printf '%s\n' "$f"
  done >"$list"
  local count
  count="$(wc -l <"$list" | tr -d ' ')"
  mkdir -p "$ROOT/.cache"
  cp "$list" "$ROOT/.cache/windows-remote-manifest"
  # The manifest rides in the archive; the prune step deletes what the previous sync sent and this one did not.
  COPYFILE_DISABLE=1 tar -czf - --no-mac-metadata -T "$list" \
    -s ',^\.cache/windows-remote-manifest$,.windows-remote/manifest.new,' .cache/windows-remote-manifest |
    ssh "$HOST" "cd /d \"$WIN_DIR\" && tar -xzf - && node scripts\\windows-remote-prune.mjs"
  echo "synced $count files to $HOST:$DIR"
}

cmd="${1:-}"
shift || true
case "$cmd" in
  sync) sync ;;
  test)
    sync
    if (($#)); then
      remote "pnpm install --frozen-lockfile && pnpm run build && pnpm exec vitest run $*"
    else
      remote "pnpm install --frozen-lockfile && pnpm run build && pnpm test"
    fi
    ;;
  run)
    sync
    remote "$*"
    ;;
  exec) remote "$*" ;;
  console)
    (($#)) || { echo "console: pass a command to run in interactive Session 1" >&2; exit 2; }
    id="tavi-console-$$"
    cmdfile="$WIN_DIR\\.windows-remote\\$id.cmd"
    logfile="$WIN_DIR\\.windows-remote\\$id.log"
    rcfile="$WIN_DIR\\.windows-remote\\$id.rc"
    tmp="$(mktemp)"
    trap 'rm -f "$tmp"' EXIT
    {
      printf '@echo off\r\n'
      printf 'cd /d "%s"\r\n' "$WIN_DIR"
      printf 'call %s > "%s" 2>&1\r\n' "$*" "$logfile"
      printf 'echo %%ERRORLEVEL%% > "%s"\r\n' "$rcfile"
    } >"$tmp"
    ssh "$HOST" "if not exist \"$WIN_DIR\\.windows-remote\" mkdir \"$WIN_DIR\\.windows-remote\" & del /q \"$logfile\" \"$rcfile\" 2>nul"
    scp -q "$tmp" "$HOST:$DIR/.windows-remote/$id.cmd"
    ssh "$HOST" "schtasks /Create /F /TN \"$id\" /SC ONCE /ST 00:00 /RL HIGHEST /IT /TR \"cmd.exe /c \\\"$cmdfile\\\"\" >nul && schtasks /Run /TN \"$id\" >nul"
    rc="$(ssh "$HOST" "powershell.exe -NoLogo -NoProfile -NonInteractive -Command \"while (-not (Test-Path '$rcfile')) { Start-Sleep -Milliseconds 500 }; (Get-Content '$rcfile' -Raw).Trim()\"" | tr -d '\r\n')"
    ssh "$HOST" "type \"$logfile\" 2>nul & schtasks /Delete /F /TN \"$id\" >nul 2>&1 & del /q \"$cmdfile\" \"$logfile\" \"$rcfile\" 2>nul"
    exit "${rc:-1}"
    ;;
  push)
    (($#)) || { echo "push: name at least one file" >&2; exit 2; }
    ssh "$HOST" "if not exist \"$WIN_DIR\\.drop\" mkdir \"$WIN_DIR\\.drop\""
    scp "$@" "$HOST:$DIR/.drop/"
    ;;
  shell) ssh -t "$HOST" "cd /d \"$WIN_DIR\" && cmd" ;;
  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac

#!/bin/sh
# Installs a prebuilt Tavi from a GitHub Release, for people who are not
# building it from source:
#
#   curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh
#
# It takes the release's archive for this system (macOS and Linux with glibc, or
# WSL2, on x64 and arm64): Tavi with the full profile and a Node.js of its own, so
# nothing has to be there before. It is checked against the release's
# SHA256SUMS and unpacked into one private tree ($TAVI_HOME/app, its Node.js in
# $TAVI_HOME/node), and `tavi` is linked into $TAVI_BIN_DIR. Running it again installs the newer release in
# place, with the packs installed before; your data directory is not touched.
#
# With npm instead, on your own Node.js 24.15.0 or later: when you ask for it
# (TAVI_USE_NODE=1), where the release has no archive for the system, and over an
# install made that way. The release's packs.json says what each capability pack
# is made of; the packs chosen, with every pack they need, are installed and
# nothing else, each package checked before it is, and none looked up on the npm
# registry by a @tavi name. Packs chosen with the settings below are installed
# the same way, with the archive's Node.js and npm. No package's install script
# runs. `tavi plugins install <pack>` and `tavi plugins remove <pack>` change the
# packs of an install this made, by the same steps.
#
# Settings, from the environment:
#   TAVI_INSTALL_PROFILE  device (Tavi's core alone) or full (every pack; the default)
#   TAVI_PACKS            a comma-separated list of packs to add, such as pdf,telegram; core is always installed
#   TAVI_VERSION          a release such as 0.1.0 (default: the latest)
#   TAVI_HOME             where the app is kept (default: ~/.tavi)
#   TAVI_BIN_DIR          where `tavi` is linked (default: ~/.local/bin)
#   TAVI_NO_PATH          1 leaves PATH alone; else a line for $TAVI_BIN_DIR is added to your shell's file, where PATH lacks it
#   TAVI_NO_START         1 does not start Tavi at the end of a first install; without a terminal it never is
#   TAVI_USE_NODE         1 installs with npm on your own Node.js; 0 takes the archive, over an install made with npm too
#   TAVI_SKIP_CHROMIUM    1 skips the browser tools' Chromium, and with npm Playwright too (implied when the browser pack is not installed)
#   TAVI_RELEASE_BASE     a URL or local folder to install from instead of GitHub
#   TAVI_ROLLBACK         1 goes back to the install before the last one ($TAVI_HOME/app.old), downloading nothing
#
# The packs: TAVI_INSTALL_PROFILE's, else on an upgrade the ones
# $TAVI_HOME/app/.tavi-install.json lists (an install from before that file is
# counted as full), else on a fresh install the full profile, or core alone
# when TAVI_PACKS is set; then TAVI_PACKS's are added. TAVI_PROFILE, the
# device preset `tavi serve` reads, does not choose packs.
set -euf

NODE_FLOOR="24.15.0"
REPOSITORY="atanasster/tavi"

say() { printf 'tavi: %s\n' "$*"; }
fail() {
  printf 'tavi: %s\n' "$*" >&2
  exit 1
}

case "$(uname -s)" in
Darwin | Linux) ;;
MINGW* | MSYS* | CYGWIN*)
  fail "on Windows, run this in PowerShell instead: irm https://github.com/$REPOSITORY/releases/latest/download/install.ps1 | iex"
  ;;
*) fail "this installer runs on macOS, Linux or WSL2" ;;
esac

# Why the Node.js here cannot run Tavi: nothing when it can, at the version every package's engines field asks for.
node_wanting() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js $NODE_FLOOR or later is needed"
  elif ! command -v npm >/dev/null 2>&1; then
    echo "npm is needed (it comes with Node.js)"
  else
    node_version="$(node -p 'process.versions.node' 2>/dev/null)" || node_version="here"
    node -e '
      const [a, b] = process.argv.slice(1).map((v) => v.split(".").map(Number));
      const difference = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      process.exit(difference >= 0 ? 0 : 1);
    ' "$node_version" "$NODE_FLOOR" 2>/dev/null || echo "Node.js $node_version is too old: Tavi needs $NODE_FLOOR or later"
  fi
}

# The system an archive is for, as its file name says it; nothing where no archive runs: another processor, a Linux
# without glibc (Alpine), and a 32-bit system on a 64-bit kernel (Raspberry Pi OS has one), whose uname says arm64.
archive_target() {
  case "$(uname -s) $(uname -m)" in
  "Darwin arm64") echo darwin-arm64 ;;
  "Darwin x86_64")
    # A shell under Rosetta says x86_64 on Apple silicon.
    if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then echo darwin-arm64; else echo darwin-x64; fi
    ;;
  "Linux x86_64" | "Linux aarch64")
    [ "$(getconf LONG_BIT 2>/dev/null)" = 64 ] && getconf GNU_LIBC_VERSION >/dev/null 2>&1 || return 0
    if [ "$(uname -m)" = x86_64 ]; then echo linux-x64; else echo linux-arm64; fi
    ;;
  esac
}

# The command that adds what the sandbox of Tavi's commands lacks on this Linux, from its own packages; nothing where
# it lacks nothing, and the packages' names alone where no package manager known here is found.
sandbox_command() {
  [ "$(uname -s)" = Linux ] || return 0
  lacks=""
  command -v bwrap >/dev/null 2>&1 || lacks="$lacks bubblewrap"
  command -v socat >/dev/null 2>&1 || lacks="$lacks socat"
  command -v rg >/dev/null 2>&1 || lacks="$lacks ripgrep"
  [ -n "$lacks" ] || return 0
  if [ "$(id -u)" = 0 ]; then as=""; elif command -v sudo >/dev/null 2>&1; then as="sudo "; else as="as root: "; fi
  if command -v apt-get >/dev/null 2>&1; then
    echo "${as}apt-get update && ${as#as root: }apt-get install -y$lacks"
  elif command -v dnf >/dev/null 2>&1; then
    echo "${as}dnf install -y$lacks"
  elif command -v pacman >/dev/null 2>&1; then
    echo "${as}pacman -S --needed --noconfirm$lacks"
  elif command -v zypper >/dev/null 2>&1; then
    echo "${as}zypper --non-interactive install$lacks"
  elif command -v apk >/dev/null 2>&1; then
    echo "${as}apk add$lacks"
  else
    echo "packages:$lacks"
  fi
}
# Asks whether to run `$1`, the command above, and runs it after a yes. Without it Tavi starts all the same.
add_sandbox() {
  case "$1" in "as root: "* | "packages:"*)
    say "Tavi's commands run in a sandbox, which needs more from this system ($1)"
    return 0
    ;;
  esac
  printf '%s' "Tavi's commands run in a sandbox, which needs a few of this system's own packages. Run this now?
  $1
[Y/n] " >/dev/tty
  read -r answer </dev/tty || answer=n
  case "$answer" in
  "" | [yY]*)
    if ! sh -c "$1" </dev/tty; then
      say "that did not work; Tavi runs no commands until it does: $1"
    elif [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then
      # Ubuntu, from 24.04 on.
      say "this system asks for one more step before Tavi runs commands: $tavi sandbox setup --apply"
    fi
    ;;
  *) say "Tavi runs no commands until then: $1" ;;
  esac
}

# A Raspberry Pi has no room for the browser unless its person says so.
raspberry_pi() { grep -qi "raspberry pi" /proc/device-tree/model 2>/dev/null; }

version="${TAVI_VERSION:-}"
version="${version#v}"
if [ -n "${TAVI_RELEASE_BASE:-}" ]; then
  base="$TAVI_RELEASE_BASE"
elif [ -n "$version" ]; then
  base="https://github.com/$REPOSITORY/releases/download/v$version"
else
  base="https://github.com/$REPOSITORY/releases/latest/download"
fi
home="${TAVI_HOME:-$HOME/.tavi}"
bin="${TAVI_BIN_DIR:-$HOME/.local/bin}"
marker=".tavi-install.json"

# One install into a home at a time: a second would remove the first one's trees. The lock holds the installer's
# process id, so a lock whose installer is gone (killed outright, or a machine that went down) is taken over.
mkdir -p "$home"
lock="$home/.install.lock"
if ! mkdir "$lock" 2>/dev/null; then
  holder="$(cat "$lock/pid" 2>/dev/null || true)"
  case "$holder" in
  "" | *[!0-9]*) fail "another install into $home is running (if none is, remove $lock)" ;;
  esac
  kill -0 "$holder" 2>/dev/null && fail "another install into $home is running (if none is, remove $lock)"
  # Moved aside in one step, then checked: of two runs that saw the same dead holder only one moves its lock, and a lock
  # a live run made meanwhile is put back rather than removed.
  aside="$lock.stale-$$"
  mv "$lock" "$aside" 2>/dev/null || fail "another install into $home is running (if none is, remove $lock)"
  if [ "$(cat "$aside/pid" 2>/dev/null || true)" != "$holder" ]; then
    mv "$aside" "$lock" 2>/dev/null || true
    fail "another install into $home is running (if none is, remove $lock)"
  fi
  say "an install that stopped left its lock; taking it over"
  rm -rf "$aside"
  mkdir "$lock" 2>/dev/null || fail "another install into $home is running (if none is, remove $lock)"
fi
echo "$$" >"$lock/pid"
# What a stopped run leaves goes with it, however it stops (Ctrl-C, a closed terminal or SSH session, a reader that
# went away, kill): the npm it started, app.new unless it is complete (its marker written, which the next run's
# recovery then finishes), the download folder and the lock.
work=""
staging=""
child=""
cleanup() {
  if [ -n "$child" ]; then
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  if [ -n "$staging" ] && [ -d "$staging" ] && [ ! -f "$staging/$marker" ]; then rm -rf "$staging"; fi
  if [ -n "$work" ]; then rm -rf "$work"; fi
  rm -rf "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT PIPE TERM

# An install stopped between its two renames (app → app.old, app.new → app) leaves no app. The new tree is complete
# once its marker is written, the last thing an install does in it: then it is finished, else the one before is back.
if [ ! -e "$home/node" ] && [ -d "$home/node.old" ]; then mv "$home/node.old" "$home/node"; fi
if [ ! -e "$home/app" ]; then
  if [ -f "$home/app.new/$marker" ]; then
    say "finishing an install that stopped while swapping in the new one"
    mv "$home/app.new" "$home/app"
    rm -rf "$home/app.old"
  elif [ -d "$home/app.old" ]; then
    say "an install stopped while swapping in the new one: the one before it is back"
    mv "$home/app.old" "$home/app"
    rm -rf "$home/app.new"
  fi
fi

# `tavi` in $bin starts whichever app is in place, an archive's or one installed with npm, so neither going back nor a
# change of packs has to link it again. An archive's Node.js is beside the app, not in it: a service's file names that
# Node.js, and it is still there after either.
link_command() {
  cat >"$home/tavi.tmp" <<'LAUNCHER'
#!/bin/sh
# Starts the Tavi beside it: on the Node.js its archive came with, else on yours. Written by Tavi's install.sh.
self="$0"
while [ -h "$self" ]; do
  link="$(readlink "$self")"
  case "$link" in
  /*) self="$link" ;;
  *) self="$(dirname "$self")/$link" ;;
  esac
done
home="$(CDPATH="" cd "$(dirname "$self")" && pwd -P)"
if [ -x "$home/node/bin/node" ]; then exec "$home/node/bin/node" "$home/app/node_modules/@tavi/cli/dist/executable.mjs" "$@"; fi
exec "$home/app/node_modules/.bin/tavi" "$@"
LAUNCHER
  chmod 755 "$home/tavi.tmp"
  mv "$home/tavi.tmp" "$home/tavi"
  mkdir -p "$bin"
  # A shell reads its file in any folder.
  bin="$(CDPATH="" cd "$bin" && pwd)"
  # The same folder has it already, and a link there would be to itself.
  if [ "$(CDPATH="" cd "$bin" && pwd -P)" != "$(CDPATH="" cd "$home" && pwd -P)" ]; then ln -sf "$home/tavi" "$bin/tavi"; fi
}

# Has a new terminal find `tavi`: one line at the end of the file that this account's shell reads, unless PATH has $bin
# already. It is said before it is done; `tavi uninstall` takes the line out again.
add_path() {
  case ":$PATH:" in *":$bin:"*) return 0 ;; esac
  by_hand="add $bin to your PATH"
  case "${TAVI_NO_PATH:-}" in
  "" | 0 | false) ;;
  *)
    say "your PATH is left as it is (TAVI_NO_PATH); run $bin/tavi, or $by_hand"
    return 0
    ;;
  esac
  case "$bin" in
  *[\"\$\`\\:]*)
    say "$by_hand"
    return 0
    ;;
  "$HOME"/*) shown="\$HOME/${bin#"$HOME"/}" ;;
  *) shown="$bin" ;;
  esac
  mark="# added by Tavi's installer"
  line="case \":\$PATH:\" in *\":$shown:\"*) ;; *) export PATH=\"$shown:\$PATH\" ;; esac $mark"
  case "${SHELL:-}" in
  */zsh) file="${ZDOTDIR:-$HOME}/.zshrc" ;;
  */fish)
    file="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/tavi.fish"
    line="contains \"$shown\" \$PATH; or set -gx PATH \"$shown\" \$PATH $mark"
    ;;
  */bash)
    file="$HOME/.bashrc"
    # Terminal opens login shells, which read the first of these that is there.
    if [ "$(uname -s)" = Darwin ]; then
      file="$HOME/.bash_profile"
      for profile in .profile .bash_login .bash_profile; do
        if [ -f "$HOME/$profile" ]; then file="$HOME/$profile"; fi
      done
    fi
    ;;
  *) file="$HOME/.profile" ;;
  esac
  if grep -qxF -- "$line" "$file" 2>/dev/null; then
    say "\`tavi\` is on the PATH of a new terminal ($file)"
    return 0
  fi
  say "adding $bin to your PATH in $file, for new terminals (TAVI_NO_PATH=1 leaves PATH alone)"
  # After a last line that has no end of its own.
  if ! { mkdir -p "$(dirname "$file")" && { [ -z "$(tail -c 1 "$file" 2>/dev/null)" ] || echo >>"$file"; } && printf '%s\n' "$line" >>"$file"; } 2>/dev/null; then
    say "$file could not be written: $by_hand"
  fi
}

# Back to the install before the last (TAVI_ROLLBACK=1): app.old and app trade places, so running it again goes
# forward. The newer release's CLI is not needed, in case it is the one that does not start. A database it migrated
# goes back with a restore of the copy it kept (OPERATIONS.md, "Going back to the release before").
case "${TAVI_ROLLBACK:-}" in
"" | 0 | false) ;;
*)
  # A complete tree: its marker written, or an install from before packs (0.5.0 and earlier wrote none) with its CLI.
  [ -f "$home/app.old/$marker" ] || [ -f "$home/app.old/node_modules/@tavi/cli/package.json" ] ||
    fail "there is no earlier install in $home/app.old to go back to"
  rm -rf "$home/app.new"
  mv "$home/app" "$home/app.new"
  mv "$home/app.old" "$home/app"
  mv "$home/app.new" "$home/app.old"
  link_command
  say "back to $("$bin/tavi" --version 2>/dev/null || echo "the install before") in $home/app; restart tavi serve"
  exit 0
  ;;
esac

# A URL is downloaded; anything else is a local folder (a release packed with scripts/pack-release.mjs).
# With a third argument, on a terminal, how far a long download is.
fetch() {
  case "$base" in
  http://* | https://*)
    if command -v curl >/dev/null 2>&1; then
      quiet="-sS"
      if [ -n "${3:-}" ] && [ -t 2 ]; then quiet="--progress-bar"; fi
      curl -fL "$quiet" --retry 3 -o "$2" "$base/$1" || fail "could not download $base/$1"
    elif command -v wget >/dev/null 2>&1; then
      wget -q -O "$2" "$base/$1" || fail "could not download $base/$1"
    else
      fail "curl or wget is needed to download the release"
    fi
    ;;
  *) cp "$base/$1" "$2" 2>/dev/null || fail "$base/$1 is not there" ;;
  esac
}

# Checks the files in $work against a list of `<sha256>  <file>` lines.
check_sums() {
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$work" && sha256sum -c --quiet "$1")
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$work" && shasum -a 256 -c --quiet "$1")
  else
    fail "sha256sum or shasum is needed to check the download"
  fi
}

# Beside the app: an archive is too large for a /tmp kept in memory. The lock makes it this run's alone.
work="$home/.install.download"
rm -rf "$work"
mkdir "$work"

say "downloading the release from $base"
fetch SHA256SUMS "$work/SHA256SUMS"
listed="$(awk '{ print $2 }' "$work/SHA256SUMS")"
for name in $listed; do
  case "$name" in
  */* | .*) fail "the release's SHA256SUMS names an unexpected file: $name" ;;
  esac
done
grep '  packs\.json$' "$work/SHA256SUMS" >"$work/manifest.sha256" ||
  fail "the release at $base has no packs.json: it is older than pack selection, so install it with its own installer, $base/install.sh"
fetch packs.json "$work/packs.json"
check_sums manifest.sha256 || fail "the release's packs.json does not match SHA256SUMS; nothing was installed"

# The archive for this system, unless the npm on the computer is to do it.
target="$(archive_target)"
archive=""
if [ -n "$target" ]; then archive="$(printf '%s\n' "$listed" | grep -- "-$target\.tar\.gz$" || true)"; fi
no_archive="this release has no archive for $(uname -s) on $(uname -m)"
case "${TAVI_USE_NODE:-}" in
"")
  if [ -n "$archive" ] && [ -d "$home/app" ] && [ ! -d "$home/node" ] && [ -z "$(node_wanting)" ]; then
    say "installing with npm on your Node.js, as before (TAVI_USE_NODE=0 changes to a Node.js of Tavi's own)"
    archive=""
  fi
  ;;
0 | false) [ -n "$archive" ] || fail "$no_archive" ;;
*)
  archive=""
  no_archive=""
  ;;
esac

# Built beside the current app, then swapped in: a failed install leaves the one before it working.
staging="$home/app.new"
rm -rf "$staging"
if [ -n "$archive" ]; then
  grep "  $archive\$" "$work/SHA256SUMS" >"$work/archive.sha256" || fail "the release's SHA256SUMS does not list $archive"
  say "downloading $archive (Tavi with its own Node.js)"
  fetch "$archive" "$work/$archive" progress
  check_sums archive.sha256 || fail "$archive does not match SHA256SUMS; nothing was installed"
  say "unpacking it"
  mkdir -p "$staging"
  tar -xzof "$work/$archive" -C "$staging" || fail "$archive could not be unpacked; the Tavi installed before, if any, is unchanged"
  rm -f "$work/$archive"
  # First on PATH from here on: this script's own Node.js, and npm's.
  PATH="$staging/node/bin:$PATH"
  export PATH
  node --version >/dev/null 2>"$work/node.log" ||
    fail "the Node.js in $archive does not run here ($(tail -n 1 "$work/node.log")); with Node.js $NODE_FLOOR or later installed, TAVI_USE_NODE=1 uses that one"
else
  wanting="$(node_wanting)"
  [ -z "$wanting" ] || fail "$wanting (https://nodejs.org)${no_archive:+; $no_archive}"
fi

# Which packs: the profile and packs asked for, else the ones installed before, else the full profile; with every
# pack they need, less those that do not run here. Writes packs.txt (their ids), packages.sha256 (their tarballs,
# with the digest packs.json and SHA256SUMS agree on), external.txt (their third-party packages, `name@range`),
# dependencies.json (both, as the app's package.json names them: a package by its tarball in ../cache, a third-party
# one by its range), playwright.txt (the browser's Playwright range) and the marker.
# shellcheck disable=SC2016 # JavaScript, not the shell's
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const [work, previous, hadApp, releaseBase] = process.argv.slice(1);
  const note = (message) => console.log(`tavi: ${message}`);
  const stop = (message) => {
    console.error(`tavi: ${message}`);
    process.exit(1);
  };
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(work, "packs.json"), "utf8"));
  } catch {
    stop("the release'"'"'s packs.json could not be read; nothing was installed");
  }
  if (manifest?.schema !== 1 || !Array.isArray(manifest.packs) || typeof manifest.profiles !== "object")
    stop("the release'"'"'s packs.json is not one this installer reads (schema 1); nothing was installed");
  const byId = new Map(manifest.packs.map((pack) => [pack.id, pack]));
  if (!byId.has("core")) stop("the release'"'"'s packs.json has no core pack; nothing was installed");
  const ids = [...byId.keys()];
  const words = (value) => (value ?? "").split(",").map((word) => word.trim()).filter((word) => word !== "");
  if ((process.env.TAVI_PROFILE ?? "").trim() !== "")
    note("TAVI_PROFILE is the runtime'"'"'s setting and does not choose packs; TAVI_INSTALL_PROFILE does");
  const profile = (process.env.TAVI_INSTALL_PROFILE ?? "").trim();
  const asked = words(process.env.TAVI_PACKS);
  const profiles = Object.keys(manifest.profiles);
  if (profile !== "" && !profiles.includes(profile))
    stop(`TAVI_INSTALL_PROFILE=${profile} is no profile; the profiles are: ${profiles.join(", ")}`);
  const unknown = asked.filter((id) => !byId.has(id));
  if (unknown.length > 0) stop(`TAVI_PACKS names no pack ${unknown.join(", ")}; the packs are: ${ids.join(", ")}`);
  // The packs to start from; TAVI_PACKS adds to them.
  let base;
  if (profile !== "") base = manifest.profiles[profile];
  else if (fs.existsSync(previous)) {
    let before;
    try {
      before = JSON.parse(fs.readFileSync(previous, "utf8")).packs;
    } catch {}
    if (Array.isArray(before) && before.every((id) => typeof id === "string")) {
      const gone = before.filter((id) => !byId.has(id));
      if (gone.length > 0) note(`no longer in this release, so left out: ${gone.join(", ")}`);
      base = before.filter((id) => byId.has(id));
      note("keeping the packs installed before (TAVI_PACKS adds to them; TAVI_INSTALL_PROFILE starts again from a profile)");
    } else if (asked.length > 0) {
      // The packs asked for repair it: core and those, as on a fresh install with TAVI_PACKS.
      note(`${previous} could not be read: installing core and TAVI_PACKS'"'"'s packs, which repairs it`);
      base = [];
    } else stop(`${previous} could not be read; set TAVI_INSTALL_PROFILE (${profiles.join(" or ")}) or TAVI_PACKS to choose the packs`);
  } else if (hadApp === "1") {
    note("the install before kept every pack: so does this one");
    base = manifest.profiles.full;
  } else base = asked.length > 0 ? [] : manifest.profiles.full;
  const chosen = [...base, ...asked];

  // Core and every pack one of `ids` needs, then less the packs that do not run here and those needing one of them.
  const runsHere = (pack) => pack.platforms == null || pack.platforms.includes(process.platform);
  const withNeeds = (ids, leftOut) => {
    const wanted = new Set(["core", ...ids]);
    for (const id of wanted) for (const need of byId.get(id).needs ?? []) wanted.add(need);
    const kept = new Set();
    for (const pack of manifest.packs.filter((pack) => wanted.has(pack.id)))
      if (runsHere(pack)) kept.add(pack.id);
      else leftOut(`${pack.id} runs only on ${pack.platforms.join(", ")}: left out`);
    for (let dropped = true; dropped; ) {
      dropped = false;
      for (const id of kept) {
        const missing = (byId.get(id).needs ?? []).filter((need) => !kept.has(need));
        if (missing.length === 0) continue;
        kept.delete(id);
        dropped = true;
        leftOut(`${id} needs ${missing.join(", ")}, which does not run here: left out`);
      }
    }
    return kept;
  };
  const kept = withNeeds(chosen, note);
  if (!kept.has("core")) stop(`Tavi'"'"'s core does not run on ${process.platform}`);
  const packs = manifest.packs.filter((pack) => kept.has(pack.id));

  const sums = new Map(
    fs.readFileSync(path.join(work, "SHA256SUMS"), "utf8").split("\n").filter((line) => line.trim() !== "")
      .map((line) => line.trim().split(/\s+\*?/))
      .map(([digest, file]) => [file, digest]),
  );
  const tarballs = new Map();
  const names = new Map();
  const external = new Map();
  let playwright = "";
  for (const pack of packs) {
    for (const entry of pack.packages) {
      if (typeof entry.file !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/.test(entry.file))
        stop(`the release'"'"'s packs.json names an unexpected file: ${entry.file}`);
      if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256))
        stop(`the release'"'"'s packs.json has no digest for ${entry.file}`);
      if (sums.get(entry.file) !== entry.sha256)
        stop(`packs.json and SHA256SUMS disagree about ${entry.file}; nothing was installed`);
      if (typeof entry.name !== "string" || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(entry.name))
        stop(`the release'"'"'s packs.json names an unexpected package: ${entry.name}`);
      tarballs.set(entry.file, entry.sha256);
      names.set(entry.name, entry.sha256);
    }
    for (const { name, range } of pack.external) {
      // Each becomes one `name@range` argument of npm: never an option, never more than a package and its range.
      if (typeof name !== "string" || !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
        stop(`the release'"'"'s packs.json names an unexpected package: ${name}`);
      if (typeof range !== "string" || !/^[0-9A-Za-z.^~<>=|*+][0-9A-Za-z.^~<>=|*+ -]*$/.test(range))
        stop(`the release'"'"'s packs.json names an unexpected range for ${name}: ${range}`);
      // Playwright is the browser tools'"'"' engine, added after the install and never a reason for it to fail.
      if (name === "playwright") playwright = range;
      else external.set(name, range);
    }
  }
  const lines = (entries) => entries.map((entry) => `${entry}\n`).join("");
  fs.writeFileSync(path.join(work, "packs.txt"), lines(packs.map((pack) => pack.id)));
  fs.writeFileSync(path.join(work, "packages.sha256"), lines([...tarballs].map(([file, digest]) => `${digest}  ${file}`)));
  fs.writeFileSync(path.join(work, "external.txt"), lines([...external].map(([name, range]) => `${name}@${range}`)));
  const dependencies = Object.fromEntries(
    [...[...names].map(([name, digest]) => [name, `file:../cache/${digest}.tgz`]), ...external].sort(([a], [b]) => a.localeCompare(b)),
  );
  fs.writeFileSync(path.join(work, "dependencies.json"), JSON.stringify(dependencies));
  fs.writeFileSync(path.join(work, "playwright.txt"), playwright);
  const installed = { schema: 1, version: manifest.version, releaseBase, packs: packs.map((pack) => pack.id) };
  // Whether these are the packs an archive has: the full profile'"'"'s.
  const full = withNeeds(manifest.profiles.full, () => {});
  if (full.size === kept.size && [...full].every((id) => kept.has(id))) fs.writeFileSync(path.join(work, "as-archived"), "");
  fs.writeFileSync(path.join(work, "marker.json"), `${JSON.stringify(installed, null, 2)}\n`);
  note(`packs: ${packs.map((pack) => pack.id).join(", ")}`);
' "$work" "$home/app/$marker" "$([ -d "$home/app" ] && echo 1 || echo 0)" "$base" || exit 1

# The release's packs.json and SHA256SUMS are kept for a later `tavi plugins install`.
cache="$home/cache"
mkdir -p "$cache"
for name in SHA256SUMS packs.json; do
  cp "$work/$name" "$cache/$name.tmp"
  mv "$cache/$name.tmp" "$cache/$name"
done

# In the background and waited for, so a signal reaches the trap while npm runs, and the trap stops npm too.
npm_install() {
  (cd "$staging" && npm_config_update_notifier=false exec npm install --no-audit --no-fund --ignore-scripts --loglevel=error "$@") &
  child=$!
  npm_status=0
  wait "$child" || npm_status=$?
  child=""
  return "$npm_status"
}

if [ -n "$archive" ] && [ -f "$work/as-archived" ]; then
  say "every pack chosen is in the archive"
else
  # Only the chosen packs' packages are downloaded, and each is checked before anything is installed.
  tarballs="$(awk '{ print $2 }' "$work/packages.sha256")"
  for name in $tarballs; do fetch "$name" "$work/$name"; done
  check_sums packages.sha256 || fail "a downloaded package does not match SHA256SUMS; nothing was installed"

  # The release's lockfile (scripts/pack-release.mjs): npm's resolution of every pack's third-party packages when the
  # release was made. Installed from, every install of this release gets those versions, whenever it runs; a release
  # packed without one is installed as before, at the newest versions packs.json's ranges take.
  lockfile=""
  if grep '  tavi-lock\.json$' "$work/SHA256SUMS" >"$work/lock.sha256"; then
    fetch tavi-lock.json "$work/tavi-lock.json"
    check_sums lock.sha256 || fail "the release's tavi-lock.json does not match SHA256SUMS; nothing was installed"
    lockfile="$work/tavi-lock.json"
  fi

  # Kept in $home/cache by digest, where the app installs them from: its package.json names them there, so a later
  # `tavi plugins install` or `remove` (which npm-installs in a copy of the app) finds every one, and installs a pack
  # offline from the cache.
  # Always the file just verified: one already there may be partial or altered, and npm would install it unchecked.
  while read -r digest name; do
    cp "$work/$name" "$cache/$digest.tgz.tmp"
    mv "$cache/$digest.tgz.tmp" "$cache/$digest.tgz"
  done <"$work/packages.sha256"
  # An archive's Node.js stays; its packages make room for the packs chosen.
  rm -rf "$staging/node_modules" "$staging/package.json" "$staging/package-lock.json"
  mkdir -p "$staging"
  say "installing (npm install; this takes a minute or two)"
  if [ -n "$lockfile" ]; then
    # The chosen packs' packages and third-party packages named in package.json, the lockfile beside it: npm keeps the
    # versions it names and leaves out what no chosen pack needs.
    # shellcheck disable=SC2016 # JavaScript, not the shell's
    node -e '
      const fs = require("node:fs");
      const [dependencies, out] = process.argv.slice(1);
      const app = { name: "tavi-app", private: true, version: "0.0.0", dependencies: JSON.parse(fs.readFileSync(dependencies, "utf8")) };
      fs.writeFileSync(out, `${JSON.stringify(app, null, 2)}\n`);
    ' "$work/dependencies.json" "$staging/package.json" || fail "the app's package.json could not be written; nothing was installed"
    cp "$lockfile" "$staging/package-lock.json"
    if ! npm_install; then
      rm -rf "$staging"
      fail "npm install failed; the Tavi installed before, if any, is unchanged"
    fi
  else
    printf '{ "name": "tavi-app", "private": true, "version": "0.0.0" }\n' >"$staging/package.json"
    # Every package of the chosen packs is named, not just the CLI: a pack's first-party package (such as home sensors')
    # is only a development dependency of the CLI, so npm would not pull it in. Then each pack's third-party packages
    # (such as plugin authoring's bundler, an optional peer npm leaves out), at the range packs.json names; one per line,
    # read into the arguments so a range with a space stays one word.
    set --
    while read -r digest _; do set -- "$@" "$cache/$digest.tgz"; done <"$work/packages.sha256"
    while IFS= read -r package; do
      [ -n "$package" ] && set -- "$@" "$package"
    done <"$work/external.txt"
    if ! npm_install "$@"; then
      rm -rf "$staging"
      fail "npm install failed; the Tavi installed before, if any, is unchanged"
    fi
  fi
  if [ ! -x "$staging/node_modules/.bin/tavi" ]; then
    rm -rf "$staging"
    fail "the installed packages have no tavi command; the Tavi installed before, if any, is unchanged"
  fi
fi

# Whether the browser is downloaded with the install: where TAVI_PACKS asks for it, or an install before this one has
# one, whose newer Playwright wants a newer. Any other install leaves it to the first chat that opens a page.
browser_now() {
  case ",${TAVI_PACKS:-}," in *[\ ,]browser[\ ,]*) return 0 ;; esac
  [ -d "$home/app" ] || return 1
  if [ "$(uname -s)" = Darwin ]; then browsers="$HOME/Library/Caches/ms-playwright"; else browsers="${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"; fi
  [ -n "$(find "${PLAYWRIGHT_BROWSERS_PATH:-$browsers}" -maxdepth 1 -name 'chromium-*' 2>/dev/null)" ]
}

# The browser tools: Playwright at the version the browser pack names, beside the CLI, and its Chromium. Neither is
# ever a reason for the install to fail.
if grep -qx browser "$work/packs.txt"; then
  wanted="$(cat "$work/playwright.txt")"
  # An archive has its Playwright already, and its Node.js is on no PATH.
  if [ -n "$archive" ] && [ -d "$staging/node_modules/playwright" ]; then
    chromium_later="$home/node/bin/node $home/app/node_modules/playwright/cli.js install chromium"
    browser_later="$chromium_later"
  else
    npm="npm"
    npx="npx"
    if [ -n "$archive" ]; then
      npm="PATH=$home/node/bin:\$PATH npm"
      npx="PATH=$home/node/bin:\$PATH npx"
    fi
    chromium_later="cd $home/app && $npx playwright install chromium"
    browser_later="cd $home/app && $npm install --ignore-scripts playwright@${wanted:-<version>} && $npx playwright install chromium"
  fi
  if raspberry_pi; then
    chromium_when="on a Raspberry Pi no chat downloads it"
  else
    chromium_when="the first chat that opens a page downloads it, unless TAVI_BROWSER_DOWNLOAD=0 is set for tavi serve"
  fi
  case "${TAVI_SKIP_CHROMIUM:-}" in
  "" | 0 | false)
    if [ -d "$staging/node_modules/playwright" ] || { [ -n "$wanted" ] && npm_install "playwright@$wanted"; }; then
      if browser_now; then
        say "downloading Chromium for the browser tools"
        node "$staging/node_modules/playwright/cli.js" install chromium >"$work/chromium.log" 2>&1 ||
          say "Chromium could not be downloaded now ($(grep -v -e '^[[:space:]]*$' -e '^[[:space:]]*at ' "$work/chromium.log" | tail -n 1)); $chromium_when; by hand: $chromium_later"
      elif raspberry_pi; then
        say "chats have no browser on a Raspberry Pi; to add it (about 300 MB): $chromium_later"
      else
        say "the browser (about 300 MB) is downloaded when a chat first opens a page"
      fi
    else
      say "Playwright could not be installed now; the browser tools stay off until: $browser_later"
    fi
    ;;
  *)
    if [ -d "$staging/node_modules/playwright" ]; then
      say "Chromium is not downloaded now (TAVI_SKIP_CHROMIUM); $chromium_when; by hand: $chromium_later"
    else
      say "browser tools skipped (TAVI_SKIP_CHROMIUM); later: $browser_later"
    fi
    ;;
  esac
fi

# Binaries for another operating system go: npm installs every platform's, and on a small device they are much of the
# install. The Windows sandbox's engine (@microsoft/mxc-sdk, which the sandbox runtime loads only on Windows) keeps its
# code but not its 117 MB of executables, and node-pty keeps only this platform's prebuilt addons. Only these two
# packages' own folders are touched.
platform="$(node -p 'process.platform')"
find "$staging/node_modules" -type d -path '*/node_modules/@microsoft/mxc-sdk/bin' -prune -exec rm -rf {} + 2>/dev/null || true
find "$staging/node_modules" -type d -path '*/node_modules/node-pty/prebuilds/*' -prune ! -name "$platform-*" -exec rm -rf {} + 2>/dev/null || true

# The marker last, whole or not at all: it is what makes app.new complete. Everything is on disk before the swap:
# app.new's files, its folders deepest first, then the home holding it, flushed by Node on this filesystem alone. Never
# `sync`, which flushes every mounted filesystem and which one stuck mount holds forever. A flush that fails, or is
# still going after 120 s, is said and the install goes on.
cp "$work/marker.json" "$staging/$marker.tmp"
mv "$staging/$marker.tmp" "$staging/$marker"
# shellcheck disable=SC2016 # JavaScript, not the shell's
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const flush = (target, folder) => {
    let fd;
    try {
      fd = fs.openSync(target, "r");
      fs.fsyncSync(fd);
    } catch (error) {
      // Some filesystems cannot fsync a folder.
      if (!folder) throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const target = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(target);
      else if (entry.isFile()) flush(target, false);
    }
    flush(folder, true);
  };
  const [staging, home] = process.argv.slice(1);
  walk(staging);
  flush(home, true);
' "$staging" "$home" >"$work/flush.log" 2>&1 &
flush_pid=$!
waited=0
while kill -0 "$flush_pid" 2>/dev/null && [ "$waited" -lt 120 ]; do
  sleep 1
  waited=$((waited + 1))
done
if kill -0 "$flush_pid" 2>/dev/null; then
  say "writing the new install to disk has taken over 120 s; going on without waiting for it"
elif ! wait "$flush_pid"; then
  say "the new install could not be flushed to disk ($(tail -n 1 "$work/flush.log")); going on"
fi
# The install before is kept as app.old, one generation, for `tavi plugins install --rollback` or TAVI_ROLLBACK=1.
# Node.js first: an app runs on a newer one, and a run stopped here leaves both in place.
moved=""
if [ -d "$staging/node" ]; then
  rm -rf "$home/node.old"
  if [ -d "$home/node" ]; then mv "$home/node" "$home/node.old"; fi
  mv "$staging/node" "$home/node"
elif [ -d "$home/node" ]; then moved=1; fi
upgrade=""
rm -rf "$home/app.old"
if [ -d "$home/app" ]; then
  upgrade=1
  mv "$home/app" "$home/app.old"
fi
mv "$staging" "$home/app"
rm -rf "$home/node.old"
if [ -n "$moved" ]; then
  rm -rf "$home/node"
  say "Tavi's own Node.js is gone: if Tavi runs as a service, write its file again (tavi service unit), which names it"
fi
# The cached packages neither the app nor the one before it installs from (an earlier release's) go.
find "$cache" -type f -name '*.tgz' | while IFS= read -r cached; do
  digest="$(basename "$cached" .tgz)"
  grep -q "$digest" "$home/app/package.json" "$home/app.old/package.json" 2>/dev/null || rm -f "$cached"
done

link_command

say "installed $("$bin/tavi" --version 2>/dev/null || echo tavi) in $home/app"
add_path
# This terminal keeps the PATH it was opened with.
case ":$PATH:" in *":$bin:"*) tavi=tavi ;; *) tavi="$bin/tavi" ;; esac

# A first install ends with Tavi running and its page open, where somebody is there to see it and the page came with it.
next=start
grep -qx web-ui "$work/packs.txt" || next=setup
case "${TAVI_NO_START:-}" in "" | 0 | false) ;; *) upgrade=1 ;; esac
sandbox="$(sandbox_command)"
if [ -n "$upgrade" ] || [ "$next" != start ] || ! [ -t 1 ] || ! (: </dev/tty) 2>/dev/null; then
  if [ -n "$sandbox" ]; then say "Tavi's commands run in a sandbox, which needs: $sandbox"; fi
  say "next: $tavi $next"
  exit 0
fi
# The install is done: its lock goes first, and what is asked is answered on the terminal, not from the pipe this came by.
cleanup
trap - EXIT HUP INT PIPE TERM
if [ -n "$sandbox" ]; then add_sandbox "$sandbox"; fi
"$bin/tavi" start </dev/tty || say "to start it: $tavi start"

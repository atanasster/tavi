# Tavi on Windows

Tavi runs **natively on Windows 11** with a one-line PowerShell installer, a
private named-pipe owner, and Microsoft's **MXC BaseContainer** OS sandbox — no
WSL2 or Ubuntu required. **WSL2** remains supported as a fallback for older
Windows builds, Windows Server, headless services, or brokered credential
injection.

## Native Windows 11 (recommended)

### Requirements

- **Windows 11** 24H2 (build `26100.9278`+), 25H2 (`26200.9278`+), or 26H2
  (`26300.9550`+), x64 or ARM64. Windows Server is not supported natively.
- **Node.js**: none. The release's archive brings its own. Only an install with
  npm (`TAVI_USE_NODE=1`) needs Node.js `>= 24.15.0`, which `install.ps1` then
  offers to install with `winget install OpenJS.NodeJS.24`.
- **Microsoft Visual C++ 2015–2022 Redistributable** (`vcruntime140.dll`),
  needed by native addons (`winget install Microsoft.VCRedist.2015+.x64` or
  `.arm64`). `install.ps1` and `tavi doctor` check for it.
- An **interactive desktop session** (Session 1+): Windows restricts
  BaseContainer creation in Session 0 (non-interactive services and SSH
  sessions).

### Quick install (`install.ps1`)

Open PowerShell and run:

```powershell
irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

`install.ps1` verifies the release's archive for your processor against
`SHA256SUMS` using `Get-FileHash`, unpacks it into `%LOCALAPPDATA%\Programs\tavi\app`
(with npm, it verifies `packs.json`, `tavi-lock.json` and every tarball, and
installs with `--ignore-scripts`), writes `%LOCALAPPDATA%\Programs\tavi\bin\tavi.cmd`
(never a `.ps1` shim, so stock PowerShell execution policy does not block it),
and adds `bin` to your user `PATH` when no `PATH` has it yet (`TAVI_NO_PATH=1` leaves it alone).
To update, stop Tavi and run it again: Windows cannot replace a program that is
running, so it stops with a message while Tavi runs.

Environment variables mirror `install.sh`:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `TAVI_INSTALL_PROFILE` | `full` | `full` (all packs) or `device` (`core` only; on Windows `core` brings the MXC sandbox, `@tavi/sandbox-windows`, with it) |
| `TAVI_PACKS` | — | Comma-separated packs to add (`pdf,telegram`) |
| `TAVI_VERSION` | latest | Release version (e.g. `0.5.0`) |
| `TAVI_HOME` | `%LOCALAPPDATA%\Programs\tavi` | Install root (`app`, `app.old`, `node`, `cache`) |
| `TAVI_BIN_DIR` | `$TAVI_HOME\bin` | Where `tavi.cmd` is written |
| `TAVI_USE_NODE` | — | `1` installs with npm on your own Node.js; `0` takes the archive, over an install made with npm too |
| `TAVI_SKIP_CHROMIUM` | `0` | `1` never downloads the browser tools' Chromium with the install (by default only an upgrade that has one, or `TAVI_PACKS` naming `browser`, does), and with npm skips Playwright too; `TAVI_BROWSER_DOWNLOAD=0` for `tavi serve` keeps the first chat that opens a page from downloading it |
| `TAVI_RELEASE_BASE` | GitHub Releases | Custom URL or local release folder |
| `TAVI_ROLLBACK` | `0` | `1` swaps back to `app.old`, downloading nothing |
| `TAVI_NO_PROMPT` | `0` | `1` disables interactive `winget` prompts |
| `TAVI_NO_PATH` | `0` | `1` leaves your user `PATH` unchanged |
| `TAVI_NO_START` | `0` | `1` does not end a first install with `tavi start` |

A first install ends with Tavi running and its page open in your browser, where
you choose a model; `tavi start` opens it again. In a new terminal, check the
sandbox:

```powershell
tavi sandbox check
```

`tavi chat` is the same Tavi in the terminal. The data directory is
`%LOCALAPPDATA%\tavi` unless `--data-dir` or `TAVI_DATA_DIR` names another.
Manage capability packs after install with `tavi plugins available`,
`tavi plugins install <pack>`, and `tavi plugins remove <pack>`.

### Building from source

```powershell
winget install Microsoft.VCRedist.2015+.x64   # .arm64 on Windows on Arm
corepack enable   # from an administrator PowerShell if Node.js is in Program Files
git clone https://github.com/atanasster/tavi.git
cd tavi
pnpm install
pnpm run build
$taviCli = "$PWD\scripts\tavi.mjs"
function tavi { node $taviCli @args }
```

Add the two `tavi` lines to your `$PROFILE` to keep the command in new windows.

### How native Windows works

- **Owner & IPC:** `tavi serve` listens on a private named pipe with a DACL
  allowing only your SID, `SYSTEM`, and `Administrators`, and explicitly
  denying `NT AUTHORITY\NETWORK` (`(D;;GA;;;NU)`). Clients verify the pipe's
  owner before sending the auth cookie (proven against a second Windows account
  in CI).
- **Private files:** The data directory, SQLite database, cookie, credentials
  and policy file are enforced by NTFS ACLs. If an ACL is too broad, Tavi
  refuses to start and prints the exact `icacls` command to fix it.
- **Credential key:** Keep the encryption key in Windows Credential Manager
  with `tavi credentials key --to-keychain` ([CONFIGURATION](CONFIGURATION.md)).
- **OS sandbox (MXC BaseContainer):** Shell commands (`sandbox.run`), local MCP
  stdio servers, plugin workers, `plugins.validate`, and PDF/video children run
  inside Microsoft's MXC BaseContainer (`@microsoft/mxc-sdk` via
  `@tavi/sandbox-windows`, installed only on `win32`). `tavi sandbox check`
  probes BaseContainer live and verifies MXC telemetry consent remains off
  (`undetermined`).
- **PowerShell shell & fail-closed approvals:** Shell lines in `sandbox.run`
  run through `pwsh.exe` if installed, else Windows PowerShell 5.1, with
  `-NoLogo -NoProfile -NonInteractive` and UTF-8 output encoding. A fail-closed
  PowerShell reader produces `pwsh:` approval subjects (never matching bash
  allow rules), flags obfuscation/metacharacters as opaque (`once` only), and
  hard-refuses `-EncodedCommand` (in every prefix spelling).
- **Process cleanup:** Children Tavi starts are bound to a Windows Job Object
  (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), so nothing outlives Tavi.
- **Browser:** Relies on Chromium's own sandbox (as on macOS). DNS resolves
  only through Tavi's proxy, Windows integrated authentication is never offered
  to a site, and `file://` URLs naming network/UNC shares are refused
  ([BROWSER](BROWSER.md)).

### Starting at logon (Task Scheduler)

`tavi setup service` and **Start Tavi with my computer** makes a Task
Scheduler task that starts `tavi serve` when you log on, in your interactive
desktop session (never elevated, no console window, restarts on error exit),
and starts it. The file it is made from is kept in
`%LOCALAPPDATA%\tavi-service`; the same command removes the task. To review the
task first, or give `tavi serve` flags of your own, make it by hand:

```powershell
tavi service unit --kind task --out dev.tavi.serve.xml
schtasks /Create /TN dev.tavi.serve /XML dev.tavi.serve.xml
```

See [CLI](CLI.md#windows-a-logon-task) and
[Keep Tavi running](use-cases/get-started/keep-tavi-running.md).

### Known limits on native Windows

1. **OS floor & Windows Server:** Requires Windows 11 24H2 (`26100.9278`+),
   25H2 (`26200.9278`+), or 26H2 (`26300.9550`+). Older builds and Windows
   Server fail `tavi sandbox check` and stay fail-closed (use WSL2).
2. **Interactive session only (no Session 0):** MXC BaseContainer and Tavi's
   named-pipe DACL require an interactive desktop logon session (Session 1+).
   Non-interactive Windows Services and SSH sessions land in Session 0, where
   `tavi sandbox check` refuses with an explicit Session 0 message, and
   `sandbox.run` is refused before anything runs. Use the
   logon task (`--kind task`) rather than a Windows Service. Over SSH the
   owner's pipe is also out of reach: it denies network logons, which every
   OpenSSH logon is, so `tavi serve` started there warns at start that no
   client in that session can connect (each gets `EPERM`, and says why), and
   it stops when the SSH session ends. Start it on the desktop or at logon,
   or run Tavi in WSL2 on a headless SSH server.
3. **No brokered credential injection (TLS inspection):** MXC BaseContainer
   does not support TLS-terminating credential injection yet. Commands or MCP
   servers that require brokered credential masks are refused with a clear
   message pointing to WSL2.
4. **No per-filename write-only denies:** BaseContainer enforces path-level
   `readwritePaths`, `readonlyPaths`, and `deniedPaths`. Tavi's SDK wrapper
   keeps `.git/config` read-only and materializes missing `.git/hooks` denies;
   write-only filename globs (such as `.vscode`) are logged as policy warnings.
5. **No cgroup memory/CPU hard caps:** Resource caps rely on Job Objects and
   per-run timeouts; memory/CPU limits are advisory as on macOS.
6. **No boards on a cable:** `tavi device plug` is refused. The door takes the
   boards that come over the network ([CLI.md](CLI.md#tavi-door)).

---

## WSL2 (fallback)

Use **WSL2** if you are on Windows 10, an older Windows 11 build, Windows
Server, need a headless service outside Session 1, or need brokered credential
injection (TLS inspection).

Install WSL2 and a Linux distribution from an administrator PowerShell, then
install Tavi inside the distribution as on Linux ([README](../README.md#quick-install)):

```powershell
wsl --install
```

- Inside the distribution install `bubblewrap`, `socat` and `ripgrep` for the
  sandbox, then run `tavi sandbox check`. The installer brings Node.js.
- Keep the data directory on the Linux filesystem (`~/.local/share/tavi`).
  Every command that opens it refuses one on a Windows drive under `/mnt` (or
  any other 9p mount).
- Windows drives under `/mnt` (or wherever `/etc/wsl.conf` mounts them) and WSL
  interop (`/run/WSL`) are closed to sandboxed commands. Attach a folder there
  to work in it.
- WSL stops a distribution soon after its last terminal closes; `tavi doctor`,
  `tavi service unit` and `tavi onboard` say which `.wslconfig` settings keep
  it running.
- WSL1 cannot run the sandbox: move the distribution to WSL2 with
  `wsl --set-version <distro> 2`.

[SANDBOX](SANDBOX.md#wsl2) has the details.

### Tested on

The `windows` CI job builds, lints and type-checks Tavi on Windows x64 and runs
the gating two-user `tavi serve` security proof and Windows unit tests. The
`windows-arm` job builds, type-checks, and probes MXC BaseContainer on Windows
11 on Arm. Tests that need POSIX are listed in `POSIX_ONLY`
(`packages/test-support/src/posix-only.ts`).

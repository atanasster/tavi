# Install Tavi and put it on your PATH

Get Tavi from its repository, build it, and make `tavi` a command you can run from any folder. About ten minutes, most of it the build.

> **Uses:** the prebuilt installer (`install.sh` / `install.ps1`) or repository build (`pnpm`) · the `tavi` command · the sandbox check (`tavi sandbox check`)
> **Before you start:** macOS, Linux, Windows 11, or WSL2 (see [Tavi on Windows](../../WINDOWS.md)) · Node.js 24.15.0 or later ([nodejs.org](https://nodejs.org)), Git and pnpm (`corepack enable`) if building from source

## 1. Clone and build

Tavi runs from a clone of its repository. Clone it, install its packages and build it (on WSL2, from your Linux home folder, `cd ~`, not from a Windows drive under `/mnt`):

```bash
git clone https://github.com/atanasster/tavi.git
cd tavi
pnpm install
pnpm run build
```

When the build is done, `node scripts/tavi.mjs --version` prints the version and the commit your checkout is at.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/01-clone-and-build-dark.svg">
  <img src="../../assets/use-cases/get-started/install/01-clone-and-build.svg" alt="The version Tavi prints: tavi, its version number and the commit, in brackets">
</picture>

## 2. Put tavi on your PATH

From the repository's folder, add an alias to your shell's startup file, then open a new terminal. On macOS, whose shell is zsh:

```bash
echo "alias tavi=\"node $(pwd)/scripts/tavi.mjs\"" >> ~/.zshrc
```

On Linux and WSL2, whose shell is usually bash:

```bash
echo "alias tavi=\"node $(pwd)/scripts/tavi.mjs\"" >> ~/.bashrc
```

On Windows 11 in PowerShell, add a function to your `$PROFILE` (create it first if needed with `New-Item -Force -Path $PROFILE`):

```powershell
Add-Content $PROFILE "function tavi { node `"$((Get-Location).Path)\scripts\tavi.mjs`" @args }"
```

`tavi` now works from any folder: `tavi onboard status` lists what is left to set up, and on a new install that is everything, the model first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/02-put-tavi-on-your-path-dark.svg">
  <img src="../../assets/use-cases/get-started/install/02-put-tavi-on-your-path.svg" alt="tavi onboard status on a new install: every step open, and the model is not set up yet: run tavi onboard">
</picture>

## 3. Check the sandbox

Run `tavi sandbox check`. Shell commands, local MCP servers and PDF processing run in a sandbox, and this checks it works on this computer. On macOS it is built in, and every check says **ok**.

**On Linux** the sandbox needs bubblewrap, socat and ripgrep from your package manager. `tavi sandbox check` names what is missing, and `tavi sandbox setup` prints the one-time root step some distributions need. Tavi keeps its data in `~/.local/share/tavi` on Linux, and in `~/Library/Application Support/tavi` on macOS.

**On Windows 11** (24H2 build 26100.9278+, 25H2 26200.9278+, or 26H2 26300.9550+), the sandbox uses Microsoft's MXC BaseContainer in your interactive desktop session. Run `tavi sandbox check` from a normal PowerShell or Command Prompt window (not an SSH session). Tavi keeps its data in `%LOCALAPPDATA%\tavi`.

**On WSL2** it is the Linux sandbox, with the same packages. Your Windows drives under `/mnt` are closed to it; [the sandbox page](../../SANDBOX.md#wsl2) says what else differs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/03-check-the-sandbox-dark.svg">
  <img src="../../assets/use-cases/get-started/install/03-check-the-sandbox.svg" alt="tavi sandbox check: the full sandbox, seatbelt on macOS, and six checks that each say ok">
</picture>

## 4. Start Tavi and open the chat

Run `tavi serve` in one terminal and leave it running: it is the owner, the background process every other command talks to. In a second terminal run `tavi chat`. With no model yet it offers to set one up: press Enter to run `tavi onboard`.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/04-start-tavi-and-open-the-chat-dark.svg">
  <img src="../../assets/use-cases/get-started/install/04-start-tavi-and-open-the-chat.svg" alt="tavi chat with no model set up: Run tavi onboard now (about 2 minutes)? Y/n">
</picture>

## A prebuilt release instead

To skip the build, install a release with its installer. It needs no Node.js, pnpm or Git: the release brings its own Node.js.

On macOS, Linux or WSL2:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh
```

On Windows 11 (PowerShell):

```powershell
irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

It installs every pack into `~/.tavi/app` (`%LOCALAPPDATA%\Programs\tavi\app` on Windows) and puts `tavi` on your PATH (`~/.local/bin/tavi` or `%LOCALAPPDATA%\Programs\tavi\bin\tavi.cmd`) in every new terminal. The first install then starts Tavi and opens its page. On a small device, set `TAVI_INSTALL_PROFILE=device` for Tavi's core alone, and add the packs you need with `TAVI_PACKS`, such as `TAVI_PACKS=pdf,telegram`; each comes with the packs it needs. Running it again updates every pack it installed and keeps the same packs: `TAVI_PACKS` adds to them, and `TAVI_INSTALL_PROFILE` starts again from a profile. The [README](../../../README.md#quick-install) lists its other settings.

## What Tavi will and won't do

Nothing is installed outside the folder you cloned and your shell's startup file: there is no global package and no `sudo`. Before `tavi serve`, `tavi chat`, `tavi ui`, `tavi onboard` and `tavi setup`, `scripts/tavi.mjs` rebuilds whatever changed in your checkout since the last build (`TAVI_NO_REBUILD=1` skips that check). Tavi's data stays in its own data directory on this computer.

## Related

- [Connect your first model, OpenAI-compatible or Anthropic](first-model.md)
- [Have your first conversation in the terminal](first-chat.md)
- Reference: [README.md](../../../README.md#quick-install), [OPERATIONS.md](../../OPERATIONS.md#the-data-directory), [SANDBOX.md](../../SANDBOX.md)

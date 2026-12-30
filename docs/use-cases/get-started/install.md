# Install Tavi with one command

One line in a terminal puts Tavi on your computer, starts it and opens its page. A few minutes, most of it the download.

> **Uses:** the installer (`install.sh` / `install.ps1`) · `tavi start` · the sandbox check (`tavi sandbox check`)
> **Before you start:** macOS, Linux (a Raspberry Pi with a 64-bit system too), Windows 11, or WSL2 · about 1 GB of free disk, and 1.5 GB more for the browser if chats are to open web pages · Tavi brings its own Node.js; on Linux, commands also need bubblewrap, socat and ripgrep (step 3)

## 1. Run the installer

On macOS, Linux or WSL2, in a terminal:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh
```

On Windows 11, in PowerShell:

```powershell
irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

It checks what it downloads, keeps everything in one folder (`~/.tavi`, or `%LOCALAPPDATA%\Programs\tavi` on Windows) and says which file it adds a line to so that new terminals find `tavi`. It needs no administrator, except on a Windows without Microsoft's Visual C++ Redistributable, which it offers to install. In a new terminal, `tavi` alone says where to begin.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/01-run-the-installer-dark.svg">
  <img src="../../assets/use-cases/get-started/install/01-run-the-installer.svg" alt="What tavi alone prints: tavi start, tavi chat, tavi doctor and tavi help, one line each">
</picture>

## 2. Open the page

The installer ends by starting Tavi. It asks whether Tavi is to start by itself whenever you log in (Enter says yes: reminders and your home's devices need it running), then opens the page in your browser, already signed in. The page first asks who will use Tavi here: you alone, or your household, with an account for each person. Then it asks which model Tavi thinks with. [Connect your first model](first-model.md) goes through the choices.

`tavi start` opens the page again, whenever you want it. On a computer with no browser of its own, such as a server or a Raspberry Pi, it prints a link instead.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/02-open-the-page-dark.webp">
  <img src="../../assets/use-cases/get-started/install/02-open-the-page.webp" alt="Welcome in the browser: who will use Tavi here, just me or my household, above Continue">
</picture>

## 3. Check the sandbox

Run `tavi sandbox check`. Shell commands, local MCP servers and PDF processing run in a sandbox, and this checks it works on this computer. On macOS it is built in, and every check says **ok**.

**On Linux** the sandbox needs bubblewrap, socat and ripgrep. The installer asks before it adds them with your package manager. `tavi sandbox check` names what is missing, and `tavi sandbox setup` prints the one-time root step some distributions need.

**On Windows 11** (24H2 build 26100.9278+, 25H2 26200.9278+, or 26H2 26300.9550+), the sandbox uses Microsoft's MXC BaseContainer in your interactive desktop session. Run `tavi sandbox check` from a normal PowerShell or Command Prompt window (not an SSH session).

**On WSL2** it is the Linux sandbox, with the same packages. Your Windows drives under `/mnt` are closed to it; [the sandbox page](../../SANDBOX.md#wsl2) says what else differs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/03-check-the-sandbox-dark.svg">
  <img src="../../assets/use-cases/get-started/install/03-check-the-sandbox.svg" alt="tavi sandbox check: the full sandbox, seatbelt on macOS, and six checks that each say ok">
</picture>

## 4. Talk to it in the terminal, if you like

In any terminal, `tavi chat` is the same Tavi: the same chats, memory and settings. With no model yet it offers to set one up here: press Enter to run `tavi onboard`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/install/04-talk-to-it-in-the-terminal-if-you-like-dark.svg">
  <img src="../../assets/use-cases/get-started/install/04-talk-to-it-in-the-terminal-if-you-like.svg" alt="tavi chat with no model set up: Run tavi onboard now (about 2 minutes)? Y/n">
</picture>

## Stop, update or remove it

- `tavi stop` stops Tavi until you log in again, and `tavi stop --no-login` for good.
- To update: `tavi stop`, the installer's command again, then `tavi start`. Your data is not touched, and [Upgrade Tavi and its shipped instructions](../run-and-maintain/upgrade.md) says how to go back.
- `tavi uninstall` removes the program and keeps your data. `tavi uninstall --delete-data` deletes that too.

A small device can have Tavi's core alone ([Install only what a device needs](../run-and-maintain/install-only-what-a-device-needs.md)), and [the installer's settings](../../OPERATIONS.md#the-installer) are all listed in one place. To work on Tavi itself, [build it from source](../../../CONTRIBUTING.md#set-up).

## What Tavi will and won't do

It keeps to your own account: no `sudo`, and nothing outside its folder but the `tavi` command, that one line in your shell's file (on Windows, one entry in your `PATH`), the file that starts it when you log in and, once a chat opens a web page, a browser of about 300 MB in your account's cache folder. `tavi uninstall` removes them all. Your data stays on this computer, in a folder of its own: `~/Library/Application Support/tavi` on macOS, `~/.local/share/tavi` on Linux, `%LOCALAPPDATA%\tavi` on Windows.

## Related

- [Connect your first model, OpenAI-compatible or Anthropic](first-model.md)
- [Have your first conversation in the terminal](first-chat.md)
- [Keep Tavi running in the background](keep-tavi-running.md)
- Reference: [README.md](../../../README.md#quick-install), [OPERATIONS.md](../../OPERATIONS.md#the-data-directory), [WINDOWS.md](../../WINDOWS.md), [SANDBOX.md](../../SANDBOX.md)

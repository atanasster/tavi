# Install only what a device needs

Put Tavi's core alone on a small device, then add the packs it needs, such as PDF reading, take out the ones it no longer needs, and go back if a change went wrong. About ten minutes.

> **Uses:** the prebuilt installer (`TAVI_INSTALL_PROFILE=device`) · the packs (`tavi plugins available`, `tavi plugins install <pack>`, `tavi plugins remove <pack>`) · going back (`tavi plugins install --rollback`)
> **Before you start:** macOS, Linux, Windows 11, or WSL2 with Node.js 24.15.0 or later and npm · a network connection for the first install (a later pack can come from a release folder, offline) · Tavi not yet installed with the prebuilt installer, or installed by it before ([Install Tavi](../get-started/install.md#a-prebuilt-release-instead))

## 1. Install the core alone

Run the installer with the device profile, which installs Tavi's core and nothing else:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | TAVI_INSTALL_PROFILE=device sh
```

On Windows 11 (PowerShell):

```powershell
$env:TAVI_INSTALL_PROFILE='device'; irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

It puts Tavi in `~/.tavi/app` (`%LOCALAPPDATA%\Programs\tavi\app` on Windows) and puts `tavi` on your PATH (`~/.local/bin/tavi` or `%LOCALAPPDATA%\Programs\tavi\bin\tavi.cmd`). The chat, reminders, memory, schedules and the web search are there; the browser, the PDF and video engines, the channels and the interfaces are not. `tavi plugins show tavi.pdf` says the PDF engine is not installed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/01-install-the-core-alone-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/01-install-the-core-alone.svg" alt="tavi plugins show tavi.pdf on a core-only install: kind builtin, state not installed">
</picture>

## 2. See what each pack brings

Run `tavi plugins available`. Each pack is listed with what it is, whether it is installed and its plugins enabled, the room it takes on disk, the packs it needs, and what it was measured to cost when Tavi runs: memory, start time and the tool descriptions it adds to a chat, with the computer and the date of the measurement. A cost nobody measured says `not measured`, never zero, and a pack that is not installed says whether its plugins will be on once it is.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/02-see-what-each-pack-brings-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/02-see-what-each-pack-brings.svg" alt="tavi plugins available: core installed, then the browser and PDF packs not installed, each with its size on disk, the packs it needs and its measured cost">
</picture>

## 3. Add a pack

Stop `tavi serve`, then run `tavi plugins install pdf` (a built-in plugin's id, `tavi plugins install tavi.pdf`, names the same pack). The pack and every pack it needs come from the release you installed, checked against its checksums, and are installed into a copy of Tavi that must run (`tavi --version`) before it replaces the one you had. Start `tavi serve` again: the PDF tools are there.

A Tavi run by a unit from `tavi service unit` can stay running: add `--restart`, and it is stopped after the change for the service manager to start it again. On a device with no network, copy the release's folder to it and add `--from <folder> --offline`; a pack that pulls packages from npm's registry needs them in npm's cache.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/03-add-a-pack-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/03-add-a-pack.svg" alt="tavi plugins install pdf: installing pdf, then installed pdf, with the install before kept for --rollback">
</picture>

## 4. Take out a pack you no longer need

Run `tavi plugins remove pdf`. Its packages go, and the room they took; its plugins' settings stay, for when you add it again. Tavi's core cannot be removed, nor a pack another installed pack needs: the answer names the one that needs it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/04-take-out-a-pack-you-no-longer-need-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/04-take-out-a-pack-you-no-longer-need.svg" alt="tavi plugins remove pdf: removed the pdf pack, its plugins' settings kept">
</picture>

## 5. Go back to the install before

If Tavi does not work as it did after a change, run `tavi plugins install --rollback`. The install before the last change comes back whole, as it was; running it again returns to the one it replaced.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/05-go-back-to-the-install-before-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/install-only-what-a-device-needs/05-go-back-to-the-install-before.svg" alt="tavi plugins install --rollback: back to the install before, with core and pdf">
</picture>

## What Tavi will and won't do

Packs change only in an install the prebuilt installer made: in a copy of Tavi built from source every pack is present. No package's install script runs, and Tavi's packages go only into `~/.tavi` (`%LOCALAPPDATA%\Programs\tavi` on Windows; Chromium for the browser pack goes to Playwright's own cache). A change that fails leaves Tavi as it was and says what npm said. While `tavi serve` runs from the install, a change waits for you to stop it, unless `--restart` and a service manager will start it again. Your data directory is never touched: a removed pack's plugin settings and data stay.

## Related

- [Install Tavi and put it on your PATH](../get-started/install.md)
- [Run Tavi on a small device](low-memory-devices.md)
- [Upgrade Tavi and its shipped instructions](upgrade.md)
- Reference: [PLUGINS.md](../../PLUGINS.md#built-in-plugins), [CLI.md](../../CLI.md#tavi-plugins), [OPERATIONS.md](../../OPERATIONS.md)

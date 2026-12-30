# Upgrade Tavi and its shipped instructions

Move to a new build of Tavi without losing anything: stop it, take a snapshot, install, and start it again, then decide whether your chats follow the new build's instructions. About ten minutes.

> **Uses:** snapshots (`tavi backup --out <folder>`, `tavi restore --from <folder>`) · the health report (`tavi doctor`) · the instructions every chat starts from (`tavi system-prompt show`, `set`, `reset`)
> **Before you start:** Tavi installed ([Install Tavi with one command](../get-started/install.md)) · Tavi running in the background ([Keep Tavi running in the background](../get-started/keep-tavi-running.md))

## 1. Stop Tavi

Run `tavi stop`. If you run `tavi serve` yourself, press Ctrl-C there, or stop the service you made: `launchctl bootout gui/$(id -u)/dev.tavi.serve` on macOS, `systemctl --user stop dev.tavi.serve` on Linux, or `schtasks /End /TN dev.tavi.serve` on Windows. Killing the process isn't enough, because the service starts it again. Let it finish its running turns, then check with `tavi doctor --format text`: it says no owner is running.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/01-stop-tavi-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/01-stop-tavi.svg" alt="The top of tavi doctor --format text: the database passes its quick check, and no owner is running">
</picture>

## 2. Take a snapshot

Run `tavi backup --out <folder>`, with a new folder outside Tavi's data directory. A build that brings new database changes makes your data unreadable to older builds, so this snapshot is how you go back. Keys aren't in it: they stay where they are.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/02-take-a-snapshot-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/02-take-a-snapshot.svg" alt="tavi backup --out: the snapshot's folder and size, its tables, rows and migrations, what it includes and what it leaves out">
</picture>

## 3. Install the new build

Run the installer's command again. On macOS, Linux or WSL2:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh
```

On Windows 11, in PowerShell:

```powershell
irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

If you build Tavi from source, run `git pull` in your copy instead, then `pnpm install` and `pnpm run build`. Then `tavi --version` prints the new version and the commit it was built from.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/03-install-the-new-build-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/03-install-the-new-build.svg" alt="tavi --version: tavi, its version number and the commit, in brackets">
</picture>

## 4. Start Tavi again

Run `tavi start` (or `tavi serve`, or your own service). It applies the new build's database changes as it opens your data, and `tavi doctor --format text` lists them on its **Migrations** line. Then restart `tavi ui`, reload its open tabs, and restart any `tavi chat`: a client from the old build stops at the first event with "restart the service" or a closed connection, and the message it sent may already have run, so check it before you send it again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/04-start-tavi-again-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/04-start-tavi-again.svg" alt="The top of tavi doctor --format text: migrations up to the newest this build ships, and the owner running">
</picture>

## 5. See which instructions your chats use

Every chat starts from instructions Tavi ships, and a new build may ship newer ones. Run `tavi system-prompt show`: its first line names the shipped version your new chats get, such as `tavi-default-5`. A chat already under way keeps the version it started with; only new chats move to the new one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/05-see-which-instructions-your-chats-use-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/05-see-which-instructions-your-chats-use.svg" alt="tavi system-prompt show: workspace default, shipped default tavi-default-5, revision 0, and the start of the instructions">
</picture>

## 6. Or keep your own across upgrades

To keep the instructions you have, whatever a later build ships, save them in a file and run `tavi system-prompt set --file <file>`. Your own text always outranks the shipped one, and every chat takes it from its next message. `tavi system-prompt reset` goes back to the shipped instructions.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/06-or-keep-your-own-across-upgrades-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/06-or-keep-your-own-across-upgrades.svg" alt="tavi system-prompt set --file: workspace default, custom override at revision 1, and the start of the saved text">
</picture>

## 7. Roll back with your snapshot

If the new build doesn't suit you, stop Tavi and go back to the install before, which the installer kept. Nothing is downloaded but the installer itself:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | TAVI_ROLLBACK=1 sh
```

```powershell
$env:TAVI_ROLLBACK='1'; irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex; $env:TAVI_ROLLBACK=''
```

From source it is `git checkout <commit>`, then `pnpm install` and `pnpm run build`. Then run `tavi restore --from <folder>` with the snapshot from step 2. The database you had is moved aside, not deleted, and anything written since the snapshot is set aside with it.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/upgrade/07-roll-back-with-your-snapshot-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/upgrade/07-roll-back-with-your-snapshot.svg" alt="tavi restore --from: the migrations restored from the snapshot, and where the previous database was moved">
</picture>

## What Tavi will and won't do

An older build refuses to open data a newer one has changed, naming the database changes it doesn't know, rather than guessing; going back is always a restore. A restore checks the snapshot before moving anything, and keeps the database it replaces. Your keys aren't in a snapshot and stay untouched. A spoken device upgrades the same way, with its sidecar's unit stopped along with the owner's (`sudo systemctl stop dev.tavi.device dev.tavi.serve`). The details are in [CLI.md](../../CLI.md#upgrades) and [OPERATIONS.md](../../OPERATIONS.md#upgrading).

## Related

- [Back up, export and restore your data](back-up-and-restore.md)
- [Check Tavi's health and free a stuck task](health-check.md)
- [Keep Tavi running in the background](../get-started/keep-tavi-running.md)
- Reference: [CLI.md](../../CLI.md#upgrading-the-shipped-system-prompt), [OPERATIONS.md](../../OPERATIONS.md#upgrading)

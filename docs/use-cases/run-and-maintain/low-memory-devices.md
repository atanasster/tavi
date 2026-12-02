# Run Tavi on a small device

Run Tavi on a 2–4 GB single-board computer or mini-PC: a short tool list and prompt for a small local model, a lean `tavi serve`, and a service unit that keeps both across restarts. About ten minutes.

> **Uses:** workspace settings (`tavi config set tools.profile compact`) · the shipped prompts (`tavi system-prompt set --preset compact`) · low-memory mode (`tavi serve --low-memory`) · service units (`tavi service unit --low-memory`) · the health check (`tavi doctor`)
> **Before you start:** Tavi installed, with `TAVI_SKIP_CHROMIUM=1` on a board with no room for the browser ([Install Tavi](../get-started/install.md)) · a local model, if Tavi is to run without the cloud ([Run on a local model](local-models.md))

## 1. Keep fewer tools up front

A turn normally lists every tool Tavi has, about 36K tokens with its prompt: more than an 8K–16K local model can hold. Run `tavi config set tools.profile compact` to list only a small everyday core (reminders, to-dos, memory, web search and `tools.search`) and find the rest with `tools.search` when a chat needs one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/low-memory-devices/01-keep-fewer-tools-up-front-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/low-memory-devices/01-keep-fewer-tools-up-front.svg" alt="tavi config set tools.profile compact, answered tools.profile = compact (set)">
</picture>

## 2. Use the short system prompt

Run `tavi system-prompt set --preset compact` to replace Tavi's instructions with a short, spoken-style set that suits a small model. `tavi system-prompt set --preset default` (or `tavi system-prompt reset`) goes back to the shipped default.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/low-memory-devices/02-use-the-short-system-prompt-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/low-memory-devices/02-use-the-short-system-prompt.svg" alt="tavi system-prompt set --preset compact: the custom override's revision and its short text">
</picture>

## 3. Start Tavi in low-memory mode

Stop `tavi serve` and start it again as `tavi serve --low-memory`. The database and the data directory's lock then run in Tavi's own process rather than in two worker threads, SQLite keeps a 4 MiB cache and maps no file into memory, and the sandbox is not probed at start. Run `tavi doctor --format text`: its Runtime line shows what the owner runs with, and how much memory it holds.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/low-memory-devices/03-start-tavi-in-low-memory-mode-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/low-memory-devices/03-start-tavi-in-low-memory-mode.svg" alt="tavi doctor --format text: the Runtime line shows persistence in-process, a 4000 KiB SQLite cache, mmap 0 and the compact tool profile">
</picture>

## 4. Keep it running as a service

Run `tavi service unit --kind systemd --scope user --low-memory --out dev.tavi.serve.service` on Linux (or leave out `--kind` on a Mac). The unit starts `tavi serve --low-memory`, caps Node's heap at 192 MB with two libuv threads, and on Linux lets systemd hold Tavi under 512 MB (`--memory-high` and `--memory-max` change those limits; the owner's sandboxes count towards them). Load it as the unit's own comment says.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/low-memory-devices/04-keep-it-running-as-a-service-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/low-memory-devices/04-keep-it-running-as-a-service.svg" alt="tavi service unit --kind systemd --low-memory: a user unit whose ExecStart ends in serve --low-memory, with NODE_OPTIONS, UV_THREADPOOL_SIZE, MemoryHigh and MemoryMax">
</picture>

## What Tavi will and won't do

The compact profile changes what a chat is offered up front, not what it may do: a tool found with `tools.search` asks for the same permission and approval as before, and a local chat still never reaches a cloud model. Low-memory mode keeps the one-owner lock on the data directory, and the default `tavi serve` is unchanged without the flag. A long database job (an integrity check, reclaiming space) holds up the owner's other work while it runs in-process. Tavi also runs under Bun, with Bun's own SQLite; see [LOW-MEMORY.md](../../LOW-MEMORY.md).

## Related

- [Run on a local model](local-models.md)
- [Keep Tavi running in the background](../get-started/keep-tavi-running.md)
- [Check Tavi's health and free a stuck task](health-check.md)
- Reference: [LOW-MEMORY.md](../../LOW-MEMORY.md), [OPERATIONS.md](../../OPERATIONS.md#running-the-owner), [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings)

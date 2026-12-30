# Running Tavi on Low-Memory & Edge Devices

For the step-by-step how-to, with what each command prints, see [Run Tavi on a small device](use-cases/run-and-maintain/low-memory-devices.md). This page is the reference: it covers how to trim Tavi's daemon memory, cold startup time, and local-model prompt size so it runs comfortably on a 2–4 GB single-board computer, mini-PC, or standalone voice appliance.

## 1. Enable the compact tool profile and prompt preset

A chat on a local model has the compact tool profile by itself (`tools.profile` is `auto`): ~10 core everyday tools up front, each in few words, and everything else behind `tools.search`, so a 16K context is enough (for Qwen3-4B or Llama 3.2 3B, say). The full toolset (~100 tools, 19,000 prompt tokens to one model and more than twice that to another) needs 64K. On a small device, switch to the compact prompt preset too, and name the profile if some of its chats run on a cloud model:

```bash
tavi config set tools.profile compact
tavi system-prompt set --preset compact
```

## 2. Start the owner in low-memory mode

Start `tavi serve` with `--low-memory` and a bounded V8 heap:

```bash
NODE_OPTIONS="--max-old-space-size=192 --max-semi-space-size=2" UV_THREADPOOL_SIZE=2 \
  tavi serve --low-memory
```

`--low-memory` (or `TAVI_LOW_MEMORY=1`) runs SQLite and directory ownership in-process (removing two extra worker V8 isolates), caps SQLite's page cache to 4 MiB, disables SQLite `mmap_size`, and skips the startup sandbox probe. You can also tune SQLite memory individually with `TAVI_SQLITE_CACHE_KB` and `TAVI_SQLITE_MMAP_BYTES`, override the tool profile with `--tool-profile` / `TAVI_TOOL_PROFILE`, or force `--persistence-mode worker|in-process` / `TAVI_PERSISTENCE_MODE` explicitly. On Ollama, add `--local-keep-alive -1` (or `TAVI_LOCAL_KEEP_ALIVE=-1`) so the model stays loaded between turns instead of reloading after five idle minutes. With one local model, add `--background-model-idle 30` too: memory reviews, summaries, heartbeat and idea calls then wait until the model has been free of chats for 30 seconds, and a chat that starts takes the model back from one in flight.

### The device profile

`tavi serve --profile device` (or `TAVI_PROFILE=device`) is the preset for a board that runs Tavi and its own local model and nothing else. It implies `--low-memory`, `--tool-profile voice` (only `tools.voiceCore`, no `tools.search`, two model steps a turn (three when the first only reads memory or has a proposal refused, up to ten while it moves the device)), `--local-keep-alive -1` and `--background-model-idle 30`; a flag or environment variable you set for any of them wins. On top of `--low-memory` it turns off:

- the daily ideas run (`/ideas`, the Ideas tab and `tavi ideas refresh` still work);
- the memory host's 60 s tick: the review digest, the idle review, the vector backfill and the weekly consolidation (`tavi memory review-now`, `reindex` and `consolidate-now` still run them on demand). Memory retrieval stays keyword-based unless you bind a local `embedding` model and run `tavi memory reindex`;
- generated task summaries (a finished task keeps its prompt-derived title);
- the online model lifecycle sync.

No model call, embedding or routing decision leaves the device. A call on a connection that is not local is not sent, and fails with a message that says so; with a local fallback model, the chat goes on with it. A local connection is one on this machine (a loopback address, `localhost` or a Unix socket) or one you marked `--local-only`, for a server on your own network. The model router is not asked. Tools that reach the network on purpose, such as web search or a connected app, still do when you enable them.

It stores checkpoints per channel (`TAVI_CHECKPOINT_BLOBS`, on unless you set it to `0`), so a step writes only the parts of the chat it changed: about half the checkpoint bytes, and less wear on an SD card or eMMC. Start the web UI only when you need it, for setup or an approval: `tavi ui` is a separate process with its own memory, and under `TAVI_PROFILE=device` it stops by itself once no tab has been open for 15 minutes (`--idle-exit`). It samples the owner's own health every hour instead of every 10 minutes, and prunes finished rows once a day instead of every six hours. Once Home has been quiet for 10 minutes it folds its conversation in the background (`voice.sessionIdleMs`), so the next thing said starts on a short context. At start it makes one background call that loads the model and reads into its cache the prompt a spoken turn opens with: the system text and tools the last spoken turn sent, kept in `voice-prefix.json` in the data directory, or the voice prompt before the first turn. Reminders and schedules wait while the clock is not synchronised and reads earlier than the owner last saw ([OPERATIONS.md](OPERATIONS.md#running-on-a-board)). `tavi doctor` prints a "Device profile" line.

Under the device profile a chat runs under the voice prompt (`tavi system-prompt set --preset voice` sets it on any owner): a prompt under 600 tokens that asks for one or two plain spoken sentences, no markdown, lists or links, and numbers and times said as a person says them. A prompt the workspace sets itself (`tavi system-prompt set`) wins; `tavi system-prompt reset` goes back to it. With the voice core, a spoken turn's prompt, tools and runtime facts (the step note, the local time, the reply language) come to about 1.1K tokens before the person's words and what memory recalls; a test holds them under 1.5K, with what [a device's own chat](DEVICE.md) is told of the device (about 60 tokens).

### One model for words and pictures

A 4 GB board rarely holds a chat model and a separate vision model at once. Serve one small vision-language model instead, with its projector, from `llama-server` (`llama-server -m model.gguf --mmproj mmproj.gguf -c 16384`), connect it with `tavi setup model` (it is found on its default port, 9931) and make it the default: the same model then answers and reads the images a chat views. With `--profile device` it stays the only model the board loads.

`tavi setup vision` names one for the board's memory, each under a permissive licence (Apache-2.0), with the commands that download it and its projector, check both against their pinned SHA-256, serve them and connect them; it downloads and starts nothing itself ([CLI.md](CLI.md#tavi-setup-vision)):

| Memory | Model | Files (model, projector) |
| --- | --- | --- |
| under 3 GiB | Qwen3.5 0.8B | Q4_0, about 560 MB; Q8_0, 116 MB |
| 3 GiB and more | Qwen3.5 2B | Q4_K_M, 1.3 GB; F16, 668 MB |
| 6 GiB and more | Gemma 4 E2B | Q4_0, 2.8 GB; Q8_0, 557 MB |
| 12 GiB and more | Qwen3.5 4B | Q4_K_M, 3.0 GB; Q8_0, 367 MB |

Each is provisional until it has been run on a board of its size with [the vision eval](../evals/vision/README.md), and the command says so: nothing is claimed about how fast any of them reads. A model under another licence may serve you better; it is yours to choose and serve the same way, and Tavi never names it. `tavi setup vision --connection <id>` then benches the connection, as below.

### What a picture costs to read

A vision model reads a picture as image tokens, and on a board those take most of a look's time. Measure what yours costs with `tavi models bench --vision <connection>`: it sends a test picture at 224, 448 and 768 pixels and records how many tokens each made and how long they took to read, from `llama-server`'s own timings. A device's owner then sizes each camera glance to the largest picture that reads within `camera.glanceBudgetMs` (4 s unless set); with no measurement it asks for 448 pixels. `tavi doctor` prints the Vision line: Home's model, whether it reads images, the glance's size and its measured cost. Measured figures for a Raspberry Pi 5, an RK3588 board and a Jetson Orin Nano will be published here; until then, run the bench on your own board.

What `llama-server` offers for images, and what Tavi leaves as it is:

- `--mmproj` loads the projector, the part that reads images; without it a model is text only. A Q8_0 projector, where the model ships one, takes less memory than the f16 one.
- `--image-max-tokens` caps the tokens one image may make. It is a ceiling for safety, not the way to make a glance cheaper: the camera's smaller frame is.
- Quantizing the KV cache (`-ctk q8_0 -ctv q8_0`) and a larger context (`-c`) are not defaults: the first costs speed on some boards and the second memory, so change them only after measuring.
- Anything that changes before the image in the prompt (the system prompt, the tools, the chat's earlier turns) makes the server read the image again in full. So under `--profile device` a request shows at most two images: the newest stays across turns until a newer one replaces it, so a follow-up about the same picture finds it already read, and older ones are named in words. On another local connection a request shows four, the oldest two dropped at once; a cloud model is shown as before.
- `tavi models discover` reads `/props` and records whether a projector is loaded, so a model is sent images whatever its file is called.

On a connection at `llama-server`'s own address (`http://localhost:9931/v1`, what `tavi setup --non-interactive --preset llamacpp` connects), every call asks the server to reuse the prompt prefix it already holds (`cache_prompt`), so a turn's long system prompt and tools are read once, not each turn. A spoken turn's calls, and any call that asks for little reasoning (a summary, an extraction, a heartbeat check), tell the chat template not to think (`enable_thinking: false`): a thinking model such as Qwen3.5 otherwise spends a spoken reply's 512 tokens thinking and says nothing. gpt-oss has no such switch and is sent its own as well (`reasoning_effort: low`). A template ignores the one it does not know; one that refuses the two together, as Qwen4's does, is asked again with `enable_thinking` alone, and only that is sent to the model until Tavi restarts. A server started with more than one slot (`-np`) gives each request the free slot whose cache matches it best, so Tavi names none. `tavi models discover` reads the context length set with `-c` from the server's `/props` and records it as the model's context. Constraining tool calls with a grammar is not used yet: a small model that writes a broken call is asked again, as on any server.

## 3. Install a low-memory service unit

To keep the low-memory settings across reboots, pass `--low-memory` to `tavi service unit`:

```bash
tavi service unit --kind systemd --scope user --low-memory --out dev.tavi.serve.service
```

On macOS (`--kind launchd`), the generated plist sets `NODE_OPTIONS`, `UV_THREADPOOL_SIZE`, and `--low-memory` automatically. On Linux (`--kind systemd`), it also adds `MemoryHigh=320M` and `MemoryMax=512M`. The owner's sandboxes share that cgroup, so on a board that runs `sandbox.run` or the PDF tools often, raise them with `--memory-high 384M --memory-max 768M` (or `infinity`).

Every `tavi` command keeps Node's compile cache in a per-user cache folder (`$XDG_CACHE_HOME/tavi/compile` when that is an absolute path, else `~/.cache/tavi/compile` on Linux, `~/Library/Caches/tavi/compile` on macOS and `%LOCALAPPDATA%\tavi-cache\compile` on Windows): the code it loads is compiled once and read back at the next start, which cuts the time to load the owner by about a fifth, more on a slow board's flash than on a laptop. The folder survives a reboot, as Node's own default in `/tmp` often does not. `NODE_COMPILE_CACHE` names another folder; `NODE_DISABLE_COMPILE_CACHE=1` turns it off.

In-process persistence runs each database operation on the owner's own thread: a long one (an integrity check, `VACUUM`, a large restore) holds up IPC and the scheduler until it finishes. The default worker mode keeps those off the main thread.

## 4. Optional: run under Bun

If you prefer not to compile native `better-sqlite3` bindings on an ARM board, Tavi runs under Bun using Bun's built-in `bun:sqlite` driver automatically:

```bash
bun ~/.tavi/app/node_modules/@tavi/cli/dist/executable.mjs serve --low-memory
```

Set `TAVI_SQLITE_DRIVER=better-sqlite3` to opt back into `better-sqlite3` under Bun.

## 5. Verify and profile

Run `tavi doctor` (or `tavi doctor --format json`) and check the `runtime` section (`engine`, `lowMemory`, `persistenceMode`, `sqliteCacheKb`, `sqliteMmapBytes`, `toolProfile`, `rssMb`, and the owner's heap split: `heapUsedMb`, `heapTotalMb`, `externalMb`, `arrayBuffersMb`). The text report shows the heap split after the RSS figure.

To benchmark changes on your own hardware, run the deterministic offline profiler:

```bash
node scripts/profile-serve.mjs --label local-check --serve-arg=--low-memory --tool-profile compact --prompt-preset compact
```

Compare memory with `--unit-flags --gc`: the owner then runs under the service unit's heap cap, and its RSS is taken after two forced collections (with, on Linux, its proportional share from `/proc/<pid>/smaps_rollup`). RSS sampled without a collection includes garbage the owner has not yet collected, and on macOS it moves with what the system has compressed, so a Mac figure is for comparison only. Compare start-up with the warm-cache median (`coldStartWarmMs`), and do not compare a report marked `noisy` (the machine's load exceeded half its cores).

`scripts/profile-linux.sh` takes the same profile on Linux arm64: in a container limited to a board's memory and cores on this computer, or on a board over SSH (`TAVI_BOARD_HOST`). A container on Apple silicon is not a board, and its reports say `docker-arm64`; only a board's run is a board's figure. [DEVELOPMENT.md](DEVELOPMENT.md#linux-arm64) has the details.

### The baseline

The owner with `--profile device`, before the memory work: `reports/tier0/00-baseline-mac.json` and `00-baseline-docker-arm64.json`, with what it loads (`serve-loads-*.json`) and each capability's cost on the Mac (`00-baseline-ledger-mac.json`) beside them.

| Figure | Mac (darwin-arm64) | Linux arm64 (container) |
| :--- | ---: | ---: |
| RSS after two collections | 276.7 MB | 279.8 MB |
| Its proportional share (PSS) | — | 255.2 MB |
| Anonymous memory | — | 221.5 MB |
| JavaScript heap used | 95.8 MB | 95.2 MB |
| Start to first `doctor` reply, warm cache | 1,207 ms | 1,234 ms |
| Start, cold cache | 1,814 ms | 1,537 ms |
| Threads at idle | 11 | 9 |

Taken with `node scripts/profile-serve.mjs --iterations 5 --unit-flags --gc --heap-snapshot --serve-arg=--profile --serve-arg=device` (the Linux run through `scripts/profile-linux.sh docker`, in a container limited to 4 cores), Node 22, medians of 5 runs. The container's run was marked `noisy` (a load of 5.1 on its 4 cores), so its times are for comparison only. A memory target for a board is compared with the RSS after two collections on Linux arm64, under the service unit's flags; a start-up target with the warm-cache start. Of the heap, 39 MB is strings, 33 MB of them module source, 14.5 MB of that the second byte of sources stored two bytes a character.

### After the core work

Each step measured at its own commit the way the baseline was (`reports/tier0/<step>-mac.json` and `<step>-docker-arm64.json`, with `serve-loads-<step>-*.json`), the last row at the current tip under the unit's flags as they now are (`reports/tier0/flags/`). RSS after two collections, the heap used, and the warm-cache start; Linux arm64 in the container, then the Mac.

| Step | RSS | Heap used | Warm start |
| :--- | ---: | ---: | ---: |
| Baseline (Node 22) | 279.8 / 276.7 MB | 95.2 / 95.8 MB | 1,234 / 1,207 ms |
| One-byte output for contracts | 286.9 / 272.6 MB | 92.6 / 93.2 MB | 1,130 / 1,209 ms |
| One-byte output, no JSDoc, every package | 267.8 / 257.2 MB | 83.4 / 84.0 MB | 1,067 / 1,116 ms |
| Only the languages the owner speaks | 259.3 / 255.7 MB | 82.1 / 82.8 MB | 1,068 / 1,137 ms |
| MCP loaded at first use | 255.3 / 251.9 MB | 77.8 / 78.4 MB | 1,046 / 1,103 ms |
| Node 24, the heap cap alone | 430.3 / 436.1 MB | 74.9 / 75.5 MB | — / 1,059 ms |
| The browser loaded at first use | 438.7 / 431.3 MB | 74.8 / 75.1 MB | 914 / 1,168 ms |
| Now: with the 2 MB semi-space and two arenas | 262.0 / 277.3 MB | 76.1 / 77.0 MB | 912 / 1,039 ms |

The Node 24 rows hold the young generation V8 keeps there (see below); their container run was noisy where a time is missing. Bundling the agent host with its LangChain packages was tried and not kept: the serve path fell from 1,119 to 1,023 modules, but `@langchain/core` still loaded beside it through the runtime's checkpointer, two copies, and neither the heap (82.8 to 80.5 MB) nor the cold start moved beyond the runs' spread.

So on Linux arm64 the owner holds 262 MB after collection, not the 130 MB aimed at, and is ready in 912 ms with a warm cache, not 800 ms. What is left, measured: of the 15.1 MB of code it loads, `@tavi/cli` is 3.8 MB (its `composition` chunk 1.3 MB, all hosts), `@tavi/runtime` 1.8 MB, `@tavi/contracts` 1.3 MB, `zod` 1.0 MB, `@langchain/core` and `langsmith` 1.6 MB, the MCP client 0.9 MB (flights uses it on the device profile) and the AI SDK 1.9 MB. In the baseline's heap, `zod`'s compiled code was 7.2 MB, the second largest after the CLI's 10.3 MB. Lazy schemas in contracts, splitting the composition chunk and one serve bundle are the levers left, each with its own decision.

### What the V8 heap pages held

In the reports above, the owner's 256 KiB V8 heap pages held 136 to 146 MB of RSS while its main isolate reported 81 to 88 MB (`collected.rssByMapping` against `v8PhysicalMb`). The other 50 to 60 MB belonged to worker threads that were no longer running. Measured in the container with `--profile device` under the unit's flags (`reports/tier0/v8-gap/`):

- Before its runtime is composed, `tavi serve` reads its model target from the database through `withStore`, which ran SQLite and the ownership lock in worker threads (`database-worker`, `ownership-worker`). It did that even when the runtime it then composes runs them in-process, as `--profile device` and `--low-memory` do. The database worker's isolate grew to about 45 MB of heap (`--trace-gc`) and exited within a second.
- When something asks whether Chromium is installed (the profiler's `doctor` probe, or the browser tools' offer, at most every 30 seconds), the browser plugin read Playwright's Chromium path in a third worker thread that imports Playwright.
- An exited worker's heap pages stay resident until V8 releases them, and the main isolate's own figures do not count them. The release came between 2 and 10 seconds after the profiler's collections, at the memory reducer's collection, about 11 seconds after start: the pages fell from 145 to 64 MB and RSS from 258 to 177 MB. With `--no-memory-reducer` they were released by the 10-second sample all the same. The profiler samples 150 ms after the first `doctor` reply, so every report above holds them.
- What the Playwright worker allocated in C++ stayed in a second glibc arena after the worker exited: 14 to 16 MB against 7 to 8.5 MB without it, still there after V8 released the pages. That is the browser's lasting cost at idle, 8 to 10 MB. The rest of the ledger's +23 to 24 MB was that worker's pages, still resident when the sample was taken. Turning `tavi.browser` off alone changed nothing, because the check ran anyway.

So the low-memory `serve` now opens that first store in its runtime's persistence mode, and the Chromium path is read once per Playwright install in a short `node` child process, never held in the owner. The owner starts no worker thread at all (`workerThreadsStarted: 0`). Its heap pages now match V8's own figure: 74 to 78 MB of pages for 86 to 88 MB that V8 counts, against 136 to 146 MB before. Medians of 5 runs, Linux arm64 in the container:

| Owner | RSS after two collections | PSS | Anonymous | Heap used |
| :--- | ---: | ---: | ---: | ---: |
| Before, sampled at start (`flags/08-flags-semi2-arena2`) | 262.0 MB | 237.7 MB | 204.4 MB | 76.1 MB |
| Before, sampled 15 s after start (`09-head-settled`) | 185.2 MB | 160.8 MB | 127.6 MB | 77.2 MB |
| Now, sampled at start (`09-no-startup-workers`) | 182.8 MB | 158.4 MB | 125.5 MB | 77.5 MB |
| Now, sampled 15 s after start (`09-no-startup-workers-settled`) | 171.0 MB | 146.5 MB | 113.7 MB | 77.1 MB |

The capability ledger's browser row, taken again with the change (`v8-gap/ledger-browser-09-docker-arm64.json`, 5 runs, not noisy), is +2.1 MB of RSS and +0.08 MB of heap, against +23 to 28 MB before. Its code still loads with the plugin off (`codeLoadsWhenOff`). An owner left running already came down to about 185 MB on its own. The change brings it there from the start, without the 70 MB peak, and keeps it 14 MB lower afterwards, the browser's malloc arena. The sampled-at-start figure is now within 12 MB of the settled one; take the settled one with `--warmup-minutes 0.25`. What is left at 171 MB: 65 MB of V8 heap pages for 77 MB of heap used, the `node` binary's 52 MB (file-backed, so PSS shares part of it), glibc's main arena at 26 to 28 MB, 15 MB of other anonymous memory and 4 MB of V8's generated code. The 130 MB target is still not met. These runs' start-up times are not comparable: the machine was busy (a load of 1.6 to 2.6 on the container's 4 cores, two runs marked `noisy`), and even the run without the change started in 2.6 s, against 912 ms before. They are to be taken again on a quiet machine.

### Core alone, and what each pack costs

The owner installed core-only (`TAVI_INSTALL_PROFILE=device` from a packed release, `install.sh` into a throwaway `TAVI_HOME`), measured the way the 0.2 gate was (`--iterations 5 --unit-flags --gc --serve-arg=--profile --serve-arg=device`, against the installed tree with `--executable` and `--client`): `reports/tier0/08-core-only-mac.json` and `08-core-only-docker-arm64.json`, with `serve-loads-08-core-only-*.json`. The container run installs the release inside the container (`scripts/profile-linux.sh docker --release <folder>`). Linux arm64 in the container, then the Mac:

| Install | RSS after two collections | Heap used | Warm start | What `serve` loads |
| :--- | ---: | ---: | ---: | ---: |
| 0.2 gate, every package (Node 24, the heap cap alone) | 430.3 / 436.1 MB | 74.9 / 75.5 MB | — / 1,059 ms | 900 modules, 15.4 MB |
| 0.2 gate, every package, the unit's flags as they now are | 262.0 / 277.3 MB | 76.1 / 77.0 MB | 912 / 1,039 ms | 897 modules, 15.1 MB |
| Core alone | 255.4 / 265.0 MB | 71.0 / 71.6 MB | 938 / 1,043 ms | 878 modules, 13.9 MB |

Core alone holds about 5 MB less heap and 7 to 12 MB less RSS than every package did; its start-up is where it was, within the runs' spread. Most of that difference is flight search's (it loads the MCP client at start, about 4.2 MB of heap). The container's proportional share is 231.0 MB (237.7 MB at the gate). The 130 MB and 800 ms targets are still not met: what an install leaves out was already lazy, so the difference is what the optional plugins kept at idle. The container's time to the first sentence was 197 ms at p95 in this run (66 ms at the gate), not yet explained; it is to be re-taken.

What each pack adds when installed, from the capability ledger (`reports/tier0/ledger-docker-arm64.json`, `ledger-mac.json`; [DEVELOPMENT.md](DEVELOPMENT.md#the-capability-ledger)): heap and RSS after two collections and the warm-cache start-up, the owner with every pack installed and its plugins as by default against one without that pack (its packages marked missing, both sides under the same resolve hook), medians of 6 runs; then the tool-schema tokens it adds to a first turn under the `full`, `compact` and `voice` tool profiles on the Mac. Each release's `packs.json` carries these per machine as each pack's `cost`, with the machine and whether it was busy, and `tavi plugins available` shows them.

| Pack | Installed | Linux arm64: heap / RSS / start | Mac: heap / RSS / start | Tokens (Mac) |
| :--- | ---: | ---: | ---: | ---: |
| `browser` | 20.1 MB | +0.17 MB / +23.7 MB / +242 ms | +0.14 MB / +23.1 MB / +7 ms | 5,075 / 13 / 0 |
| `pdf` | 8.8 MB | +0.18 / +0.2 / +79 | +0.17 / −0.8 / +37 | 3,326 / 13 / 0 |
| `pdf-ocr` | 7.4 MB | +0.02 / −0.3 / +87 | +0.02 / −0.5 / +77 | — |
| `video` | 0.4 MB | +0.45 / −2.8 / +37 | +0.59 / +1.3 / +99 | 1,704 / 16 / 0 |
| `video-transcribe` | 0.0 MB | +0.04 / −1.3 / +8 | +0.03 / −0.2 / −20 | — |
| `video-pose` | 0.1 MB | +0.06 / −2.2 / +78 | +0.05 / −0.2 / +4 | — |
| `desktop` | 0.2 MB | not measured (macOS only) | +0.15 / +1.2 / +39 | 912 / 12 / 0 |
| `collectors` | 0.2 MB | +0.21 / +0.1 / +73 | +0.20 / −1.9 / −18 | 645 / 36 / 0 |
| `flights` | 0.1 MB | +4.24 / +3.8 / +82 | +4.22 / +3.6 / +29 | 628 / 12 / 0 |
| `mcp` | 12.6 MB | 0 / +0.1 / +28 | 0 / +1.1 / −1 | — |
| `router` | 0.0 MB | +0.05 / −0.2 / +78 | +0.04 / −0.6 / +25 | 0 |
| `guard` | 0.0 MB | +0.04 / +0.4 / −3 | +0.03 / −0.2 / −35 | 0 |
| `telegram` | 0.2 MB | +0.11 / −0.1 / +80 | +0.09 / 0 / −32 | 0 |
| `gmail` | 0.2 MB | +0.18 / +0.2 / +81 | +0.17 / −0.5 / −13 | 0 |
| `mailgun` | 0.1 MB | +0.11 / +0.3 / +80 | +0.10 / +0.4 / +3 | 0 |
| `home-sensors` | 0.1 MB | +0.01 / +0.5 / +85 | −0.01 / −0.9 / −36 | 0 |
| `web-ui` | 5.7 MB | 0 / −1.1 / +82 | −0.01 / −2.8 / +20 | — |
| `terminal-ui` | 7.8 MB | 0 / +0.1 / +115 | −0.01 / +1.6 / −2 | — |
| `authoring` | 19.7 MB | 0 / −0.4 / +60 | −0.01 / −2.4 / −23 | — |

Read the heap column: under 0.1 MB is nothing. Flight search keeps 4.2 MB at idle (the MCP client it loads at start), the video host 0.5 to 0.6 MB, and the PDF engine, the daily brief, the channels and the browser 0.1 to 0.2 MB each. With its package installed, the owner held 23 to 24 MB more RSS outside the JavaScript heap, from the worker thread that read Playwright's Chromium path (see below). The browser's and the PDF engine's code also still loads with their plugins disabled (`codeLoadsWhenOff` in the ledger), so disabling them is not the same as leaving their packs out. RSS moves by 1 to 3 MB between runs, so the other RSS deltas are noise. The start-up deltas are noise too, and in the container they lean positive (about +80 ms): the "every pack" side is measured once, and both runs were taken on a busy machine (`noisy: true`; the Mac at a load of 6.1 on 12 cores, the container at 14.8 on its 4, one after the other). The terminal UI and plugin authoring are not asked for at idle at all (`memoryReason` says so), so their 0 is that, not the hook taking them away. The container has no Chromium or FFmpeg, so the browser and video tools add next to no tokens there; `desktop` runs only on macOS and has no Linux figure. `core` has no row: it is the core-only install above. These runs are of before the MCP client moved from the start to the first flight search; flight search's row has not been measured since.

The browser's +23 to 24 MB was the worker thread that read Playwright's Chromium path: 8 to 10 MB left in a glibc arena, the rest pages V8 had not yet released ([What the V8 heap pages held](#what-the-v8-heap-pages-held)). That path is now read in a child process, and the browser's row is now +2.1 MB. Open: the browser's and the PDF engine's code still loading when they are off; re-take both ledgers and the container's core-only run on a quiet machine.

### Node flags, measured

The low-memory flags are `--max-old-space-size=192 --max-semi-space-size=2`. Node 24's V8 gives the young generation semi-spaces of up to 64 MB, against 16 MB on Node 22, and keeps them after a collection: under the heap cap alone the owner held 210 MB of heap for 75 MB used, and 431 MB of RSS. Measured with `--profile device`, `--unit-flags --gc --turns 10`, 5 runs each (`reports/tier0/flags/`, Linux arm64 in a container, then the Mac):

| Flags | RSS after two collections | Heap held | First sentence p95 | Warm start |
| :--- | ---: | ---: | ---: | ---: |
| `--max-old-space-size=192` alone | 431 / 431 MB | 210 MB | 94 / 87 ms | 915 / 1,038 ms |
| with `--max-semi-space-size=2` | 271 / 277 MB | 85 MB | 67 / 58 ms | 901 / 1,039 ms |
| with `--max-semi-space-size=4` | 284 / 293 MB | 90 MB | 66 / 58 ms | 855 / 1,022 ms |
| with `--max-semi-space-size=8` | 305 / 316 MB | 99 MB | 66 / 54 ms | 829 / 968 ms |
| with `--max-semi-space-size=16` | 368 / 358 MB | 115 MB | 68 / 53 ms | 822 / 984 ms |
| `--max-old-space-size=160` | 413 / 431 MB | 210 MB | 95 / 88 ms | 918 / 1,079 ms |
| `--max-old-space-size=128` | 405 / 420 MB | 209 MB | 99 / 92 ms | 948 / 1,071 ms |

A systemd unit also sets `MALLOC_ARENA_MAX=2`: glibc keeps one allocator arena per thread that allocates, and capping them at two took the container's RSS from 271 to 262 MB, with the first sentence's p95 at 66 ms (`08-flags-semi2-arena2-docker-arm64.json`; macOS's allocator does not read it). The 2 MB semi-space saves the most memory and shortens the time to the first sentence, so it is set. A lower old-space cap saves nothing while the young generation is what is held, so 192 MB stays. The compile cache, which the CLI turns on itself, makes the warm start 210 ms (Linux) and 245 ms (Mac) shorter than with it off. `--optimize-for-size` is refused in `NODE_OPTIONS`: to try it on a board, add it by hand to the `node` command line in the rendered unit (`ExecStart` or `ProgramArguments`; `tavi service unit` does not write it, and rendering the unit again drops it). Keep any of these flags only when the profile above shows it saving memory and the time to the first sentence at p95 grows by no more than 5%.

Add `--workload voice` with `--prefill-ms-per-token` and `--decode-ms-per-token` to see how a slower model and its prefix cache shape the time to the first spoken sentence, and `--heap-snapshot` to see what the owner's heap holds. [DEVELOPMENT.md](DEVELOPMENT.md#owner-memory-and-voice-latency-profile) lists every option; board profiles go to `reports/physical-agent-profile/`.

## Related

- [Run Tavi on a small device](use-cases/run-and-maintain/low-memory-devices.md)
- [Run on a local model](use-cases/run-and-maintain/local-models.md)
- [Connect to a local model server on your network](use-cases/run-and-maintain/lan-model-server.md)
- [OPERATIONS.md](OPERATIONS.md#running-the-owner)
- [CONFIGURATION.md](CONFIGURATION.md#workspace-settings)
- [ARCHITECTURE.md](ARCHITECTURE.md#persistence)

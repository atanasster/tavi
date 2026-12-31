<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/banner-dark.png">
    <img src="docs/assets/brand/banner-light.png" alt="Tavi: your local-first personal agent, in the terminal, a web canvas, Telegram, Gmail and Discord" width="100%">
  </picture>
</p>

<p align="center">
  <img alt="Status: beta" src="https://img.shields.io/badge/status-beta-e9a62b">
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-1f6b55"></a>
  <img alt="macOS, Linux and Windows 11" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows%2011-1f6b55">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-e9a62b">
</p>

# Tavi

Tavi is an open-source personal AI agent that runs on your own computer. You
talk to it in a terminal, in a browser, or from your phone over Telegram, email
and Discord, and it is the same agent everywhere: one memory, one set of
permissions, one list of things waiting on you.

## Quick install

On **macOS, Linux, a Raspberry Pi or WSL2**:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh
```

On **Windows 11**, in PowerShell:

```powershell
irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

1. It brings its own Node.js and keeps itself in one folder. On Linux, commands
   also need bubblewrap, socat and ripgrep: it asks before it adds them with
   your package manager. On
   Windows it offers Microsoft's Visual C++ Redistributable where that is
   missing, which asks for an administrator.
2. It starts Tavi and opens its page in your browser, already signed in.
3. The page asks who will use Tavi, then which model it thinks with: one on your
   own computer, such as with [Ollama](https://ollama.com), or a provider you
   have a key for.
4. Then you talk to it: there, or with `tavi chat` in a new terminal.
5. `tavi start` opens the page again and `tavi stop` stops Tavi. To update:
   `tavi stop`, the installer's command again, then `tavi start`.
6. `tavi uninstall` removes it and keeps your data, unless you say otherwise.

More: [install step by step](docs/use-cases/get-started/install.md),
[the installer's settings](docs/OPERATIONS.md#the-installer),
[Windows](docs/WINDOWS.md), [servers and scripts](docs/ONBOARDING.md), and
[building from source](CONTRIBUTING.md#set-up).

## What it is

It does the work as well as the talking. Tavi reads and edits files, runs
commands, browses the web, reads PDFs and videos, uses your calendar and task
apps, and keeps going on a schedule while you are away. Anything risky stops
and asks you first.

Everything it knows stays in one folder on your machine. There is no account
and no telemetry, and you choose the model: a cloud provider, or one running
locally.

<a href="https://youtu.be/-CyhAOg-zIA">
  <img src="docs/assets/demo/demo-poster.jpg" alt="Play the 80-second demo video on YouTube: the web canvas answering with a vegetarian dinner it chose from what it remembers about you" width="100%">
</a>

▶ **[Watch the 80-second demo](https://youtu.be/-CyhAOg-zIA)**: `tavi chat` in a terminal, the web canvas
asking before it opens a browser, and the same chat on a phone. A real run on a
fresh install, with the model's waits sped up.

## What Tavi does

- **Chat where you are**: a browser, a terminal, Telegram, Gmail or Discord.
- **Work with your files and code**, with a diff you approve and a sandbox.
- **Use the web**: search, read pages, or drive a real browser you can take over.
- **Read** documents, photos, video and voice messages, on your own computer.
- **Read text aloud** into an audio file, in English and Bulgarian, with voices
  that run on your own computer; the web chat plays the clip where it was made.
- **Connect your apps**: calendar, mail, Todoist, Linear, Notion and any
  [MCP](docs/MCP.md) server.
- **For everyone at home**: each person has their own chats and memory, and some
  can be shared ([FAMILY-HUB](docs/FAMILY-HUB.md)).
- **On your own devices**: small boards that listen, speak, show, sense and move,
  in any room ([DEVICE](docs/DEVICE.md)).
- **Work without you**: reminders, schedules, research that cites its sources, and
  a check that tells you only what needs you.
- **Remember, with your say**: nothing is kept until you approve it.
- **In English or Bulgarian**, each person their own.

[Everything it does](docs/FEATURES.md) is one long list, and the
[how-to guides](docs/use-cases/README.md) show each task with the real screens.

## Why Tavi

- **Local-first.** Chats, memory, credentials and settings live in one SQLite
  database in a data directory you own. Back it up, move it, delete it.
- **No telemetry, no account.** Tavi talks to the network only for what you
  configure ([PRIVACY](docs/PRIVACY.md)).
- **Any model.** OpenRouter, OpenAI, Anthropic, Gemini, a local Ollama, or any
  OpenAI-compatible endpoint, with separate roles for a main and a fast model.
  A local model needs a context of 16K tokens, or 64K with every tool listed (`tools.profile full`): Ollama's own default is often 4K
  ([CONFIGURATION](docs/CONFIGURATION.md#failover)). On a local model, connection tests,
  heartbeat checks, the ideas run, meaning search and chat titles allow for its slower pace, and an
  embedding model is kept out of chat pickers and offered for meaning search instead. A model picked
  for one chat runs that chat only, leaving the default and the other roles alone, and the model is told
  which model it is, so a local one does not claim to be a cloud model.
- **Safe by default.** Risky tool calls wait for your approval. Content from
  the web or from other people marks a chat as untrusted, so its next outward
  action asks you first. Commands, plugins and file parsers run in an OS
  sandbox ([SECURITY-MODEL](docs/SECURITY-MODEL.md)).
- **At home too.** Switch the lights and plugs of any maker that speaks Matter, or
  those that Home Assistant has, by room and name, and see what they use
  ([guide](docs/use-cases/get-started/add-your-lights.md)).
- **Built to be extended.** Almost every part is a plugin, including the ones
  that ship with Tavi.

## Architecture

```mermaid
flowchart LR
  subgraph clients["Clients"]
    tui["tavi chat"]
    web["tavi ui"]
    cli["tavi run"]
  end
  subgraph owner["tavi serve: the owner"]
    wf["Agent workflow<br/>context · model · approval · tools"]
    svc["Memory · skills · permissions<br/>schedules · heartbeat"]
    chan["Channels<br/>Telegram · Gmail · Mailgun · Discord"]
    db[("One SQLite database")]
  end
  conf["Sandboxed children<br/>shell · plugins · MCP servers · PDF · video"]

  tui --> owner
  web --> owner
  cli --> owner
  chan --> wf
  wf --> svc
  wf --> db
  svc --> db
  wf --> conf
```

**One owner, thin clients.** A single background process, `tavi serve`, owns
the data directory. The terminal UI, the web canvas and every command are
clients that reach it over an authenticated local socket, so they always agree
on what is running and what is waiting on you.

**Pluggable throughout.** One manifest format covers every extension point:

| You can add | For example |
| :--- | :--- |
| Tools | A unit converter, a flight search, a company API |
| Channels | Another messaging service, with pairing and approvals built in |
| Model, search and fetch providers | A new model API or search engine |
| Memory, heartbeat, ideas and onboarding providers | Your own ranking, your own signals, your own first run |
| Mods | Hooks on prompts, tool calls and results; slash commands and status lines |
| Pages in the web canvas | A panel in a sandboxed frame |
| MCP servers | From npm, PyPI, a binary or a remote URL |

The built-in browser, sandbox, PDF, video, Telegram and Gmail features are
plugins on the same interface, and a provider plugin can replace how Tavi ranks
or decides without loosening who may read, approve or erase. See
[PLUGINS](docs/PLUGINS.md), [MODS](docs/MODS.md) and the
[examples](examples/README.md).

**Isolated by the operating system.** A plugin is installed as a pinned
snapshot you approve, and runs in a worker confined by macOS Seatbelt, Linux
bubblewrap, or Windows 11 MXC BaseContainer. It sees its own folder, reaches
only the hosts it declared, and never holds your real keys: on macOS and Linux
a proxy swaps them in on the way out ([SANDBOX](docs/SANDBOX.md)).

**Governed memory and tainted context.** The model can propose a memory but not
keep one, and recalled memories reach it as quoted data, never as instructions.
Every piece of context carries a trust label, which is how Tavi knows when to
ask ([MEMORY](docs/MEMORY.md)).

**Boundaries enforced by tests.** Package layering, licences, the CLI
reference and the how-to guides are all checked on every run. The full picture
is in [ARCHITECTURE](docs/ARCHITECTURE.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/terminal/chat-round-dark.svg">
  <img src="docs/assets/terminal/chat-round.svg" alt="tavi chat replaying a turn: an approval round approved, two browser sessions opened, the task completed">
</picture>

## Requirements

| Need | What | For |
| --- | --- | --- |
| Required to build, or to install with npm | Node.js `>= 24.15.0` | everything; a release's archive brings its own |
| From source | pnpm `12.16.1` | building from a clone (`corepack enable`) |
| Linux | bubblewrap, socat and ripgrep | the sandbox (macOS and Windows 11 have one built in); `tavi sandbox check` says what is missing |
| Windows 11 | Visual C++ 2015–2022 Redistributable | native modules (`winget install Microsoft.VCRedist.2015+.x64` or `.arm64`); `install.ps1` and `tavi doctor` check for it |
| Optional | Chromium | the browser tools and PDF reports; the first chat that opens a page downloads it (not on a Raspberry Pi), and so does `pnpm install` |
| Optional | FFmpeg, whisper.cpp | the video tools, and transcription of videos and voice messages (setup's Voice messages step installs both with Homebrew and downloads a speech model; or `brew install whisper-cpp ffmpeg` and a ggml model; on Linux the step prints the apt and whisper.cpp build commands; a recording in a chat's folder is transcribed by its path, in the workspace's language unless the chat names another; see [VIDEO](docs/VIDEO.md#voice-messages-and-other-audio)) |
| Optional | espeak-ng, the speech add-on | reading text aloud into an audio file (`audio.speak`), on macOS and Linux: `tavi plugins install speech`, `tavi setup speech --voices --yes` (127 MB of voices), and `brew install espeak-ng` or `sudo apt install espeak-ng` |
| Optional | uv | Python MCP servers |

[DEVELOPMENT](docs/DEVELOPMENT.md) has the install commands for each.

### Platforms

Tavi runs natively on **macOS**, **Linux**, and **Windows 11** (24H2 build
26100.9278+, 25H2 26200.9278+, or 26H2 26300.9550+; x64 or ARM64). Windows
Server and older Windows builds are not supported natively.

On **native Windows 11**, `tavi serve` runs on a private named pipe (proven
against a second Windows account in CI), private files use owner-only NTFS
access lists, the credential key can live in Windows Credential Manager, child
processes are bound to a Job Object, and commands, local MCP servers, plugins
and PDF/video children run inside Microsoft's MXC BaseContainer sandbox in an
interactive desktop session. Shell commands run in PowerShell (`pwsh.exe` if
installed, else Windows PowerShell 5.1) behind a fail-closed approval reader.
[WINDOWS](docs/WINDOWS.md) has the details and limits (including Session 0 and
brokered credential injection).

**WSL2** remains supported as a Linux fallback — for older Windows builds,
Windows Server, headless Session 0 services, or commands that need brokered
credential injection (TLS inspection). Inside WSL2, Tavi runs as Linux with
bubblewrap, with the Windows drives under `/mnt` closed to sandboxed commands
as other mounted drives are (attach a folder there to work in it). A CI job
covers it on demand ([SANDBOX](docs/SANDBOX.md#wsl2)). WSL1 cannot run the
sandbox. On WSL2 keep the data directory on the Linux filesystem (the default
`~/.local/share/tavi`): every command that opens it refuses one on a Windows
drive under `/mnt`. WSL stops a distribution soon after its last terminal
closes, `tavi serve` with it; `tavi doctor`, `tavi service unit` and
`tavi onboard` say which `.wslconfig` settings keep it running, until your
`.wslconfig` has them. On Windows, a `tavi serve` started over SSH says that clients
in that session cannot reach it: start it from the desktop or the logon task.

A 2–4 GB board runs Tavi too, with a model on it or on another computer
([Run Tavi on a small device](docs/use-cases/run-and-maintain/low-memory-devices.md)).

## Commands

| Command | What it does |
| :--- | :--- |
| `tavi onboard` / `setup` | Set up what is still open / go through every step again |
| `tavi start` / `stop` | Run Tavi in the background and open its page / stop it |
| `tavi serve` | Run the owner in this terminal |
| `tavi chat` / `ui` / `run` | Terminal UI / web canvas / one task per command; an install without the `terminal-ui` or `web-ui` pack (a core-only one has neither) says how to add it. A new chat whose message opens with `@name` runs as that agent (`tavi agents`); `tavi chat --private` starts a private chat without opening Home |
| `tavi remote connect` | Use the owner on another computer (a Mac mini, a server) from this one, over SSH |
| `tavi needs` / `approvals` / `answer` | What waits on you, and how to answer it |
| `tavi schedules` / `reminders` / `heartbeat` | Unattended work |
| `tavi channels` / `apps` / `mcp` / `plugins` | Channels, connected apps, MCP servers and plugins; `tavi plugins list` and `tavi doctor` also say which built-in plugins this install left out (`not installed`), and a routine or skill naming a tool of one says which pack to install. Settings → Advanced → Plugins reviews, adds and turns off plugins, saying what stops, and Stored keys beside it says what uses each key. In a prebuilt install, `tavi plugins available` lists every pack with its size and its cost as measured on each machine (marked `(noisy)` when that machine was busy), `tavi plugins install <pack>` adds one with the packs it needs, `tavi plugins remove <pack>` takes one out, and `tavi plugins install --rollback` goes back to the install before. A pack whose files were deleted by hand is installed again, a lock a stopped install left is taken over, a plugin this computer cannot run (the macOS-only desktop one on Linux or Windows) is neither listed nor advised, and every "not installed" refusal says `Install it with: tavi plugins install …` and exits `4` |
| `tavi memory` / `skills` | What Tavi remembers and the procedures it knows |
| `tavi models replace <connection>/<model> --with <model>` | Move every use of a model (defaults, roles, routines, heartbeats, chats) to another, after listing them and asking (chats that ran on a local connection stay put when the new model is remote); Settings → Models has a Replace button for models that retire |
| `tavi models sync` | With a free [Rhumb](https://rhumbdata.com) key (`RHUMB_KEY`), say which models in use retire or change, and what could replace them; `serve` checks daily, and `tavi doctor`, Settings → Models, the chat's model picker and `/models` show it |
| `tavi search` | The web search services: add, test, turn off, and `order` which is asked first (Settings → Abilities → Web search does the same) |
| `tavi doctor` / `logs` / `backup` / `uninstall` | Health, logs, backups, and removing Tavi |
| `tavi inspect` | Watch what the running owner does, as ids and numbers: each run, what a model call was given and cost, the memory a turn used and proposed, heartbeat ticks, routine runs and a device's decisions and load; never a prompt, reply or memory's words ([INSPECT.md](docs/INSPECT.md)) |

Every command has `--help` and takes `--format text|json`. The full reference
is [CLI](docs/CLI.md).

## Documentation

Every guide, grouped by what you came to do, is in
**[docs/README.md](docs/README.md)**. The ones most people start with:

| Guide | What it covers |
| :--- | :--- |
| [FEATURES](docs/FEATURES.md) | Everything Tavi can do, in one list |
| [How-to guides](docs/use-cases/README.md) | Short, illustrated guides, one task each |
| [CONCEPTS](docs/CONCEPTS.md) | The owner, chats, workspaces, memory, tools and the glossary |
| [FAMILY-HUB](docs/FAMILY-HUB.md) | Tavi for everyone at home: accounts, invites, an encrypted address, shared chats |
| [WEB-UI](docs/WEB-UI.md) / [TERMINAL-UI](docs/TERMINAL-UI.md) | The web canvas and the terminal chat |
| [CHANNELS](docs/CHANNELS.md) | Telegram, Gmail, Mailgun email and Discord |
| [LANGUAGES](docs/LANGUAGES.md) | Tavi in English or Bulgarian, and adding a language |
| [AUTOMATION](docs/AUTOMATION.md) | Schedules, reminders, to-dos, routines and agents |
| [SECURITY-MODEL](docs/SECURITY-MODEL.md) / [PRIVACY](docs/PRIVACY.md) | How tool calls are decided, and what leaves your machine |
| [PLUGINS](docs/PLUGINS.md) | Extending Tavi with tools, channels, providers and pages |
| [ARCHITECTURE](docs/ARCHITECTURE.md) / [DEVELOPMENT](docs/DEVELOPMENT.md) | How Tavi is built, and how to work on it |

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
Report security problems privately as [SECURITY.md](SECURITY.md) describes.
Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

MIT — see [LICENSE](LICENSE). Third-party components keep their own licences;
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<sub>Built by <a href="https://nannertech.com">Nanner Tech</a>.</sub>

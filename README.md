<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/banner-dark.png">
    <img src="docs/assets/brand/banner-light.png" alt="Tavi: your local-first personal agent, in the terminal, a web canvas, Telegram, Gmail and Discord" width="100%">
  </picture>
</p>

<p align="center">
  <img alt="Status: beta" src="https://img.shields.io/badge/status-beta-e9a62b">
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-1f6b55"></a>
  <img alt="Node.js 24.15 or later" src="https://img.shields.io/badge/node-%E2%89%A5%2024.15-1f6b55">
  <img alt="macOS, Linux and Windows 11" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows%2011-1f6b55">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-e9a62b">
</p>

# Tavi

Tavi is an open-source personal AI agent that runs on your own computer. You
talk to it in a terminal, in a browser, or from your phone over Telegram, email
and Discord, and it is the same agent everywhere: one memory, one set of
permissions, one list of things waiting on you.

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

- **Chat where you are.** A terminal UI (`tavi chat`), a web canvas
  (`tavi ui`), one-shot commands for scripts (`tavi run`), and Telegram, Gmail,
  Mailgun email and Discord for when you are away from your desk.
- **Work with your files and code.** Each chat has its own folder, or attaches
  one of yours. Tavi edits files with a diff you approve and runs builds and
  tests in a sandbox. The list beside the chat keeps your own chats, people, shared chats, devices and
  what runs by itself apart, and puts what needs you on top. A device there shows what it can do, what it
  measures and its firmware. A menu on each row renames, pins, shares,
  archives or starts it afresh. Give a chat a name, an icon and a purpose, and Tavi keeps to it there.
  A chat you are done with is archived, or deleted for good with its files and what it
  taught ([Web UI](docs/WEB-UI.md#deleting-a-chat)), there or with `tavi tasks delete`.
- **Use the web.** Search, fetch pages, or drive a real browser, by sight where
  a page needs it (a screenshot only when an action changed the page;
  `browser.visionMarks` chooses whether it carries ref badges). When a site
  needs a sign-in or a CAPTCHA, you take over the page and hand it back.
- **Read documents, photos, video and voice.** PDFs, scanned pages (English, and Bulgarian in a `bg` workspace) and forms;
  video frames, transcripts and movement, and voice messages you send from a
  channel or attach in the web chat, all processed locally; and the photos you attach or send from a
  channel, which the chat's model looks at (the web chat shrinks a phone's photo before it is uploaded, and its camera button takes one). A device's camera and your Mac's screen can read text and codes too, locally.
- **Connect your apps.** Google Calendar and Gmail, Todoist, Linear, Notion and
  any [MCP](docs/MCP.md) server, each with tools you review before a chat can
  use them. Settings → Apps has them beside your channels, each with a page of its own ([Apps](docs/APPS.md)).
- **At home, on every device** ([the guide](docs/FAMILY-HUB.md)). `tavi hub on` opens the web canvas to the
  computers, phones and tablets of your home network, where you sign in with a
  name and a password ([CLI](docs/CLI.md#tavi-hub)), and `tavi hub tailscale on` adds an HTTPS address that works away from home and lets a phone keep Tavi on its home screen and use its microphone and camera (or put [a reverse proxy of your own](docs/CLI.md#behind-a-reverse-proxy) in front). Add another device by scanning a QR code, see your devices, and sign one
  out from another. Settings → Access shows where Tavi can be opened from, and turns Tailscale on. Settings → People invites each person of the home with a link or
  a QR code ([Web UI](docs/WEB-UI.md#people)), and they choose their own password,
  name, language and time zone. Somebody you allowed on a messaging channel can be invited too, and keeps the chats and memory they have. Share a chat with some of them or with everyone ([Web UI](docs/WEB-UI.md#sharing-a-chat)): each message carries its sender's name, and nobody's private memory is used there. Everyone approves what their own chats ask, and what somebody you take out left is erased after 30 days. It is off until you turn it on, at setup or later. `tavi service unit --ui` keeps
  the page up after a restart of the computer ([OPERATIONS](docs/OPERATIONS.md#running-the-owner)). `tavi door on` opens a listener for the home's own small boards and sensors ([how to put some around your home](docs/use-cases/run-and-maintain/put-small-devices-around-your-home.md)), and `tavi device pair` lets one in with a code; a board with an id of its own is found on your network, or on a cable, and joined with the setup code on its label, then waits until you say what it is to be (Settings → Home devices, or `tavi device join`, `waiting` and `accept`, [DEVICE](docs/DEVICE.md#a-unit-that-joins-with-a-ticket)), can be given another network, or a new code for a lost label, over a cable, is told to erase what your home gave it when you remove it, gets its old place back when it joins again after a reset, finds Tavi again when its address changes, and takes a new certificate with no new set-up (`tavi door renew`), while one without Wi-Fi, such as an Arduino Uno, is plugged into the computer itself on macOS or Linux, says who it is once you have Tavi look at its port, and waits for you too (Settings → Home devices, or `tavi device plug`, [DEVICE](docs/DEVICE.md#a-board-on-a-cable)); a board on your network can carry the lines of others plugged into it ([DEVICE](docs/DEVICE.md#a-board-plugged-into-another-board)), the frames of a paired screen ([DEVICE](docs/DEVICE.md#a-screen-a-board-carries)), and the lines of a motion controller once it passed your check (`tavi device check-controller`, [DEVICE](docs/DEVICE.md#a-controller-a-board-carries)); what a board says it is waits for you to approve it (Settings → Home devices, or `tavi device show` and `approve`), and then its own chat is told what it is and it may report the air and light, whatever else it measures (soil moisture, a weight), whether somebody is there, its buttons and its battery: Home answers "How warm is it?" with what the device last measured, so does any other chat of yours, or another device's, that you let read it (Settings → Home devices, or `tavi device permit`, [DEVICE](docs/DEVICE.md#which-chats-may-read-a-device)), and each can have a device say something aloud where it stands, show a few words on its screen, look through its camera or do what it can of itself, once you said yes ([DEVICE](docs/DEVICE.md#having-a-device-say-show-look-or-do-something)), its head is pointed by name once that was said there, its arm moved only while somebody is there, and anybody there stops it ([DEVICE](docs/DEVICE.md#having-a-device-move)), how loud or bright one is you say in a chat, on its page or with `tavi device setting`, and one that was asleep has it once it wakes ([DEVICE](docs/DEVICE.md#what-a-device-is-set-to)), and the heartbeat says when one goes quiet or its battery is nearly empty ([DEVICE](docs/DEVICE.md#what-a-named-device-senses)); words typed on a board that has keys go to its device's chat, and the reply comes back to that board as text; one with a small screen shows the time, your reminders and what waits for your yes ([DEVICE](docs/DEVICE.md#words-typed-on-a-board)); ask a board with a camera what it sees, and it takes one picture for a local model to look at ([DEVICE](docs/DEVICE.md#what-a-named-device-sees)); hold the button of a board with a microphone and say it, in English or Bulgarian, once speech is set up on Tavi's computer (`tavi setup speech`), and it is heard there and nowhere else ([DEVICE](docs/DEVICE.md#talking-to-a-board)); one with a speaker says the reply aloud, until you press a button, and rings your timers ([DEVICE](docs/DEVICE.md#what-a-board-says-aloud)); each device has one chat for good, which starts fresh after a quiet spell and keeps what was said ([DEVICE](docs/DEVICE.md#devices-by-name)), and can have a language, a voice and tools of its own (`tavi device speech`, [DEVICE](docs/DEVICE.md#how-it-speaks)).
- **Let your chats write to each other.** Give a chat a short name, and another of yours can
  leave it a message, or ask it something and quote its answer: you are asked first, unless you let that chat do it ([CLI](docs/CLI.md#tavi-chats)). A device in another room
  can be asked too, and says its answer aloud there ([Device](docs/DEVICE.md#a-devices-chat-and-the-others)). In a home where several people have accounts it
  answers as the household, from nobody's own memory, reminders or private accounts, unless you give it to one person ([Device](docs/DEVICE.md#in-a-household)). Its buttons and sensors can stop or start something at another with no agent asked, by rules that you make or that its maker suggests ([Device](docs/DEVICE.md#what-a-device-sets-off-by-itself)).
- **Work without you.** Reminders, schedules, multi-agent research routines
  that publish cited reports, and a heartbeat that checks on things and tells
  you only what needs you.
- **Remember, with your say.** Tavi proposes memories and skills; nothing is
  kept until you approve it, and every answer can show what it drew on.
- **Start from an idea.** 65 ready-to-run everyday templates across 19 areas,
  from meal plans to job searches.
- **Languages.** English or Bulgarian: the canvas, the terminal, chat apps, the
  agent's replies and plugins follow the language you choose, and in a household
  each person may choose their own ([LANGUAGES](docs/LANGUAGES.md), [Use Tavi in Bulgarian](docs/use-cases/run-and-maintain/use-tavi-in-bulgarian.md)).

The [how-to guides](docs/use-cases/README.md) show each of these one task at a
time, with the real screens.

## Why Tavi

- **Local-first.** Chats, memory, credentials and settings live in one SQLite
  database in a data directory you own. Back it up, move it, delete it.
- **No telemetry, no account.** Tavi talks to the network only for what you
  configure ([PRIVACY](docs/PRIVACY.md)).
- **Any model.** OpenRouter, OpenAI, Anthropic, Gemini, a local Ollama, or any
  OpenAI-compatible endpoint, with separate roles for a main and a fast model.
  A local model needs a context of 64K tokens, or 16K with a short tool list (`tools.profile compact`): Ollama's own default is often 4K
  ([CONFIGURATION](docs/CONFIGURATION.md#failover)). On a local model, connection tests,
  heartbeat checks, the ideas run, meaning search and chat titles allow for its slower pace, and an
  embedding model is kept out of chat pickers and offered for meaning search instead. A model picked
  for one chat runs that chat only, leaving the default and the other roles alone, and the model is told
  which model it is, so a local one does not claim to be a cloud model.
- **Safe by default.** Risky tool calls wait for your approval. Content from
  the web or from other people marks a chat as untrusted, so its next outward
  action asks you first. Commands, plugins and file parsers run in an OS
  sandbox ([SECURITY-MODEL](docs/SECURITY-MODEL.md)).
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

## Quick install

On **macOS, Linux or WSL2**, install the latest release:

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh
```

On **Windows 11** (24H2 build 26100.9278+, 25H2 26200.9278+, or 26H2 26300.9550+, x64 or ARM64) in PowerShell:

```powershell
irm https://github.com/atanasster/tavi/releases/latest/download/install.ps1 | iex
```

Nothing has to be there before: the release's archive for your system (macOS,
Linux with glibc, or Windows 11, each on x64 or ARM64; about 130 MB) brings a
Node.js of its own. Both installers check it against the release's
`SHA256SUMS`, unpack it into one private tree (`~/.tavi/app` on macOS/Linux,
`%LOCALAPPDATA%\Programs\tavi\app` on Windows), and put `tavi` on your `PATH` (`~/.local/bin/tavi` or `%LOCALAPPDATA%\Programs\tavi\bin\tavi.cmd`), with Playwright and
Chromium for the browser tools. Releases are checked by HTTPS plus the
release's own `SHA256SUMS` and are not yet signed, so the check catches a
damaged or mismatched download but not a release altered at its source. By
default it installs every pack. On a small device, `TAVI_INSTALL_PROFILE=device` installs Tavi's core alone, and
`TAVI_PACKS=pdf,telegram` adds packs (each with the packs it needs; core is
always there):

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | TAVI_INSTALL_PROFILE=device TAVI_PACKS=pdf sh
```

On a first install, `TAVI_PACKS` alone installs core and the packs listed; a
pack the release does not have is refused, with the list of the ones it has.
Run the installer again to update: it keeps the packs
`~/.tavi/app/.tavi-install.json` lists and updates them all together;
`TAVI_PACKS` adds to them, and `TAVI_INSTALL_PROFILE` starts again from a
profile. (`TAVI_PROFILE`, the device preset `tavi serve` reads, does not choose
packs.) An install from before packs is updated as a full one, every pack
kept; to slim it, see
[Upgrading to packs](docs/OPERATIONS.md#upgrading-to-packs-and-slimming-an-install).
Your data directory is not touched. `TAVI_VERSION=0.6.3` picks a
release, `TAVI_HOME` and `TAVI_BIN_DIR` move the install (two installs side by
side each need their own), and `TAVI_SKIP_CHROMIUM=1` never downloads
Chromium with the install, and with npm leaves Playwright out too (as does an install without the `browser` pack). On Linux, `tavi doctor` names
any system library Chromium lacks (a stock WSL Ubuntu has none of `libnss3`), with
`sudo npx playwright install-deps chromium` ([BROWSER](docs/BROWSER.md)). The install
before an upgrade is kept, and `TAVI_ROLLBACK=1` goes back to it, downloading
nothing ([Going back](docs/OPERATIONS.md#going-back-to-the-release-before)).
An install that is interrupted (Ctrl-C, a closed terminal or SSH session) cleans
up after itself, and the next run takes over a lock an installer killed outright
left behind; a marker that cannot be read is repaired by `TAVI_PACKS`. An install
carries no other operating system's binaries, and the installer has new terminals
find `tavi` where no `PATH` has it yet, after saying so (`TAVI_NO_PATH=1` leaves
`PATH` alone). On a terminal a first install ends by starting Tavi
(`TAVI_NO_START=1` does not).

`TAVI_USE_NODE=1` installs with npm on your own Node.js `>= 24.15.0` instead,
at the third-party versions the release's `tavi-lock.json` pins and without
running any package's install script. So does an upgrade of an install made that
way (`TAVI_USE_NODE=0` moves it to the archive), and a system with no archive,
such as Alpine or a 32-bit one. Packs you choose are installed with the
archive's own npm.

To build from source instead:

```bash
git clone https://github.com/atanasster/tavi.git
cd tavi
pnpm install
pnpm run build
alias tavi="node $(pwd)/scripts/tavi.mjs"
```

Connect a model, then start the owner and open a chat:

```bash
tavi onboard     # pick a model; the other steps are optional
tavi serve       # the owner; leave it running
tavi chat        # in another terminal, or: tavi ui
```

`tavi onboard` first asks which language Tavi speaks to you in (English or
Bulgarian; Enter keeps English, see [LANGUAGES](docs/LANGUAGES.md)), then
whether you or your household will use it. The web canvas asks both in Welcome,
and has the language in Settings → Account too. It finds a
key in your environment or a local Ollama, and can sign you in to OpenRouter. Its optional steps include voice messages: with
`tavi serve` running, it installs whisper.cpp and FFmpeg with Homebrew and
downloads a speech model, so a voice message is transcribed on this computer.
For servers and scripts, `tavi setup --non-interactive`
does the same from flags, including `--local-only` and `--first-byte-timeout`
for a model server on your own network; a failed run is retried on the same
connection ([ONBOARDING](docs/ONBOARDING.md)). To start Tavi at
login, see [OPERATIONS](docs/OPERATIONS.md).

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
| Optional | Chromium | the browser tools and PDF reports; the first chat that opens a page downloads it, and so does `pnpm install` |
| Optional | FFmpeg, whisper.cpp | the video tools, and transcription of videos and voice messages (setup's Voice messages step installs both with Homebrew and downloads a speech model; or `brew install whisper-cpp ffmpeg` and a ggml model; on Linux the step prints the apt and whisper.cpp build commands; a recording in a chat's folder is transcribed by its path, in the workspace's language unless the chat names another; see [VIDEO](docs/VIDEO.md#voice-messages-and-other-audio)) |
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

**Small devices.** On a 2–4 GB board or mini-PC, `tavi serve --low-memory`
runs SQLite in-process with a small cache, `tavi config set tools.profile compact`
keeps a short tool list for a 16K local model, `tavi serve --profile device`
suits a board that speaks its replies (it answers under the voice prompt), `tavi service unit --model-server llama`
keeps the board's `llama-server` (or Ollama) running and started before the owner (run as a normal user,
`tavi service unit` renders a `systemctl --user` unit that runs as you; `--scope system --user <name>` for a
system one), and Tavi also runs under Bun. [Run Tavi on a small device](docs/use-cases/run-and-maintain/low-memory-devices.md)
walks through it.

**Physical agent.** A small board with a microphone and a speaker becomes
something you talk to, on its own local model: a sidecar program hears and
speaks (not shipped with Tavi yet), and the owner answers a spoken turn a
sentence at a time while the model still writes (short commands such as "look
left", "volume to six" or "pause the sensors" it reads itself, with no model), stops when you talk over it
(a "mm-hm" only pauses it, and the model remembers only what you heard), and
takes a spoken "yes" only for what a voice may approve, with a confirm button
for the rest. It answers in the language you speak, English or Bulgarian, says
a short filler such as "One moment." while a slow tool runs, says so when a
turn fails or it did not catch what you said, and stays muted across a
restart. Turning on `voice.shortFirstChunk`, and for English
`voice.speculativePrefill`, with `tavi config set` makes it start speaking
sooner; `voice.moodTag` lets the reply's own mood show on its face, and
`voice.ignoreDirections` (such as `130..160:tv`) keeps it from acting on the
television's words, with a microphone array that says where speech came from;
of two devices that hear you, the first to bring your words answers;
say "I wasn't talking to you" when it answers the television, and it proposes
that sector for you to approve.
`voice.hints` (such as `Zlatina~Slatina`) and approved `voice.hint.*` memories
tell its recogniser the names to expect; a hint that reads as an instruction is refused.
`tavi device simulate` tries the whole conversation with no hardware
(`--script` adds timing, talking over it, and sensor readings with their
details, such as `{"sensor": "audio.direction", "data": {"azimuthDeg": 45}}`), and `tavi device ui` opens its
web UI for setup and approvals, over SSH or on the local network. When the board
runs hot or short of memory, the owner asks its sidecar to ease off (`device.qos`,
which the simulator prints). A screen beside it shows the agent's face, the
captions and the approval it was asked, answered with a touch (`tavi device
simulate --display panel` tries one); an approval left unanswered never blocks the
next thing you say, which moves past it; a tablet on your network can show its face too, at `/display/` on the canvas's
address, paired once with `tavi display pair`, and a plugin can drive a screen that cannot draw, such as an e-ink frame. The agent can show a short message on a screen, or ask a question you answer with a tap or a word. [Talk to Tavi on a small device](docs/use-cases/run-and-maintain/talk-on-a-small-device.md)
walks through it, and [DEVICE.md](docs/DEVICE.md) covers the rest. With a
camera, it can look when you ask what it sees (on a local vision model it takes the
picture before the model is asked, so the model is asked once, and sizes the picture to
what `tavi models bench --vision` measured your board reads within `camera.glanceBudgetMs`; `tavi setup vision` names a small, permissively licensed vision model for the board's memory and prints how to fetch, check and serve it as a connection of its own bound to the `vision` role (on a 2 or 4 GB board the default too, which Home looks with), which also describes pictures for a chat whose model reads none; ask for a closer look,
or at one side of what it sees, and it asks the camera for that; its detector's objects ride along, and "is anyone there?" or "is the door open?" it answers from its sensors with no model) and greet whoever comes in
(never in its quiet hours, `sensor.quietHours`, which follow your heartbeat's
hours or default to 22:00–08:00), chime and say so when a smoke alarm or the
doorbell goes, and, with `sensor.decide on`, hold the doorbell until you are
off a call (`tavi device status --decisions` says what it decided and why);
what you stop it saying it waits longer to say again, and with `sensor.learn
on` it learns when you want it (`tavi sensor review` shows what it learned);
a board with a ranger, an IMU, a radar or a battery gauge reports them too (how far the
nearest thing is, a drop ahead, how it leans, a tap, which `sensor.onTap` can answer, a
fall, where a radar places people, its own battery);
Home hears in one line what its sensors measure, and the heartbeat keeps
what can wait until you are back (on your own computer too, from its idle time,
a call or Do Not Disturb with `sensor.os`, or from a Shortcut with `tavi sensor
report os.focus on`: [Let Tavi know when you are busy](docs/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy.md)),
a board of your own that watches a door, a leak, smoke, carbon monoxide or whether somebody is in tells
the home so, each with the room and the name you give it, and one that is not heard is never called closed or quiet
(it is no certified alarm: keep a detector that sounds by itself),
and it reads the Home Assistant entities you list, presence, doors and windows,
alarms and readings, with `tavi sensor source add home-assistant` (or from
Zigbee2MQTT's broker with no Home Assistant, `tavi sensor source add mqtt`, or
from a Matter server you run, `tavi sensor source add matter`):
[Connect your home's sensors](docs/use-cases/run-and-maintain/connect-your-homes-sensors.md).
List a Home Assistant camera by name (`tavi camera add home-assistant --entity camera.front_door
--name "front door"`) and Tavi can look through it when you ask, on a local vision model.
Its pictures go only to a model on a local connection:
[Give Tavi a camera](docs/use-cases/run-and-maintain/give-tavi-a-camera.md). With motors and a small controller board,
it turns, drives and points its camera when you ask: each move waits for its
button, and "stop" stops everything at once without the model, as does
lifting the device. A version 3 controller's head also moves a little on its
own, a nod as you finish speaking, a look toward your voice and a sway with
Tavi's own as it speaks, inside a small envelope (`expressive`, on by default); with `tavi config set motion.reflexes
faceVoice,stopOnPickup,expressive` it turns fully toward whoever speaks:
[Let Tavi move](docs/use-cases/run-and-maintain/let-tavi-move.md). If you write the board's firmware yourself
([DEVICE.md](docs/DEVICE.md#writing-a-controllers-firmware)), `tavi device check-controller /dev/ttyACM0` checks it against the protocol on the board and reports the
numbers Tavi relies on, how fast it stops and how soon it stops on its own when Tavi falls silent; for a screen on the board,
`tavi device check-display /dev/ttyACM0` checks it against the rules every screen keeps
([DEVICE.md](docs/DEVICE.md#writing-a-display)), asking you to tap or hold its cards and reading what comes back. A sidecar you write yourself, in any language, is checked the same way:
`tavi device check-sidecar` stands in for the owner on the device endpoint and checks the handshake, a turn, a
reconnect and an approval ([DEVICE.md](docs/DEVICE.md#conformance)). What a device you make declares of itself, the same on every unit, is a manifest
([DEVICE-MANIFEST.md](docs/DEVICE-MANIFEST.md)): `tavi device check-manifest <file>` checks one and prints its digest; what a small board and Tavi say to each other is in
[LINK.md](docs/LINK.md), and `tavi device check-link` holds a board's firmware to it, on your network or on a cable. To see how a sidecar eases off under load, start the
owner with `--simulate` and force the board's load with `tavi device simulate-qos minimal` (`tavi device status` shows the
load in force, the mute switch and what the controller reported); `tavi device simulate-clock --reset` puts a stepped clock back.

## Commands

| Command | What it does |
| :--- | :--- |
| `tavi onboard` / `setup` | Set up what is still open / go through every step again |
| `tavi serve` | Start the owner |
| `tavi chat` / `ui` / `run` | Terminal UI / web canvas / one task per command; an install without the `terminal-ui` or `web-ui` pack (a core-only one has neither) says how to add it. A new chat whose message opens with `@name` runs as that agent (`tavi agents`); `tavi chat --private` starts a private chat without opening Home |
| `tavi remote connect` | Use the owner on another computer (a Mac mini, a server) from this one, over SSH |
| `tavi needs` / `approvals` / `answer` | What waits on you, and how to answer it |
| `tavi schedules` / `reminders` / `heartbeat` | Unattended work |
| `tavi channels` / `apps` / `mcp` / `plugins` | Channels, connected apps, MCP servers and plugins; `tavi plugins list` and `tavi doctor` also say which built-in plugins this install left out (`not installed`), and a routine or skill naming a tool of one says which pack to install. Settings → Advanced → Plugins reviews, adds and turns off plugins, saying what stops, and Stored keys beside it says what uses each key. In a prebuilt install, `tavi plugins available` lists every pack with its size and its cost as measured on each machine (marked `(noisy)` when that machine was busy), `tavi plugins install <pack>` adds one with the packs it needs, `tavi plugins remove <pack>` takes one out, and `tavi plugins install --rollback` goes back to the install before. A pack whose files were deleted by hand is installed again, a lock a stopped install left is taken over, a plugin this computer cannot run (the macOS-only desktop one on Linux or Windows) is neither listed nor advised, and every "not installed" refusal says `Install it with: tavi plugins install …` and exits `4` |
| `tavi memory` / `skills` | What Tavi remembers and the procedures it knows |
| `tavi models replace <connection>/<model> --with <model>` | Move every use of a model (defaults, roles, routines, heartbeats, chats) to another, after listing them and asking (chats that ran on a local connection stay put when the new model is remote); Settings → Models has a Replace button for models that retire |
| `tavi models sync` | With a free [Rhumb](https://rhumbdata.com) key (`RHUMB_KEY`), say which models in use retire or change, and what could replace them; `serve` checks daily, and `tavi doctor`, Settings → Models, the chat's model picker and `/models` show it |
| `tavi search` | The web search services: add, test, turn off, and `order` which is asked first (Settings → Abilities → Web search does the same) |
| `tavi doctor` / `logs` / `backup` | Health, logs and backups |
| `tavi inspect` | Watch what the running owner does, as ids and numbers: each run, what a model call was given and cost, the memory a turn used and proposed, heartbeat ticks, routine runs and a device's decisions and load; never a prompt, reply or memory's words ([INSPECT.md](docs/INSPECT.md)) |

Every command has `--help` and takes `--format text|json`. The full reference
is [CLI](docs/CLI.md).

## Documentation

Every guide, grouped by what you came to do, is in
**[docs/README.md](docs/README.md)**. The ones most people start with:

| Guide | What it covers |
| :--- | :--- |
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

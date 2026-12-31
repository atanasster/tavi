# Operations

This page covers running Tavi day to day: where its data lives, keeping the
owner running, reading its log, checking its health with `tavi doctor`, keeping
the database and the chats' folders small, backing up, exporting and restoring,
starting over with `tavi reset`, and upgrading. For what the owner and the data
directory are, see [CONCEPTS.md](CONCEPTS.md); for settings, see
[CONFIGURATION.md](CONFIGURATION.md). [CLI.md](CLI.md) lists every flag.

```bash
tavi logs [--tail <n>]                         # the owner's own log (<data-dir>/logs/tavi.log)
tavi doctor                                    # composition, migrations, tools, models, health
tavi prune [--older-than <n>]                  # delete finished transport rows past a cutoff
tavi tasks folders prune [--older-than <days>] # move unused run folders to the trash
tavi backup --out <dir> [--include-credentials]   # snapshot while in use
tavi export --out <dir>                        # every table as NDJSON
tavi restore --from <dir>                      # restore a snapshot (keeps the replaced database)
tavi reset --yes                               # delete all data, as if tavi had just been installed
```

## Contents

- [The data directory](#the-data-directory)
- [Running the owner](#running-the-owner)
- [Running on a board](#running-on-a-board)
- [Using the owner from another computer](#using-the-owner-from-another-computer)
- [A schedule's webhook](#a-schedules-webhook)
- [Logs](#logs)
- [Health: tavi doctor](#health-tavi-doctor)
- [Keeping storage small](#keeping-storage-small)
- [Limits](#limits)
- [Backups](#backups)
- [Export](#export)
- [Restore](#restore)
- [Starting over](#starting-over)
- [The installer](#the-installer): what it does, and its settings.
- [Upgrading](#upgrading)
- [Architecture](#architecture)

## The data directory

The data directory is `--data-dir <path>`, else `$TAVI_DATA_DIR`, else your
user data directory: `$XDG_DATA_HOME/tavi` when that is set to an absolute
path, else `~/Library/Application Support/tavi` on macOS,
`~/.local/share/tavi` on Linux and `%LOCALAPPDATA%\tavi` on Windows. Use the same one for the owner and every
client.

| Entry | Holds |
| :--- | :--- |
| `tavi.sqlite` | The database: chats, tasks, memory, schedules, settings, approvals. |
| `artifacts/` | Stored files: screenshots, downloads, reports, archived conversation spans. |
| `chats/<workspace>/<task-id>/` | Each chat's working folder; `chats/.trash/` holds pruned folders for 7 days. |
| `credentials/` | The credential store, one 0600 file per reference. |
| `credentials.key` | The at-rest encryption key, or a reference to it in the OS keychain: from the first open of a new data directory where the keychain keeps the key, else once `tavi credentials encrypt` has run. |
| `provider-bindings.key` | The key that binds credential-backed providers to their approvals. |
| `web-providers.json` | Which web search and fetch providers are asked, in their order. |
| `plugins/` | Installed and approved plugins, with each worker's home. |
| `browser-profiles/` | The agent's browser profiles (cookies, sign-ins): in each workspace one for whoever set Tavi up, and a folder beside it with one for each other person. |
| `ui/` | Each workspace's session pins, archive and seen marks, as the web UI's sessions panel shows them: the main admin's in a file per workspace, and those of everyone else with an account in a folder beside it, a file per person. |
| `video/` | `analyzers.json`, your analyser models (`video/models`) and per-run scratch. |
| `sandbox/`, `sandbox-ca/` | The shell sandbox's state, and the certificate authority its proxy terminates credential hosts' TLS with (no command reads it). |
| `desktop/` | The desktop-control helper, built once on this Mac (only with `tavi.desktop` enabled; see [DESKTOP.md](DESKTOP.md)). |
| `logs/` | The owner's log, `tavi.log`, and its rotated files. |
| `backups/` | `pre-migration-<id>/tavi.sqlite`: the database as it was before the last release that migrated it first started, one copy, for [going back](#going-back-to-the-release-before). It keeps what you forgot after it was taken until the next such upgrade replaces it; delete the folder once the new release works for you. `tavi reset` deletes it. |
| `device-state/` | A device owner's own state (mode `0700`): the mute switch and sensor pause, what it learned, and its logs of spoken turns, sensor decisions and where speech came from ([DEVICE.md](DEVICE.md#the-device-endpoint)); under `named/`, each [device served by name](DEVICE.md#devices-by-name)'s mute switch and which chat is its own. |
| `speech/` | The models that boards at the door are heard and answered with, about 800 MB, and `speech.json`, which names them ([`tavi setup speech`](CLI.md#tavi-setup-speech)). It can be deleted and fetched again. |
| `matter/` | The keys to the home's lights and plugs, what their server knows of each, and the socket it answers Tavi at ([HOME.md](HOME.md#its-keys)). |
| `devices/` | The device folder of each device served by name. The devices themselves are in the database. A `devices.json` beside it is an earlier release's list of them, read once and left as it is. |
| `runtime/` | The running owner's discovery files. |
| `owner.lock`, `owner.process.json` | Ownership of the directory; see [Running the owner](#running-the-owner). |

## Running the owner

`tavi serve` owns the data directory; while it runs, other `tavi` commands are
its clients (see [CONCEPTS.md](CONCEPTS.md#the-owner)). It runs schedules,
reminders, the heartbeat, messaging channels and the six-hourly retention
sweep (daily under `--profile device`).

**In the background.** `tavi start` installs and starts the services below for
your own account, now or at every login, and `tavi stop` stops them
([CLI](CLI.md#tavi-start-and-tavi-stop)). What follows is for a service you
write yourself: a system one, or one with flags of its own.

**As a service.** `tavi service unit` renders a launchd (macOS) or systemd
(Linux) unit, or a Windows Task Scheduler logon task, that keeps `tavi serve`, and with it the scheduler, running
across reboots. Nothing is installed: the unit is printed (or written with
`--out`) for you to review and place. Pass the `serve` flags delivery needs
with `--serve-arg` (repeatable); every `--fs-root` among them, and the
`--log-dir`, becomes a `ReadWritePaths=` entry. The log files are created
`0600`. Neither systemd nor launchd rotates them: the owner empties either
once it passes 16 MiB (at start and hourly), leaving one line that says so.
Its own log, `logs/tavi.log`, is rotated apart.

```bash
tavi service unit \
  --serve-arg=--api-key-file --serve-arg=/etc/tavi/model.key \
  --log-dir ~/Library/Logs/tavi --out ~/Library/LaunchAgents/dev.tavi.serve.plist

# Name the format yourself, to start at login:
tavi service unit --kind launchd --out ~/Library/LaunchAgents/dev.tavi.serve.plist        # macOS
tavi service unit --kind systemd --scope user --out ~/.config/systemd/user/tavi.service   # Linux
```

On WSL2 the distribution stops soon after its last terminal closes, and the
unit with it, unless `.wslconfig` keeps it running ([SANDBOX](SANDBOX.md#wsl2)).
On native Windows `--kind task` renders a Task Scheduler logon task that starts
the owner when you log on, as you, never elevated ([CLI](CLI.md#windows-a-logon-task)).

The systemd unit runs `serve` as an ordinary user (`--user`, else the `sudo`
user, else a `tavi` account it says how to create; root only with
`--allow-root`), hardened, with a read-only system and the `--fs-root` folders
writable. `--scope user` renders a `systemctl --user` unit. A service may
not reach the OS keychain: a system unit and a launchd daemon have no login
session, and a user unit kept running with `loginctl enable-linger` finds the
keyring locked until you log in. Where `credentials.key` refers to the
keychain, every encrypted credential then fails `UNAVAILABLE`, so `tavi
service unit` warns on stderr; run `tavi credentials key --to-file` (as the
account that owns the keychain item) before installing the unit. The system unit
delegates its cgroup so the sandbox's children cannot take the owner down (see
[SANDBOX.md](SANDBOX.md)). The unit sets `TAVI_SERVICE=1`, under which
`--dev-plugin` is refused.

**The web UI as a service.** `tavi service unit --ui` renders a second unit,
`dev.tavi.ui`, that keeps `tavi ui --service` running beside the owner's.
After a reboot the web UI, and with the hub on its sign-in page, then answers
with no command typed. Install both, as the same account and with the same
`--scope` and `--data-dir`: the data directory is that account's alone.

```bash
# macOS
tavi service unit --ui --kind launchd --log-dir ~/Library/Logs/tavi --out ~/Library/LaunchAgents/dev.tavi.ui.plist
# Linux
tavi service unit --ui --kind systemd --scope user --out ~/.config/systemd/user/dev.tavi.ui.service
```

- It listens on one port: `--port`, else the hub's, 8790 unless `tavi hub on
  --port` chose another. While another program holds that port the service
  manager tries again, rather than serve at an address nobody knows. After
  changing the hub's port, restart this unit.
- It opens no browser and prints no sign-in link. With the hub off nobody can
  sign in without one: run `tavi ui` in a terminal for a link, which then
  listens on another port.
- It waits for an owner that is not up yet, so the order the two start in does
  not matter. When the owner comes back as another version of Tavi that it
  cannot talk to, it ends and the service manager starts the installed one.
- The systemd unit is started after the owner's (`--owner-label`), and
  stopped, started and restarted with it. It may write nothing on the disk but its log files.
- Its output goes to `tavi-ui.log` and `tavi-ui.err` in `--log-dir`, kept
  under 16 MiB as the owner's are. On Windows it is not kept.
- On a Mac a LaunchAgent starts when you log in. For one that restarts with
  nobody logged in, see [the unit's scope](CLI.md#scope-the-default-unit-is-login-scoped).

**The door as a service.** `tavi service unit --door` renders a third unit,
`dev.tavi.door`, that keeps [`tavi door serve`](CLI.md#tavi-door) running, the
listener for the home's own boards. Install it as the web UI's is, with
`--door` in place of `--ui`: all of the above holds for it but the port, which
`tavi door on --port` chooses and which it follows without a restart. Its log
files are `tavi-door.log` and `tavi-door.err`. It also writes in
`<data-dir>/devices`, where it keeps when the timers of a device run out. A
system unit rendered before Tavi did so has that folder closed to it: render it
again, or a timer is lost when the door restarts.

**The server for lights and plugs as a service.** `tavi service unit --matter` renders
`dev.tavi.matter`, that keeps [`tavi matter serve`](CLI.md#tavi-matter) running.
`tavi home find` and `tavi home add` install it the first time, `tavi start` starts it
with the others from then on, and `tavi stop` stops it. It writes in `<data-dir>/matter`
alone, and has a memory limit of its own, 1 GB. Two computers must never run it on
copies of one folder: the things would take each for the other.

**Shutdown.** `tavi serve` shuts down on Ctrl-C or `SIGTERM`: it stops
admitting, lets running turns finish within `--drain-deadline` (10000 ms), then
exits. It exits non-zero if the drain does not finish.

**After an unhandled fault.** An unhandled rejection or uncaught exception in
the owner is logged with its stack, and the owner drains the same way, releases
the data directory and exits `70`, so a service manager restarts it.

**After a crash.** An owner that crashed leaves `owner.process.json` in the
data directory. The next owner takes over once that process is gone, or once
its pid names a process started at another time (the record keeps the start
time, so a pid the system gave again does not block the start); it
recognises the machine by its platform machine ID, so a hostname change
(common on macOS when networks change) does not block the takeover. A record
from another machine refuses with exit `5` and names the file: remove it once
the process it names has stopped. A turn cut off by a crash shows in `tavi doctor`'s `strandedAdmissions` with the step that
settles it (`tavi recover`, a retry, or `tavi cancel`); the text report crosses **Stranded turns** for it, and
`tavi serve` logs one warning per such turn at start, which `tavi logs` shows.

**Evaluation owner.** `tavi serve --eval` starts an owner for the memory eval
only: no reminders, heartbeats, schedules, memory tick (digest, idle review,
vector backfill, consolidation) or messaging channels, and no task summaries.
The memory jobs run on demand (`tavi memory reindex | review-now |
consolidate-now`).

**Idle cost.** An idle owner sleeps until its next due work instead of
sweeping on timers: a reminder, a schedule's fire, an agent's wait deadline,
an approval round's expiry and a heartbeat's check each run when they fall
due, and anything written (a new reminder, an edited schedule) is planned for
within a second. Task summaries are written as each task ends. With nothing
due and no browser tab open, the owner calls its database about once a minute
or less, and its slow periodic checks (memory upkeep, the heartbeat's need
poll, file watchers, health samples, the sweeps' fallbacks) share one timer
that wakes the process once or twice a minute, so it costs a laptop little.
An owner with active routines keeps their bookkeeping on a 30-second beat, as
does one owing a routine's pause notice or holding a routine evaluation that
waits for its setup. Due work a sleeping laptop missed runs within 30 seconds
of waking.

**Low-memory and edge devices.** On small Linux/macOS devices (2–4 GB SBCs,
mini-PCs, or voice appliances), start the owner with `tavi serve --low-memory`
(or render a service unit with `tavi service unit --low-memory`). `--low-memory`
switches SQLite and directory ownership to `--persistence-mode in-process`
(eliminating the two extra worker V8 isolates), caps SQLite's page cache to
4 MiB (`TAVI_SQLITE_CACHE_KB=4000`), disables `mmap_size`
(`TAVI_SQLITE_MMAP_BYTES=0`), and skips the startup sandbox probe. Combine with
`NODE_OPTIONS="--max-old-space-size=192 --max-semi-space-size=2"`, `UV_THREADPOOL_SIZE=2`, `MALLOC_ARENA_MAX=2` (systemd), and
`tavi config set tools.profile compact` (a local model's chats have it already; plus `tavi system-prompt set --preset compact`)
to trim both daemon RSS (~38% lower) and turn-1 prompt tokens (about 90% smaller).
`tavi serve` can also run under Bun (`bun apps/cli/dist/executable.mjs serve --low-memory`),
which uses Bun's built-in `bun:sqlite` driver automatically unless
`TAVI_SQLITE_DRIVER=better-sqlite3` is set. See the step-by-step guide in
[Running Tavi on low-memory & edge devices](LOW-MEMORY.md)
and measure locally with `node scripts/profile-serve.mjs`. On a standalone
device (`tavi serve --profile device`), do not start `tavi ui` at boot: run it
when you need setup or an approval, and with `TAVI_PROFILE=device` in its
environment it stops once no tab has been open for 15 minutes
(`--idle-exit`).

## Running on a board

A board that runs Tavi as a device ([DEVICE.md](DEVICE.md), [LOW-MEMORY.md](LOW-MEMORY.md#the-device-profile)) runs for months with nobody at a terminal. What keeps it working:

- **Supervision.** The owner's device unit is `Type=notify` with a 30-second watchdog: the owner says it is ready once it serves, then pings every 15 seconds, so one that hangs is restarted (`Restart=always`); it has five minutes to start (`TimeoutStartSec=5min`), for a slow first start on an SD card. A release that fails at every start is tried five times in ten minutes (`StartLimitBurst=5`, `StartLimitIntervalSec=600`, every owner unit's), then left stopped, rather than restarted and writing its log forever: `systemctl status` says so, and [going back](#going-back-to-the-release-before) or `systemctl reset-failed <unit>` and a start begins again. At start it makes one background call that loads the default model and reads the voice prompt into its cache, so the first thing said after a boot does not wait for either; a chat that starts first takes the model from it.
- **Priorities and kill order.** The owner's unit for a device (`tavi service unit --user tavi --device-dir /run/tavi-device`) sets `OOMScoreAdjust=-500` and `CPUWeight=200`; the sidecar's (`tavi service unit --device`) sets `OOMScoreAdjust=-900`, `CPUWeight=500` and `LimitRTPRIO=20`, so its audio thread may run in real time without root. Under memory pressure the kernel then kills a vision detector, `tavi ui` and the model server first, the owner after them and the sidecar last: a device that stops thinking can still say so. What the owner starts (a sandbox, an MCP server, the browser, the PDF and video tools) shares its score, so it outlasts the model server too; on a board, keep those off or few. Leave your model server's own unit at the default score, and give it `Restart=always`: `tavi service unit --model-server llama --model-file <model.gguf>` (or `--model-server ollama`) renders one that does both, as an account of its own on loopback, ordered before the owner, that stops after 5 failed starts in 10 minutes (a missing model file, a model too big to load) rather than restart forever (`systemctl reset-failed <its label>.service` and a start start it again); render the owner's with `--after-unit dev.tavi.llama.service` so the first turn after a boot finds the model loaded.
- **Swap.** A 4 GB board with a model loaded has little room left: compressed swap in memory (`zram`, for example the `zram-tools` or `systemd-zram-generator` package, sized at half the memory) absorbs a peak without writing to the SD card. Avoid swap on the card itself.
- **The clock.** Reminders, routines and "what time is it" read the system clock, and a board with no real-time clock boots at the last time it saved until NTP answers. Install `fake-hwclock` (so it boots no earlier than it shut down), or fit an RTC module. The owner does not wait for the clock, so a board with no network still starts; `tavi doctor` warns while the clock is not synchronised. Under the device profile, reminders and schedules wait while the clock is not synchronised **and** reads earlier than the newest chat the owner stored, and the log says so once: a board with no network still fires them once its clock passes what it last saw.
- **Power and heat.** A Raspberry Pi on too weak a supply resets under load, and one that runs hot slows its CPU. `tavi doctor` reads the firmware's `get_throttled` (its file under `/sys`, else `vcgencmd get_throttled`, which needs the `video` group) and warns on a **Power** line about under-voltage, and on a **CPU** line about a capped frequency, throttling or the temperature limit, now or since boot. Use the board's own supply, and a heatsink or a fan.
- **Boot order.** The owner is ordered after `network-online.target` without waiting for it, and starts with or without a network; the sidecar starts after the owner and the sound system. Render the owner's unit with `--after-unit llama-server.service` (your model server's unit) so it starts after it, or give the model server's unit `Before=dev.tavi.serve.service`; otherwise the owner's first turns fail until it is up. A device with no network still starts: its local model, the clock from `fake-hwclock` and everything stored on the board need none.
- **Storage.** The device profile writes checkpoints per channel, and the retention sweep keeps the database small ([Keeping storage small](#keeping-storage-small)). Prefer eMMC or an SSD to an SD card, and keep the data directory on it. Two more cut what the card wears, and neither is set up by Tavi:
  - **The system journal in memory.** `Storage=volatile` in `/etc/systemd/journald.conf` (and `RuntimeMaxUse=` to cap it) keeps the journal's copy of the owner's output, and everything else the system logs, out of flash. The owner's own log, `<data-dir>/logs/tavi.log`, is still written to the data directory and survives a reboot.
  - **A read-only root with a data partition.** An overlay root (on Raspberry Pi OS, `raspi-config` → Performance Options → Overlay File System) keeps the system from being written at all; the data directory, the sidecar's models (`/var/lib/tavi-device`) and the compile cache then go on a partition of their own that stays writable, mounted before the owner starts. The unit does not move the compile cache: add `Environment=NODE_COMPILE_CACHE=<folder on that partition>` to it (a drop-in from `systemctl edit` on the owner's unit), or the cache sits in the overlay's memory and is rebuilt at each boot. An update is copied with the overlay off.
- **State across a reboot.** The device folder (`/run/tavi-device`) holds only the socket, the cookie and the discovery file, and a reboot empties it; the owner keeps its mute switch, what it learned and its logs in `<data-dir>/device-state`, so a device muted before a reboot is still muted after it. A switch file that cannot be read counts as muted. An owner upgraded from before this moves those files at its first start.
- **Updates.** A device updates when you choose: copy the release to it and follow [Upgrading](#upgrading); its speech models are fetched again only with `tavi device setup --manifest models.json`, which keeps each model only when its checksum matches.
- **More than one owner.** Two owners on one computer (two people's agents on one board, or a test owner beside the real one) each need a data directory and a device folder of their own (`--data-dir` and `TAVI_DEVICE_DIR`, or `tavi service unit --device-dir`), and each sidecar is pointed at its owner's folder. An owner started on a device folder another owner is serving is refused before it touches anything there, so the first keeps its sidecar; a socket left by an owner that crashed is still cleared. A device folder's socket path must fit a unix socket (100 bytes, the same limit as the data directory's, whose socket `TAVI_SOCKET_DIR` can put in a shorter folder that several owners may share): a longer one is refused at start with the path's length. Three things are not checked for you: give each owner its own `--motion-controller` and `--display-controller` (two owners on one serial line or socket both drive it), run a webhook channel's ingress in one of them only, or give each its own port (`tavi channels ingress --port`; both default to `127.0.0.1:8025`), and give each service unit its own `--label` (`tavi service unit --label …`): launchd and systemd refuse a second unit of the same name.

## Using the owner from another computer

Clients reach an owner through a socket its data directory names, so out of the
box they run on the owner's computer. `tavi remote connect` lets the clients
on another computer — your laptop, with the owner on a Mac mini or a server —
use it over SSH:

```bash
tavi remote connect brook@mini.lan
```

```bash
tavi chat --data-dir ~/.tavi-remote/mini.lan
```

It signs in with your own `ssh` (keys, agent and `~/.ssh/config`; a password
is asked in its terminal), forwards the owner's socket to a *mirror* directory
here (`~/.tavi-remote/<host>`), and keeps a copy of the owner's token there,
renewed whenever the owner restarts. Keep it running in a terminal of its own;
Ctrl-C disconnects. Every client then works as it does on the owner's
computer: `tavi chat`, `tavi ui` (the canvas on this computer's loopback),
`tavi run`, `tavi tasks` and the configuration commands, with
`--data-dir ~/.tavi-remote/<host>` or `TAVI_DATA_DIR` set to it.

- **Everything runs there.** Turns, tools, the browser, desktop control and
  every file a chat reads or writes are on the owner's computer, under its
  `--fs-root` folders. A client of a mirror sends no folder of this computer:
  a new chat works in its own folder there, and a folder you name is a path
  there (`~` is the SSH user's home; a relative path is refused).
- **Plugin pages come along.** The mirror keeps a copy of each plugin
  version installed there, so the canvas here shows a plugin's own pages and
  icons; installs and removals there are followed.
- **The mirror is not a data directory.** It holds no database. While the
  connection is down, clients say they cannot reach the owner rather than
  opening it, and `tavi serve` refuses it.
- **Same version on both sides.** Upgrade and restart the owner, then the
  clients, together: a client refuses an owner that speaks another IPC
  protocol.
- **Who can use it.** The token copy is private to your user here (`0600`, in a
  `0700` directory). Anyone who can act as your user on this computer can use
  the owner while it is connected, as anyone who can act as that user there
  can. Nothing listens on the network: the only way in is your SSH sign-in.
- The owner's computer must run macOS or Linux. Options and every refusal:
  [`tavi remote`](CLI.md#tavi-remote).

## A schedule's webhook

A schedule's webhook (`tavi schedules webhook <schedule> on`, off by default;
see [AUTOMATION.md](AUTOMATION.md)) is answered by the channels' webhook
listener, which binds `127.0.0.1` on the `tavi channels ingress` port. Nothing
outside the machine reaches it until you expose it, and Tavi opens no port of
its own beyond that listener: while any schedule's webhook is on, `tavi serve`
keeps the listener open even with no channel, and closes it after the last is
turned off.

- **Exposing it.** Put an HTTPS reverse proxy or a tunnel in front of the
  listener and forward only `/hooks/schedules/*` (and `/hooks/*` and `/i/*` if
  channels use them). Set the public address with `tavi channels ingress
  --public-url https://…`; the address may carry a path, which the listener
  takes with or without. Do not bind the listener to a public interface
  directly: plain HTTP carries the bearer secret in the clear.
- **Secrets.** The secret and its signing key are printed once by `on` or
  `rotate`. The database keeps only the secret's SHA-256, and the signing key
  encrypted with the credential key (`<data dir>/credentials.key`, which a
  copy of the database alone does not carry), so the database by itself can
  neither send a bearer call nor sign one. A signing key is made only while
  the credential store is encrypted (`tavi credentials encrypt`); without one,
  only bearer calls are taken, and a `rotate` after encrypting makes a signing
  key. Store both in the calling system's secret store, and rotate them
  (`tavi schedules webhook <schedule> rotate`) when they may have leaked or
  someone with them leaves; the old ones are refused at once.
- **Limits.** One fire a minute and 12 an hour per schedule, 8 KiB a call;
  past either is refused and counted in the schedule's history as
  `webhook-refused`. Failed calls (a wrong secret or signature, a body over
  the cap) are also counted per sending address (a burst of 10 a minute);
  once that is spent, a call with neither the secret nor fresh signature
  headers is refused before its body is read, while a bearer or signed call
  is still checked and charged only if it fails. Behind a reverse proxy on
  another machine every caller shares the proxy's address, so unauthenticated
  callers share one burst, unless you name it with `tavi channels ingress
  --port <port> --trusted-proxies <ip or CIDR range>`; then, as behind a proxy
  on loopback, each caller is counted by the address the proxy forwards in
  `X-Forwarded-For`. A good call whose fire started no run (`409`) uses none of the
  hour's 12. The counts are the running owner's and start again after a
  restart.
- **Logs.** A refused call is logged with its schedule and cause, at most
  once per schedule every 5 seconds with the count since; neither the
  secret nor the body is ever logged or stored.

## Logs

`tavi serve` writes its JSON log to stderr and to `<data-dir>/logs/tavi.log`,
rotated by size. A field whose name looks secret (`token`, `apiKey`,
`password`, `authorization`…) is written as `[redacted]` at any depth, and
every string value, the message included, has secret-shaped text masked: an
`Authorization` or API-key header, a quoted `"access_token": "…"`, a
`key=`/`token=` parameter, a URL's OAuth `code=` and a `Bearer`/`Basic`
token. A logged error keeps its name, message, fields and cause.

| Flag | Meaning | Default |
| :--- | :--- | :--- |
| `--log-file <path>` | Write the log here as well as stderr | `<data-dir>/logs/tavi.log` |
| `--log-rotate-bytes <n>` | Rotate at this size (at least 1024) | 5242880 |
| `--log-keep <n>` | Rotated files kept, 1–20 | 3 |

```bash
tavi logs                  # the newest 200 lines, newest last
tavi logs --tail 50
tavi logs --file <path>    # read another log file
tavi logs --format json
```

## Health: tavi doctor

`tavi doctor` reports the runtime's composition, SQLite migration status,
available tools, model connection health and capability availability. With
`tavi serve` running it asks the live owner; without one it opens the database
directly, needs no model credentials, and runs no plugin code (each enabled
plugin is verified against its approved hash and reported, not imported). It
exits `0` when admission is open and dependencies are healthy, and `4` when
unavailable.

Offline, `tavi doctor` checks the database with SQLite's quick check (`PRAGMA
quick_check`); `tavi doctor --deep` runs the full `integrity_check`, which also
checks every index against its table and takes longer on a large database. A
running owner skips the check either way, since it would hold up its event loop.

Sections worth knowing:

| Section | Says |
| :--- | :--- |
| `node` | The Node.js version answering, the supported floor and whether it is met. |
| `integrity` | SQLite's verdict on the database: `mode` (`quick`, or `full` with `--deep`), `ok` and `problems`; `checked: false` from a running owner. |
| `runtime.board` | Under the device profile on Linux: `clockSynced` (from `timedatectl`) and, on a Raspberry Pi, `power.now` and `power.sinceBoot` (from the firmware's `get_throttled`: `under-voltage`, `frequency-capped`, `throttled`, `soft-temperature-limit`). The text report warns about under-voltage on its Power line and about the rest on its CPU line. |
| `health` | The running owner's resident memory, open file descriptors (open handles on Windows) and child processes, sampled every 10 minutes and kept in memory for a day: `now`, `windowStart` (6 hours back) and `growth`, each that more than doubled over 6 hours and stayed there, with a `warning`. The Command Center's Activity view shows the same warning. Offline: `running: false`. |
| `sandbox`, `sandbox.limits` | Whether the shell sandbox works, what it cannot enforce on this platform, and how its limits are applied. |
| `browser`, `browserSessions` | How the browser is bounded; how many sessions are open or inactive. |
| `pdf` | Whether the PDF tools are on (and every workspace where they are off), the OCR add-on, and how the parser runs. |
| `video` | FFmpeg, and each analyser chain with why an entry cannot run. |
| `webSearch` | Whether `web_search` is offered (a provider is enabled) and whether the default workspace still holds the seeded allow rule that lets a search run without asking; once removed, it is never seeded again. |
| `mcp` | MCP servers, their state, the tool budget and the sandbox check. |
| `memory` | Memory settings, provider, digest, idle review, consolidation and hybrid recall, as counts only. |
| `taint` | The taint mode in force and the calls it asked, or would have asked, in the last 7 days; a `warning` when the mode is `observe` or `off` (the owner also logs it at start). |
| `scheduledWork` | The default workspace's schedules and routines this calendar month, in its zone: `tokens`, `usd` (`unknown` when a call had no price sheet), and `budget` and `percent` when `scheduled.monthlyTokenBudget` is set; a `warning` from 80% of it. |
| `routineReports` | Every published routine report hashed in full against what was published: `checked`, `damaged`, and for a damaged one its run, artifact and `problem` (`missing`, `size` or `hash`) with a `warning`. The owner's start only checks each file is there at its recorded size, so a report changed in place is found here, or refused when it is opened or delivered. |
| `pluginRegistry` | Every plugin with its phase. |
| `strandedAdmissions` | Turns cut off by a crash, with the remedy for each. |
| `chatMeasurement` | Local usage and prompt-cache measurement by chat kind; never sent anywhere. Its `prefixChurn.folds` and `chatsWithFold` count stage-2 folds: each one re-sends a chat's history after the system text, so on a model whose window the catalog knows, few folds per chat is the goal. A chat whose model reports cache reads folds later (up to 128,000 tokens instead of 64,000), and a model with no known window folds at 32,000 tokens (6,000 on a local connection). Its `usageBySite` shows token and prompt-cache use per call site over the last 30 days. |

[CLI.md](CLI.md#tavi-doctor) describes every field.

## Keeping storage small

What grows, what keeps it in check, and how to change it:

| Data | Kept | Change it with |
| :--- | :--- | :--- |
| Model requests | a task's newest 10 whole; older ones keep usage, cost and a hash | `tavi config set models.keptRequests <0-1000>` |
| Checkpoints | a chat's newest 20 | fixed; `TAVI_CHECKPOINT_BLOBS=1` makes each smaller (stored per channel) |
| Transport rows (inbox, held messages, outbox, mailbox, waits) | 30 days once finished; held messages from unbound senders capped at 20 per sender and 5,000 in all | `tavi prune --older-than <days>` |
| Artifacts (screenshots, downloads, archived output) | until removed; never a `pending` one or a report PDF | `tavi prune --include-artifacts`, `serve --retention-sweep-artifacts` |
| Routine runs | kept; old runs drop a duplicate revision snapshot | (automatic) |
| Browser history | 30 days | (automatic) |
| Videos and voice messages from channels, mail or the web | 30 days | `tavi config set video.keepDays <days>` |
| Chats' folders | 2 GB each, 20 GB together, 1 GB free floor; pruned folders 7 days in the trash | `serve --folder-cap`, `--chats-cap`, `--free-space-floor`; `tavi tasks folders prune` |

The owner runs its sweep every six hours; each row is explained below.

**Model requests.** Each model call is recorded for cost and usage, but only a
task's newest 10 calls keep the whole request they sent (useful when debugging
a reply); older calls keep their usage, cost, ids and a hash of the request.
Change the number per workspace with
`tavi config set models.keptRequests <0-1000>` (`0` keeps none once a call
ends).

**Checkpoints.** Every turn deletes all but a chat's newest 20 checkpoints, and
`tavi serve`'s six-hourly sweep returns freed space to the disk.
`TAVI_CHECKPOINT_BLOBS=1` in `tavi serve`'s environment (off by default, on
under `--profile device`; `0` turns it off there) stores each checkpoint per
channel, so a step writes only the channels it changed: about half the
checkpoint bytes in a long chat. Turning it off again reads
what it wrote; a downgrade to a build without it is refused, as after any
migration. See [ASYNC-PERSISTENCE.md](ASYNC-PERSISTENCE.md#checkpoints-and-ownership).

**Transport rows.** `tavi prune` deletes finished transport rows older than a
cutoff: processed inbox messages, held messages from senders with no binding
(never a bound sender's, nor one being admitted), resolved outbox sends,
delivered, expired or rejected mailbox envelopes, and settled wait intents.
Held messages from unbound senders are also capped as they arrive: the newest
20 per sender on a connection and 5,000 in all. `serve` runs the same
sweep every six hours with the default window; the command is for running it
now or seeing what it would do.

```bash
tavi prune                       # rows older than 30 days
tavi prune --older-than 7 --dry-run
tavi prune --include-artifacts   # also artifacts past the window
```

Tasks, effects, approvals, reports, artifacts and the database's own history
are the audit trail and are left alone; so is an inbox row a task has not
processed yet. `--include-artifacts` also deletes screenshots, downloads and
archived tool output past the window, but never a `pending` artifact and never
a report PDF a report row references. `serve --retention-sweep-artifacts` lets
the six-hourly sweep do the same.

**Routine runs.** A routine's runs and ledger are kept. Expired prompt and
evidence details are pruned by each run's saved retention, and a settled run
older than 30 days, outside its routine's 50 newest, drops its copy of the
revision snapshot it ran under when that copy is the revision's own, byte for
byte ([AUTOMATION.md](AUTOMATION.md#agent-routines)); the owner's sweep and
`tavi prune` both do it.

**Browser history.** The owner deletes browser sessions older than 30 days,
with their thumbnails, on its six-hourly sweep, whatever
`--retention-sweep-artifacts` says.

**Videos and voice messages.** A video or voice message taken from a channel,
mail or the web is deleted after `video.keepDays` (30); a video's frames stay
with the chat.

**Chats' folders.** Each chat's folder has a budget (2 GB each, 20 GB
together; `serve --folder-cap`, `--chats-cap`) and the owner refuses writes
below 1 GB free on the data directory's disk (`--free-space-floor`). With the
owner stopped, `tavi tasks folders prune` moves runs' folders unused for 30
days (`--older-than`) into `chats/.trash/`; a Home's, a side chat's or any one
chat's folder is pruned only with `--chat <task-id>` (deleting a chat deletes
its folder). It skips a chat whose turn is
in progress or whose folder settings cannot be read, and, by age, a folder a
side chat reads. It prints its plan and asks first (`--yes` off a terminal,
`--dry-run` to look only). The trash is deleted after 7 days, when a later
prune runs or an owner starts, and counts toward the 20 GB. See [CONCEPTS.md](CONCEPTS.md#folder-budget) and
[WORKING-FOLDERS.md](WORKING-FOLDERS.md).

**Derived files.** PDF page previews, and a video's frames, sheets and pose
overlays, are tagged with what made them and the source each was made from, so
forgetting a chat removes them, and erasing a message, an upload or a sender
removes what was derived from its videos.

## Limits

**Tool budget.** A workspace lists at most `128 − (other tools + 1) − 16` MCP
tools. The six built-in PDF tools lower that limit by six whether or not
`pdf.enabled` is on, and the video tools (`video.info`, `video.frames`,
`video.pose`, `video.view`, `video.transcribe`), offered where FFmpeg is
installed, take five more whether or not `video.enabled` is on, and
`audio.transcribe`, offered with or without FFmpeg so a voice message can be
answered with what is missing, one more. A workspace at
its MCP limit gets a `budget` notice at start, and a server that no longer fits
waits behind search under `auto` (see [MCP.md](MCP.md)).

## Backups

```bash
tavi backup --out <dir>                        # must be empty unless --force
tavi backup --out <dir> --include-credentials
tavi backup --out <dir> --no-artifacts
```

A backup is safe to run while `tavi serve` owns the directory: the database is
copied with SQLite's own consistent-snapshot operation, not as files a live
write could be halfway through. A manifest records what the snapshot contains,
so a restore is never read as "everything came back": its `includes:` line and
the manifest name only what was copied (no `artifacts/` before there are any).
`<dir>` must be outside the data directory, as a restore requires; one inside
it is refused before anything is written. A damaged `web-providers.json` stops
the backup with one line naming the file.

A backup carries:

- the database;
- artifacts (unless `--no-artifacts`);
- approved plugins (`plugins/`, with each worker's home but not its
  `home/cache/`; a SQLite store there is snapshotted whole, even while its
  worker writes it);
- `web-providers.json`;
- the chats' working folders (`chats/`, without each folder's `.tmp/` and
  `.home/` or the prune trash; a link is copied as a link, never followed, and
  the backup names the folders' size);
- the keys to your home's lights and plugs (`matter/`, 0600), where it has any
  ([HOME.md](HOME.md#its-keys)): copied while nothing is written to them, and they
  open on any computer;
- with `--include-credentials`, the credential files (0600).

It never carries the credential key (`credentials.key`): back it up apart,
as without it encrypted credentials cannot be read. In a new data directory
that file is usually only a reference to a key in the OS keychain (`tavi
credentials key` says which), and copying it saves nothing: a restore on
another machine, or after the keychain item is lost, cannot read a single
credential. Before backing up a directory whose credentials you want back
anywhere else, move the key into the file:

```bash
tavi credentials key --to-file    # same key, written 0600 into credentials.key; keychain item deleted after
```

Nothing is re-encrypted and the key is never printed. Back up `credentials.key`
apart from the snapshot, and on restore put it back beside `credentials/`
(`0600`): the values read with no keychain at all. `tavi credentials key
--to-keychain` moves it back into the keychain on the new machine if you want
it there. The provider binding key
(`provider-bindings.key`) is never copied either, so after a restore,
credential-backed providers need fresh binding approvals. Browser profiles,
logs and `video/` are not backed up. Host folders a chat attached are yours to
back up: backups and exports hold them by their full paths only.

## Export

`tavi export --out <dir>` writes every application table to
`<dir>/<table>.ndjson`. It is the portable half of a backup: a snapshot restores
this build's schema, while an export can be read by anything. It is read-only,
so it is safe while `tavi serve` runs. Exports keep host paths: each chat's
host folders are held by their full paths, in its folder record and its
checkpoints, while `tavi tasks history <task-id>` carries no folder at all.
Password hashes and the digests of sign-in tokens and links are left out; a
backup's database holds them, so keep one as privately as the data directory.

## Restore

```bash
tavi restore --from <dir>
```

The snapshot is validated before anything moves: it must carry a migration
ledger, and every migration it records must be one this build ships (a
snapshot from a newer build is refused). The existing database is moved aside,
never deleted, so a wrong snapshot is recoverable; so are the current
`artifacts/`, `matter/`, `plugins/` and `chats/` when the snapshot carries them (one it
does not carry is left as it is), each moved to `<name>.pre-restore-<time>` and
named in the output. Restore needs the data directory to itself and refuses
while `tavi serve` owns it, and while the server for the home's lights and
plugs runs, which `tavi stop` ends too.

**A restore never brings back memory you forgot.** It carries the replaced
database's deletion journal (ids only, no text) into the restored one, and the
next start forgets each record it names again before the first turn (its text,
vectors, search entry and card rows). The restore says "N forgotten memories
stay forgotten" (nothing when there are none). If the replaced database is corrupt, it is moved aside and the
restore still completes, saying that forgotten memories could not be checked
and anything forgotten after the snapshot time may be back. Chat history you
forgot after the backup is not journaled and comes back with it (a private
chat's is forgotten again by the next sweep).

**Everyone signs in again after a restore**, and a link made before it no longer
works: a device signed out since the backup would otherwise be signed in again.
Passwords, roles and removed people are as they were in the backup.

**Bindings after a restore.** Replacing the secret behind an unchanged
credential reference (for a model connection, a search provider or a plugin
instance) is a new binding, whose grants and routine pins must be approved
again. A model connection that a plugin instance published is removed with that
instance: at the next start once the instance leaves the plugin's
configuration, and at once when its plugin is disabled, rejected or removed.

## Starting over

`tavi reset --yes` (or, with the hub off, Settings → Advanced → **Delete everything**) deletes the
database, artifacts, every chat's working folder (`chats/`; files in host
folders a chat attached are not touched), credentials and their key, installed
plugins, the web-search choice, messaging settings, the agent browser's
profiles (its cookies and sign-ins), UI preferences, logs, the database's
copy from before the last upgrade (`backups/`), a device owner's state
(`device-state/`), the devices served by name (`devices/`, and an earlier release's `devices.json`),
the speech models (`speech/`), which `tavi setup speech --yes` fetches again, and the
keys to the home's lights and plugs (`matter/`), each of which is told first that it is
nobody's now. Those that did not answer are named: by the command, or with `tavi serve`
running in what that prints, the service's log. It refuses, before anything goes, while
their server runs as something else than your own account's service.

Nothing is moved aside, so run `tavi backup` first if you may want any of it.
With `tavi serve` running, the owner stops, deletes and starts again by itself;
otherwise the directory is reset in place. Only files Tavi writes are deleted:
anything else in the data directory (your `video/` analyser setup, for one) is
left and named. A chat's folder a toolchain left read-only is deleted too; one
that still cannot be stops the reset before the database, naming it, so running
it again finishes.

## The installer

The command is in the [README](../README.md#quick-install); this is what it
does and what can be set.

The release's archive for your system (macOS, Linux with glibc, or Windows 11,
each on x64 or ARM64; about 130 MB) brings a Node.js of its own. What else a
system needs is in the [README](../README.md#requirements). Both installers check it against the release's
`SHA256SUMS`, unpack it into one private tree (`~/.tavi/app` on macOS/Linux,
`%LOCALAPPDATA%\Programs\tavi\app` on Windows), and put `tavi` on your `PATH`
(`~/.local/bin/tavi` or `%LOCALAPPDATA%\Programs\tavi\bin\tavi.cmd`). The
browser for the browser tools (about 300 MB) is downloaded when a chat first
opens a page, except on a Raspberry Pi. On Linux a first install asks before it
adds, with your package manager and `sudo`, what the sandbox needs there
(bubblewrap, socat and ripgrep). Releases are checked by HTTPS
plus the release's own `SHA256SUMS` and are not yet signed, so the check
catches a damaged or mismatched download but not a release altered at its
source. By default it installs every pack. On a small device,
`TAVI_INSTALL_PROFILE=device` installs Tavi's core alone, and
`TAVI_PACKS=pdf,telegram` adds packs (each with the packs it needs; core is
always there):

```bash
curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | TAVI_INSTALL_PROFILE=device TAVI_PACKS=pdf sh
```

On a first install, `TAVI_PACKS` alone installs core and the packs listed; a
pack the release does not have is refused, with the list of the ones it has.
To update, `tavi stop`, run the installer again, then `tavi start`: it keeps the packs
`~/.tavi/app/.tavi-install.json` lists and updates them all together;
`TAVI_PACKS` adds to them, and `TAVI_INSTALL_PROFILE` starts again from a
profile. (`TAVI_PROFILE`, the device preset `tavi serve` reads, does not
choose packs.) An install from before packs is updated as a full one, every
pack kept; to slim it, see [Upgrading to
packs](#upgrading-to-packs-and-slimming-an-install). Your data directory is
not touched. `TAVI_VERSION=0.6.4` picks a release, `TAVI_HOME` and
`TAVI_BIN_DIR` move the install (two installs side by side each need their
own), and `TAVI_SKIP_CHROMIUM=1` never downloads Chromium with the install,
and with npm leaves Playwright out too (as does an install without the
`browser` pack). On Linux, `tavi doctor` names any system library Chromium
lacks (a stock WSL Ubuntu has none of `libnss3`); `sudo ~/.tavi/node/bin/node
~/.tavi/app/node_modules/playwright/cli.js install-deps chromium` installs
them, or `sudo npx playwright install-deps chromium` in an install made with
npm ([BROWSER](BROWSER.md)). The install before an upgrade
is kept, and `TAVI_ROLLBACK=1` goes back to it, downloading nothing ([Going
back](#going-back-to-the-release-before)). An install that is interrupted
(Ctrl-C, a closed terminal or SSH session) cleans up after itself, and the
next run takes over a lock an installer killed outright left behind; a marker
that cannot be read is repaired by `TAVI_PACKS`. An install carries no other
operating system's binaries, and the installer has new terminals find `tavi`
where no `PATH` has it yet, after saying so (`TAVI_NO_PATH=1` leaves `PATH`
alone). On a terminal a first install ends by starting Tavi (`TAVI_NO_START=1`
does not).

`TAVI_USE_NODE=1` installs with npm on your own Node.js `>= 24.15.0` instead,
at the third-party versions the release's `tavi-lock.json` pins and without
running any package's install script. So does an upgrade of an install made
that way (`TAVI_USE_NODE=0` moves it to the archive), and a system with no
archive, such as Alpine or a 32-bit one. Packs you choose are installed with
the archive's own npm.

## Upgrading

1. `tavi stop`, or stop `tavi serve` where you run it yourself.
2. `tavi backup --out <dir>`.
3. Install the new build.
4. `tavi start`, or `tavi serve`; Tavi applies new migrations.
5. Restart any other long-running client, such as a `tavi ui` or `tavi chat` of your own.

With the prebuilt installer (`install.sh` on macOS/Linux/WSL2, `install.ps1` on
Windows 11; [README](../README.md#quick-install)),
step 3 is running it again with the same `TAVI_HOME` (default `~/.tavi` on
POSIX, `%LOCALAPPDATA%\Programs\tavi` on Windows). It builds the new release
in `$TAVI_HOME/app.new` and swaps it in only once it is complete, so a failed
install leaves the one before it working; one install into a home runs at a
time. An install that is stopped (Ctrl-C, a closed terminal or SSH session,
`kill`) stops the npm it started and removes its unfinished `app.new`, its
download folder and its lock; a lock whose installer is gone (killed outright,
or the machine went down) is taken over by the next run, which says so. It installs the packs `$TAVI_HOME/app/.tavi-install.json` lists (an
install from before that file gets every pack of a full install), and every one of them at the
new version: packs of two releases are never mixed. `TAVI_PACKS` adds packs,
and `TAVI_INSTALL_PROFILE` starts again from a profile (`device` is core
alone); `TAVI_PROFILE`, the runtime's device preset, does not change them. A
marker that cannot be read stops the upgrade until you set one of the two:
`TAVI_PACKS` then installs core and those packs, and either repairs the marker. An
install stopped between its two renames, leaving no `app`, is finished or
undone by the next run before it does anything else. On a device, `TAVI_HOME`
and `TAVI_BIN_DIR` are all it needs; an install made with npm also needs the
Node it runs on first on `PATH`.
The install it replaced is kept in `$TAVI_HOME/app.old`, one generation.
Binaries npm brings for other operating systems are left out: on macOS and
Linux the Windows sandbox engine's executables (`@microsoft/mxc-sdk`, about
117 MB, used only on Windows) and node-pty's Windows prebuilds (about 58 MB);
on Windows node-pty's macOS ones. `install.ps1` adds `$TAVI_BIN_DIR` to your
user `PATH` only when no `PATH` has it yet, and `install.sh` adds one line to
the file your shell reads (`~/.zshrc`; `~/.bashrc`, on a Mac the login shell's
`~/.bash_profile` or the one you have; `~/.config/fish/conf.d/tavi.fish`; else
`~/.profile`). Each says so first, and `TAVI_NO_PATH=1` leaves `PATH` alone (for
a test install, say). `tavi uninstall` takes it out again. On a terminal, a first
install ends with [`tavi start`](CLI.md#tavi-start-and-tavi-stop);
`TAVI_NO_START=1` leaves that to you, and an upgrade says how to start it.
A release that ships `tavi-lock.json` (checked against `SHA256SUMS` like
every other file) is installed from it: the third-party packages are the
versions resolved when the release was packed, not the newest ones on the day
you install, so two installs of one release are the same. Playwright, added
for the browser tools after the install, is the one exception: it takes the
newest version its range allows.

The first start of a release that adds migrations copies the database first,
to `<data-dir>/backups/pre-migration-<id>/tavi.sqlite` (SQLite's own consistent
copy; the copy an earlier upgrade made is replaced), so step 2 is no longer the
only way back. The migrations then run in one transaction: a release whose
migration fails leaves the database as it was. A copy that cannot be made (a
full disk) stops the start and names the folder; nothing is migrated without
one.

### Removing Tavi

`tavi uninstall` removes the program, its services, its command and its PATH
line, and keeps the data directory, where a later install finds everything
again. `--delete-data` deletes that too
([CLI.md](CLI.md#tavi-uninstall)).

### Going back to the release before

A release whose migrations ran is refused by the one before it, so going back
is the app and, when the newer release migrated the database, that copy:

1. Stop `tavi serve` (`systemctl stop <unit>`, or `launchctl bootout`).
2. Put the install before back: run the installer again with `TAVI_ROLLBACK=1`
   (and the same `TAVI_HOME`). It downloads nothing and does not need the
   newer release's `tavi` to run; `app` and `app.old` trade places, so a
   second run goes forward again; an install from before packs (0.5.0 and
   earlier, which kept no `.tavi-install.json`) is gone back to as well.
   `tavi plugins install --rollback` does the same while the newer `tavi`
   still runs. Tavi's own Node.js stays as it is, beside the app in
   `$TAVI_HOME/node`, so a service's file still names one that is there; only
   after a change to your own Node.js (`TAVI_USE_NODE=1`) does that file have to
   be written again (`tavi service unit`).
3. Start `tavi serve` (after `systemctl reset-failed <unit>` if systemd
   stopped restarting it). If it starts, you are done: leave `backups/` as it
   is. A copy there may be from an earlier upgrade, and restoring it would
   lose everything written since.
4. Only if it refuses the data directory ("not known to this build of tavi"),
   the newer release migrated it: move `<data-dir>/backups/pre-migration-<id>`
   out of the data directory, run `tavi restore --from <that folder>` with
   the release you went back to, and start it again. The restore moves the
   database aside rather than deleting it, and keeps forgotten memories
   forgotten; what was written after the upgrade is in the database it moved
   aside, not in the copy.

### Upgrading to packs, and slimming an install

An install made before packs (no `.tavi-install.json`) keeps everything on
its first upgrade: it is counted as full, so every pack of a full install is there and every
plugin works as before. The data directory is not touched by the installer:
settings, saved channels and connections, and which plugins are on or off all
stay as they were.

To slim it afterwards, see what it holds and what each pack costs, then take
out what the device does not use:

```bash
tavi plugins available
tavi plugins remove browser
```

`remove` refuses core and any pack another installed pack needs, and does not
run while `tavi serve` runs from the install: stop it first, or pass
`--restart` for an owner run by its service unit. A plugin whose pack is
removed shows as `not installed`; its saved settings stay in the data
directory and are used again once the pack is back (`tavi plugins install
<pack>`). To start again from core alone instead, run the installer with a
profile and the packs to keep, such as
`TAVI_INSTALL_PROFILE=device TAVI_PACKS=pdf,telegram`. `tavi plugins install
--rollback` brings back the install before the last change.

A build with new migrations makes the directory unreadable to older builds:
rolling back is `tavi restore` from the backup. A CLI and an owner of different
builds (different IPC protocol) refuse to talk, with "restart the service".

The data directory carries a profile format (`tavi-1`). A directory written in
another format is refused with "Unsupported data profile format"; start that
build in a separate directory with `--data-dir`. The original data is left
unchanged.

## Architecture

Day-to-day operations, data-directory ownership, diagnostics, retention, backups, and service unit generation are implemented across `@tavi/runtime` and `@tavi/cli`:

| Layer | Module / Path | Responsibility |
| :--- | :--- | :--- |
| **Ownership & Crash Recovery** | `packages/runtime/src/persistence/{ownership,ownership-client,ownership-worker,owner-process}.ts` | Exclusive data-directory locking (`owner.lock`, `owner.process.json`), machine-ID verification across hostname changes, and detection of stranded execution slots. |
| **Migrations, Backup, Export & Reset** | `packages/runtime/src/persistence/{administration,administration-client,reset,migrations,baseline-schema}.ts` | Forward-only SQLite migrations (`0001_baseline`), online consistent-snapshot backups, NDJSON table export, snapshot validation and deletion-journal replay on restore, and `tavi reset`. |
| **Diagnostics (`tavi doctor`) & Logs** | `apps/cli/src/features/doctor/{client,reports,health}.ts`, `apps/cli/src/features/maintenance/{client,parse}.ts`, `apps/cli/src/server/log-file.ts` | Live-owner and offline zero-plugin-import health checks (`node`, `sandbox`, `browser`, `pdf`, `video`, `mcp`, `memory`, `taint`, `webSearch`, `pluginRegistry`, `routineReports`, `strandedAdmissions`, `chatMeasurement`, `integrity`, `health`) and secret-redacting log rotation (`tavi logs`). |
| **Retention & Service Units** | `apps/cli/src/features/maintenance/*`, `apps/cli/src/features/service/*` | Six-hourly transport/artifact/browser-history retention sweep (`tavi prune`), chat-folder trash pruning (`tavi tasks folders prune`), and hardened `launchd` / `systemd` unit and Windows logon-task generation (`tavi service unit`). |

See [ASYNC-PERSISTENCE.md#architecture](ASYNC-PERSISTENCE.md#architecture) and [ARCHITECTURE.md](ARCHITECTURE.md) for the worker-thread SQLite architecture.

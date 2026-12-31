# Privacy and network use

Tavi is local-first. Your chats, memory, credentials, files and settings live
in your data directory on your machine. It talks to a remote host only for
the features listed below, and only when you use them.

- **No telemetry.** Tavi has no analytics, crash reporting, usage pings or
  update checks. The usage measures `tavi doctor` reports (model calls,
  tokens, the onboarding checklist's progress) are read from your own
  database and never leave it. The agent framework's tracing to LangSmith
  stays off even when `LANGSMITH_TRACING`, `LANGCHAIN_TRACING_V2` or their
  like are set in your environment for another program: the owner clears
  them before every run, for itself and the processes it starts. On Windows 11,
  Tavi never enables Microsoft MXC SDK telemetry (`setTelemetryConsent` is
  never called, and `tavi sandbox check` reports the SDK's telemetry consent
  state so you can verify it stays `undetermined` / off).
- **No account with us.** Tavi has no service of its own to sign in to. The
  accounts of a [household](FAMILY-HUB.md) are made and kept on your computer.

## What reaches the network, and when

| What | Hosts | When |
| --- | --- | --- |
| Model calls | the model connections you add (OpenAI, Anthropic, Google, OpenRouter, any OpenAI-compatible endpoint, or a local Ollama, LM Studio or llama.cpp server) | each model call a chat, run, routine or background job makes |
| A model on this computer | `raw.githubusercontent.com` (Tavi's list of models that fit a computer), `ollama.com` and the hosts Ollama itself downloads from | only when you choose **A model on this computer** in setup: the list is read, and the installer and the model are fetched after you press their buttons; what your computer is stays on it |
| A model on another computer at home | the addresses of your own home network, on the three ports Ollama, LM Studio and llama.cpp use | only when you press **Look for it**, or type an address: each is asked which models it has, and nothing on the internet is asked |
| Model routing | `api.typesafe.ai` (the Jev router) | only if you turn routing on; it is off by default |
| Sign-in | `openrouter.ai` and, with the ChatGPT sign-in preview, `auth.openai.com` (`tavi onboard`); `accounts.google.com`, `oauth2.googleapis.com` and `openidconnect.googleapis.com` (a Google account, signed in with your own Google client: who signed in, and only the access you turned on); each MCP server's own sign-in host | when you sign in |
| Web search and fetch | the search providers you configure (Brave, Tavily, Serper and others), and any page the agent fetches or opens in the browser | when the agent searches, fetches or browses |
| Model catalog | `rhumbdata.com` ([Rhumb](https://rhumbdata.com)) | only with a Rhumb key: `tavi models suggest` and `tavi models sync` when you run them, and `tavi serve` at start and daily; provider names only, never a prompt, a credential or a model id you use; asking for a replacement adds the kind of use (with tools, cheap, embeddings or video), which tells Rhumb that some model you use on that provider for it is going |
| Flight search | `mcp.kiwi.com` (Kiwi.com's public MCP server); `www.google.com` (Google Flights' search page) or, with a SerpApi key, `serpapi.com` | when the agent searches for flights: the trip only (places, dates, travellers, cabin, currency); Google Flights unless `travel.googleFlights` is off; built in, no setup |
| Share prices | `finnhub.io` | only with a Finnhub key: when the agent looks up a price, and every 15 seconds for a price kept on a connected device's screen, or, on a device with pages, for one that is in view on a lit screen (each minute on a dimmed one, never on a dark one); the name or symbol asked about and your key, nothing else |
| Weather | `geocoding-api.open-meteo.com`, `api.open-meteo.com` ([Open-Meteo](https://open-meteo.com), no key) | when the agent looks up the weather: the name of the place asked about and the language to name it in, and then where it is, to about a kilometre; on a device with pages also every 15 minutes while a page with the weather is in view on a screen that is not dark; nothing of who asks |
| Channels | `api.telegram.org`, `discord.com`, `api.mailgun.net` or `api.eu.mailgun.net`, `gmail.googleapis.com`, and `www.googleapis.com` (a Google account's calendar, once turned on) | for the channels you connect, while `tavi serve` runs |
| Connected apps and MCP | the MCP servers and apps you add; `registry.modelcontextprotocol.io`, `registry.npmjs.org` and `pypi.org` when you search for or install a server | when you add or use them |
| Daily brief collectors | Google Analytics, Search Console and BigQuery (`*.googleapis.com`), `oauth2.googleapis.com`, `api.stripe.com`, the news feeds and search provider (`api.tavily.com`) you configure | only for the collectors you configure ([REPORTS.md](REPORTS.md)) |
| Speech models, for boards and for reading text aloud | `huggingface.co` and `raw.githubusercontent.com`, or the hosts in a list of your own | only when you run `tavi setup speech --yes` (or `--voices --yes`, the voices alone): the models are fetched, and nothing is sent. A text a chat reads aloud (`audio.speak`) is spoken on this computer, by a program with no network |
| Lights, plugs and sensors that speak Matter | your own network; `on.dcl.csa-iot.org`, for the public list of makers | on your network, once you look for the first: each thing you added, and a look for new ones when you ask. The list is read by [`tavi matter serve`](CLI.md#tavi-matter) to tell a maker's thing from a false one, and nothing about your home goes with it; `tavi matter serve --offline` ends it, and `tavi service unit --matter --offline` where a service runs it. No maker's cloud is asked anything, and no new firmware is looked for |
| Plugin sources | jobs boards (Greenhouse, Lever, Ashby, SmartRecruiters and others), places data (OpenStreetMap services, Overture, public registries), trends sources (Hacker News, GDELT, Wikimedia, Bluesky, news feeds), routing (openrouteservice) | only for a plugin you enable, when one of its tools runs or its heartbeat checks |

What a plugin is given beyond its own calls is reviewed and switched by you, never assumed:

- **A channel plugin** gets mailbox tools only when its reviewed descriptor declares them and each account is turned on, signs in with the OAuth client your Google (or another provider's) apps share only after `tavi channels share-client <provider> <plugin>` binds that client to its approved version and only at that provider's own addresses (the client's secret goes to its token address), and never labels its accounts *Public*.
- **A memory provider plugin** reads your conversation (recall queries, the idle review's span, the epoch flush's span) only with `tavi memory egress conversation on`, and never for a chat on a local model connection; otherwise the built-in provider serves.
- **An onboarding flow plugin** sees each setup step's words (provider and model names, account labels) only when its manifest asks for `status-detail` and you approve it; otherwise it sees each step's state alone.
- **An ideas provider plugin** that reads your memory, tasks or brief has its ideas' first steps prepared (an unattended, read-only run whose searches carry the idea's words) only after `tavi ideas prepare on`, which a switch to another provider turns off again.

How requests identify themselves: `web_fetch` sends a `User-Agent` naming
Tavi; the browser presents itself as the desktop Chrome it is; the jobs and
trends plugins, and unattended reads of a site, read `robots.txt` first.

## Model calls and local connections

What a model call carries is what that conversation holds: your messages, the
tool results in it and the memory recalled for it. For the provider's prompt
cache it may also carry an id that ties a chat's calls together and says nothing
else: a SHA-256 digest of the chat's task id (of the heartbeat provider's id for
a heartbeat check, whose ticks share their prompt), sent to OpenRouter as its
`session_id` and to OpenAI as its `prompt_cache_key`. No other endpoint is sent
either.

A chat on a local connection (Ollama, LM Studio, llama.cpp, or another endpoint on your
machine) keeps its text, and what it produced, off remote models. A chat is
local when it used a local connection, or runs on one: its own model, or the
default it starts on. For such a chat:

- **Replies, summaries, titles, compaction, memory capture and the injection
  check** stay on local models.
- **Its model.** A chat that starts on a local default keeps that local chain
  from its first turn, so changing the default to a remote model later does
  not move it. A chat that ran locally and whose default has since become
  remote is refused rather than moved.
- **Fallback.** Its main-role chain keeps only its local fallbacks. When no
  local model in it is available, the turn fails and says so; it never moves to
  a remote model on its own.
- **Routing.** The Jev router, or any routing provider, is never asked about
  it: not for its model, its memory, its skills or its tools. It is never moved
  to a remote `fast` model.
- **The browser.** Page extraction and acting by sight use only the local
  models among the bound roles (`extraction`, `fast`, `main`, their fallbacks)
  and the default. When only remote ones are bound, the tool refuses, naming
  the role to bind a local model to (`extraction` for reading pages, `main`,
  with a model that reads images, for acting by sight).
- **Work it starts.** A side chat of it runs on its local model (choosing a
  remote one for the side chat is refused), and a reminder set in it fires on
  its local model, or is refused when none is left.
- **Past-chat search.** `sessions.search` from a chat on a remote model finds
  nothing a local chat said.
- **Memory.** Every note it proposes or keeps is stamped as a local chat's
  (a tidy-up of such a note is too). A chat whose model is remote never sees
  one: not by recall, search, preference, listing, id, history or a related
  record. The embedding backfill sends one only to a local embedding
  connection, even after you accepted a remote one's disclosure. The weekly
  tidy-up reads one only on a local model drafting through the built-in
  provider. An external memory provider never receives one, nor a local chat's
  recall query.
- **Ideas and the heartbeat.** On a remote `fast` model they read neither
  these notes nor local chats' summaries. On a local one, an idea's prepared
  step and the chat its *Try it* starts run on a local model.

What still takes an explicit choice:

- Choosing a remote model for a local chat yourself (`/model`, or the chat's
  model picker) sends its conversation there from its next turn, as you asked.
  The chat keeps its local stamp for memory: what it writes afterwards is still
  stamped local, and from then on its own recall leaves out local chats' notes,
  as any chat on a remote model does.
- A remote embedding connection, once you accept its disclosure (`tavi memory
  config retrieval hybrid --yes=<connection>`), receives the notes of chats on
  remote models and their queries; never a local chat's.
- Notes you write yourself outside a chat (`tavi memory remember`, *Remember*
  in Command Center) carry no chat, so they are not stamped.
- Scheduled prompts (`tavi schedules`) belong to no chat: they run on the
  default you configured.

To keep everything on your machine, bind every model role (`main`, `fast`,
`extraction`, `compaction`, `embedding`) to local connections. `tavi models roles`
shows the bindings.

## Somebody who leaves the household

Settings → People and `tavi people remove` take somebody out: they are signed
out on every device at once, and no channel knows them any more. Their chats
and memory stay hidden from everyone, admins included, for 30 days. Until then,
`tavi people export <name> --out <dir>` on Tavi's computer copies their chats,
memory and files into a folder you can hand them
([what it leaves out](CLI.md#tavi-people)). After 30 days the owner erases it: their
chats and their folders, memory, files, reminders, schedules, routines, rules,
browser profile and account. What they added to the household's shared memory
stays, and so does a skill made from a file of theirs. A chat they shared stays
with the people in it: it passes at once to whoever was added to it first, or,
shared with everyone at home and nobody by name, to the main admin, with what its
person wrote in it. What they wrote in somebody else's chat stays there too, and
`tavi people export` copies neither. A backup you took before
still holds them; restoring it brings them back until you remove them again.

## Several people at home

With the hub on ([FAMILY-HUB.md](FAMILY-HUB.md)), the app shows each person's
chats, memory, files and reminders to that person alone, and not to admins. An
admin who reviews a skill Tavi learned in somebody's chat sees the start of each
tool call it came from.
Whoever runs Tavi's computer can still read them all, in a terminal or in the data
directory. The home network's addresses are plain HTTP: anyone who can watch your
Wi-Fi can read the pages, and a password typed or chosen there. Over Tailscale the
connection is encrypted between your devices; Tailscale's own service knows which
devices are in your network and helps them find each other, and the certificate
puts the computer's Tailscale name in public certificate logs.

A device in a shared room answers as the household, and uses nothing of one
person's memory, reminders or private accounts. Admins can read what is said to
it. A device you give to one person answers from what is theirs, aloud, to
everybody in the room ([DEVICE.md](DEVICE.md#in-a-household)).

A chat you share with others at home is read whole by everyone in it, what it
held before included. Its answers draw on nobody's memory, Personal accounts or
signed-in browser, yours included: the chat's open browser pages are closed as
you share it, and pages opened in it later start signed out.

## What stays on your machine

The database, chat archives and files, credentials (encrypted at rest from
the start in a new data directory, under a key in the OS keychain or else in
`credentials.key`; in a directory from before, after `tavi credentials
encrypt`), approvals, memory and the browser
profiles (`<data>/browser-profiles/`) are in your data directory. `tavi backup`
copies the database and files; credentials only with `--include-credentials`,
and never the credentials key or the browser profiles. It copies the keys to
your home's lights and plugs (`<data>/matter/`), which open on any computer:
whoever has the backup and is on your network can switch them. Your Wi-Fi's password is
among the credentials only if you said to keep it for the next light; `tavi home forget-wifi`
deletes it. Each person has a browser
profile of their own, so nobody's agent browses with another's sign-ins. The database holds the
hash of each person's password, so keep a backup as privately as the data
directory; `tavi export` leaves the hashes out. A key kept in the OS
keychain stays on this machine; `tavi credentials key --to-file` moves it into
`credentials.key` for a backup you will restore elsewhere. `tavi reset` deletes it
all, including a key kept in the OS keychain (the item
`tavi-credential-key`); a keychain that refuses is named in the output, for
deleting by hand.

`tavi inspect`, which shows what the running owner is doing, stays on your
machine too. It is a subscription on the owner's own socket and opens no
network connection; `tavi remote connect` carries it only to your own other
computer, over SSH. It shows ids and numbers, never the words a person or a
model wrote: its few words of its own (a model's name, a heartbeat's
outcome, a device line) are scrubbed of anything like a key and cut to 256
bytes. It names by id only the memory your own memory page shows: a
chat's scratch memory, and a record only another person sees, are counted
and never named. A record you forget then answers "not found" when looked up
by the id the feed showed ([INSPECT.md](INSPECT.md)).

Forgotten means gone from the database file, not only from its tables. The
database runs SQLite's `secure_delete`, so forgetting a memory, forgetting or
rewinding a chat, [deleting one](WEB-UI.md#deleting-a-chat), deleting a chat's checkpoints, or no longer having the home's
readings remembered overwrites what was deleted with zeros, and about a second later the write-ahead log (`tavi.sqlite-wal`),
whose older frames could still hold it, is checkpointed and truncated. A
reader holding an older snapshot (a backup in progress) delays that; it is
retried every 30 seconds. Not reached: text deleted before this release, which
stays in the file's free space until that space is reused or reclaimed (the
retention sweep's `VACUUM`), backups you made, a `tavi.sqlite.pre-restore-*`
copy, and whatever the disk itself keeps of overwritten blocks.

## A spoken device

A [small device or board of your home](DEVICE.md#what-a-named-device-senses)
that you approved reports the air and the light, whether somebody is there, its
buttons and its battery. Tavi keeps the last of each in memory, for half an hour
at most, and writes none of it down. No model is told any of it, except the
question you gave a button, which is asked as if you had typed it, and the words
of a [rule](DEVICE.md#what-a-device-sets-off-by-itself) you made, which are
asked, or left in a chat, when what it waits for happens. Words
typed on a board go to the device's chat, as what you type in the app does, and
the process that takes them from the board keeps none. A board with a small
screen is sent your reminders and what waits for your approval, for anyone in
the room to read. A board that carries a screen of its own shows what the device
says and the cards its chat makes, once you approved it with one, and nothing
private. What your home draws and the names of its room's lights are sent to a
board only once you let that device show them.

The readings of your home's sensors are kept in memory too, until you have some
of them [remembered](DEVICE.md#what-is-remembered-of-the-home)
(`tavi sensor history`): then the temperature, humidity, CO₂, noise or whatever
else you choose of what the sensors you placed measure is written to tavi's database, every ten minutes of it for 30
days, and by the hour for a year if you want that. CO₂ over a day also shows when
somebody was in a room. Of doors, alarms and whether somebody is there nothing is
written down, whether a home system says it or a device of your own. When somebody was in a room over the last 24 hours is held in memory
alone, for as long as you let a device show it, always or when asked
(`presence-day`, a choice of its own). When you ask about the home in a chat, what
you are told, who is in among it, stays in that chat as every answer does, and goes
to the model that answers there. Turning a kind off, or unplacing its sensor,
deletes what was remembered of it.

What a plug or a meter draws is remembered in the same way, and only of those you said it of
([HOME.md](HOME.md#what-it-draws)): each ten minutes for 30 days, and each hour for a year
where you said a year. It shows when somebody was in, and when they cooked or slept, so an
admin's chats are told of it, and a device's only where you let its screen show `power`
([HOME.md](HOME.md#on-a-devices-screen)): then whoever asks that device is told. An answer about
it goes to the model that answers in that chat. What is not as usual is found by fixed rules on
your Tavi ([HEARTBEAT.md](HEARTBEAT.md#what-the-home-draws)): only then does the heartbeat of an
admin give its model, or a heartbeat plugin you allowed to receive signals, that one finding, with
your name for the thing, its room, and its watts and hours; never the name or the id that its maker
gave it. "No", or taking the thing out of the home, deletes it.

Small boards reach Tavi over your home network, through a door that is off
until you turn it on ([`tavi door`](CLI.md#tavi-door)): encrypted, and only
those you let in with a code. What passes there is what is said above, the
replies to words typed on a board or said to it, as text and, on one with a
speaker, as sound that anyone in the room hears, the prices you keep in view, of
your home's sensors the kinds you let that device show (readings and their charts,
doors, alarms, who is in), the device's name and place, what the board says it is and how it is, and a picture when you
ask a board with a camera what it sees. Sound does while you hold a board's
button to talk and for a fifth of a second after, once you set up speech, and
at no other time: the door takes none that it did not ask for. It is made into words on the computer the door
runs on, by a process with no network that writes nothing, is held in memory
until then, and is never kept or sent on; the words are kept as typed ones
are. The sound of a reply is made there too, and is not kept but for the few
phrases Tavi says often, in memory. A board plugged into Tavi's own computer sends nothing over the network.

On a [spoken device](DEVICE.md) that runs Tavi itself, the microphone belongs
to its sidecar (a separate program, not shipped with Tavi yet). Its unit, from
`tavi service unit --device`, runs it as an account of its own with no network
and no devices but sound and video. The owner never reaches the microphone and
never receives audio: the device endpoint takes the words of each utterance,
which are kept as your Home chat's messages, as typed ones are. `tavi device
test-mic` hears into memory and keeps nothing. `tavi device simulate` writes
the device's replies, as tones, to the folder you name, with
`transcript.txt`, the words it heard and said. The device's sensors
report only what kind of thing happened and its numbers: that someone arrived
or left and how many are there, whether someone faces the device, a wave, a
sound it named (a doorbell, a knock), the direction a voice came from, how
far away the nearest thing is, how the device leans and whether it was tapped
or dropped, where a radar places the people it tracks (a distance and an
angle), and the board's battery; never a picture, a face or who it was. Speech
the device does not act on because it came from a direction you marked
(`voice.ignoreDirections`, such as the television's) is neither kept nor
matched: `stages.jsonl` and `tavi device status` count it by its direction,
rounded to 5°, or its beam, never its words. To learn where the
television is, the owner keeps in `directions.jsonl` where each request it
acted on came from, rounded to 5°, and whether you dismissed it, for 30 days,
never the words; a sector it learns is only a proposal until you approve it. The names a
spoken device's recogniser is told to expect (`voice.hints`, and approved
preference memories under `voice.hint.*`) leave the owner as the phrases
alone, with their mishearings and language: never a memory's id, title, body
or where it came from, and never a sensitive one. The sidecar keeps them in
memory only, and that one has no network; forgetting the memory takes its phrase off at
the next update, within about a second. The camera takes a picture only when Home
calls `camera.look` and the mute switch is off. That picture is kept in the
owner's memory, ten minutes at most, never written to disk, and shown only
to a model on a local connection (at 127.0.0.1 or `localhost`, or one you
marked `--local-only`). Text it is asked to read is read on the owner (OCR) or
by the device itself (a barcode or QR code), and only the text goes to the
model. The camera of a device served by name, or of its board, is asked for a picture only
once you approved the camera: by that device's own chat, and by another chat where you said
yes to that look or [let its person or device look](DEVICE.md#having-a-device-say-show-look-or-do-something).
It follows the same rules; the door passes the picture on and keeps none. A home camera you list by hand (`tavi camera add home-assistant`) is
asked for one snapshot only when Home looks through it, follows the same
rules, and is off while the sensors are paused. The camera button in the web
chat takes a picture only when you press **Take**, and it becomes an ordinary
photo attachment. The owner writes what it decided about each sensor
event to `decisions.jsonl` in its state folder, `<data-dir>/device-state` (the kind, its source, the
decision and its numbers; a full 5 MiB log moves to `decisions.jsonl.1`, so
at most two are kept), and, with `sensor.learn on`, what it learned from them to
`learned.json` beside it.

Home Assistant or an MQTT broker, once you connect one (`tavi home connect`, `tavi home broker`),
is reached over the network at the one address you gave or chose. What Home Assistant gave
Tavi as you signed in, or the broker's password, is kept in the credential store and sent
nowhere else. Tavi keeps what their things are called, who made them, what they can do and
how they are now, and no other text; what is not in your home yet is kept in memory alone. It
sends them its sign-in or password, what it wants to hear and, to Home Assistant, what you
have switched. `tavi home disconnect` gives the sign-in back and deletes what came by it.

What a board of your home's devices measures, and its last button press, is
kept in the owner's memory, never on disk, but for a device that
[comes and goes](DEVICE.md#a-device-that-comes-and-goes), such as one in a car. Of
that one the last value of each reading you approved, its unit, and when it was so, is kept
in the database, one row a reading that the next value replaces, so that it can be told while the device is
away; never whether somebody was there. When such a device was last in use says
when its person was out: whoever's chats may read the device learn it. The approval
says so and has a switch for it, on at first. **Keep what it last measured** on the
device's page, or `tavi device away <id> --keep off`, keeps no more and deletes what
is kept, and removing the device, or that board of it, deletes it too.

Of a device that [says which faults it has](DEVICE.md#the-faults-a-device-has), such as a reader in
a car, the database holds, once you approved that: each code and the list it is in, when it was first and
last there, since when it is gone, and how many times it came back. A fault that is gone is
kept for 30 days, or for a year if you choose so on the device's page or with `tavi device faults
<id> --keep year`. These times show when the thing was in use. The same switch as above, with
the same words as you approve it, keeps none of it and deletes what is kept, and removing the
device or its board does so too; how much each list matters to you stays until the device is removed.
An admin can let somebody who is no admin hear of the faults of a device: the
code, its list and the day, in that person's own chats and heartbeat, never the hour, nor anything
else of the device. A chat that asks, and a heartbeat that tells of a new one, give the
model you chose the device's name, the list, the code and that time or day.

The last figures of each device, with
its name and place, are part of what Home sends the model you chose; whether
somebody is there is not, and is not shown. When a device goes quiet or its battery
is nearly empty, the heartbeat gives its model, or a heartbeat plugin you allowed to
receive signals, the device's name, that figure and when it was last heard.

The OS probes you turn on (`tavi config set sensor.os idle,mic,power,focus`)
read only an answer from this computer's own tools: idle seconds, whether the
microphone is in use, battery and heat, Do Not Disturb. They never read a
window's title, a program's name or what is on screen, keep their answers in
the owner's memory only, and send them nowhere; Home's step note says at most
"They are on a call." or "They asked not to be disturbed." A device's owner
runs none.

## Architecture

Network egress controls, local-model isolation, and link disarming are enforced across `@tavi/runtime`, `@tavi/channel-kit`, `@tavi/plugin-sandbox`, `@tavi/plugin-browser`, and `@tavi/cli`:

| Layer | Module / Path | Responsibility |
| :--- | :--- | :--- |
| **Host & Address Guards** | `packages/runtime/src/host-policy.ts`, `packages/runtime/src/address-guard.ts`, `packages/runtime/src/fetch-tool.ts`, `apps/cli/src/features/browser/address-guard.ts` | Outbound host allowlist enforcement (`--http-allow-host`, `--browser-allow-host`), private/loopback/link-local/CGNAT IP blocking, and DNS-rebinding protection (connecting only to the verified IP). |
| **Sandbox & Browser Egress Proxies** | `packages/builtin/sandbox/src/egress.ts`, `packages/builtin/browser/src/egress-proxy.ts` | Per-child HTTP/CONNECT proxies that enforce domain allowlists, block local/private ranges, and inject host-bound credentials (`--sandbox-credential`) without exposing secrets to the child. |
| **Local-Model Chat Isolation** | `apps/cli/src/features/models/local-chats.ts`, `packages/runtime/src/memory/service.ts`, `packages/agent-host/src/hosts/{ideas-host,heartbeat-host}.ts` | Stamps chats and memories created on local connections (`localOnly`), prevents fallback or routing (`@tavi/plugin-router`) to remote models, and excludes local notes from remote recall, embeddings, Ideas, and Heartbeat calls. |
| **Outbound Link Disarming** | `packages/contracts/src/url-text.ts` (`disarmUrls`), `packages/builtin/telegram/src/send.ts` | Disarms unseen URLs in tainted chat replies (`example[.]com`) and disables link previews (`link_preview_options.is_disabled: true`) on outbound Telegram messages. |

See [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY-MODEL.md](SECURITY-MODEL.md) for how these guards fit into the turn pipeline.

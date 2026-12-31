# Configuration

This page covers what you set to make Tavi work your way: credentials, model
connections and roles, the base system prompt, per-workspace settings
(`tavi config`), web search providers, the `tavi serve` flags that open what
tools may reach, the files in the data directory you may edit, and environment
variables. Most of it can also be done in the web canvas's Settings views and
from `tavi chat`. [CLI.md](CLI.md) lists every flag; `tavi onboard` sets up the
basics for you ([ONBOARDING.md](ONBOARDING.md)).

## Contents

- [Where configuration lives](#where-configuration-lives)
- [Credentials](#credentials)
- [Configuring models and credentials](#configuring-models-and-credentials)
- [System prompt](#system-prompt)
- [Workspace settings](#workspace-settings)
- [Workspace settings: timezone and task summaries](#workspace-settings-timezone-and-task-summaries)
- [Web search](#web-search)
- [Owner flags](#owner-flags)
- [Environment variables](#environment-variables)
- [Architecture](#architecture)

## Where configuration lives

| What | Where | Changed with |
| :--- | :--- | :--- |
| Credentials | `<data-dir>/credentials/`, one 0600 file per reference; `credentials.key` when encrypted (the key itself, or a reference to it in the OS keychain) | `tavi credentials` |
| Model connections, default model, roles | the database | `tavi models`, Settings → Models |
| Base system prompt | the database, per workspace | `tavi system-prompt`, Settings → Instructions |
| Workspace settings | the database, per workspace | `tavi config`, Settings |
| Web search providers | the database; the order they are asked in `<data-dir>/web-providers.json` | `tavi search`, Settings → Abilities → **Web search** |
| Use from other devices (the hub): on or off, its port and addresses, its Tailscale address, a reverse proxy in front of it (`hub.publicUrl`, `hub.trustedProxies`) | the database | `tavi hub`; see [CLI.md](CLI.md#tavi-hub) |
| Video analysers | `<data-dir>/video/analyzers.json` (read when `serve` starts) | edit the file; see [VIDEO.md](VIDEO.md) |
| What tools may reach | `tavi serve` flags | restart the owner with new flags |
| Permission rules | the database, per workspace | Settings → Permissions; see [SECURITY-MODEL.md](SECURITY-MODEL.md) |
| Memory settings | the workspace's `memory` setting | `tavi memory config`; see [MEMORY.md](MEMORY.md) |

Configuration commands run on a live owner over its socket when `tavi serve`
is running, and on the data directory directly otherwise. On a live owner a
change applies from the next turn or model call, without a restart, unless
noted below.

## Credentials

![Settings → Advanced → Stored keys, with no keys yet: how the keys are encrypted, and Add a key by name](assets/screens/settings-credentials.png)

```bash
tavi credentials set <ref> --file <path>      # store a value (from a 0600 file, not a symlink)
tavi credentials list                         # names only, never values
tavi credentials delete <ref>
tavi credentials encrypt                      # encrypt the store at rest
```

Credentials are referenced, never passed around: a connection or provider
names a reference (`openai.apiKey`), and the value is read from the store (or a
file bound with `--api-key-file`) when it is used. No command prints one, and
none is reachable from the agent. `tavi credentials delete` names the model
connections that still name the reference it removed; a call on one of them
then fails, naming `tavi credentials set <ref>` to store it again.

`tavi credentials encrypt` encrypts every value at rest (AES-256-GCM), creating
the key if there is none. It is idempotent. Keep the key: without it the values
cannot be read, and it is never regenerated. Under a live owner, `set` reads
the file locally and sends the value once over the local socket.

Where the OS keychain is available, the key lives there and
`<data-dir>/credentials.key` (0600) holds only a reference to it: the macOS
Keychain (through `/usr/bin/security`), or on Linux a Secret Service keyring
such as GNOME Keyring or KWallet (through libsecret's `secret-tool`, with a
session bus), or on Windows Credential Manager (called in process, so no tool
runs). The item is under the service `tavi-credential-key`. The key is
passed to the tool on its standard input, never on a command line. Elsewhere,
or when the keychain refuses or does not answer within a few seconds,
`credentials.key` holds the key itself, as before.

A **new data directory** is encrypted from its first open, with no step of its
own: so a sign-in's token or an OAuth client secret can be kept from the
start. The key goes to the keychain when it takes it; without one (or with
`TAVI_CREDENTIAL_KEYCHAIN=off`) `credentials.key` is the key itself (0600), as
`tavi credentials encrypt` makes it. While a plain store holds values — a
directory from before, or one whose key file could not be written — `tavi
serve` warns at start and `tavi doctor` says so under `credentialStore`. A directory that existed
before, whether plain or encrypted with a key file, is left as it is: nothing
is migrated. A value `tavi credentials set` stored before the first open is
encrypted when the key is created. Each key has a keychain account of its own,
named in `credentials.key`, so no two data directories share one, and a moved
directory still finds its key; `tavi reset` deletes the item. Set
`TAVI_CREDENTIAL_KEYCHAIN=off` to keep new keys out of the keychain; a key
already there is still read. A data directory copied to another machine needs
its keychain item too: without it, its encrypted values cannot be read.

A data directory deleted by hand, rather than with `tavi reset`, leaves its
item behind. On macOS, `security find-generic-password -s tavi-credential-key`
shows one item (its `acct` is the account), and
`security delete-generic-password -s tavi-credential-key -a <account>` removes
it. On Linux, `secret-tool clear service tavi-credential-key account <account>`
does the same. Keep the items whose accounts are named in the `credentials.key`
files of the data directories you still use.

On a **headless Linux server** run as a system unit there is no keychain, and
`credentials.key` would hold the key in the clear beside the data. A systemd
credential can hold it instead, encrypted with the host key (and the TPM, where
there is one) by `systemd-creds`, and handed decrypted only to the service:

```bash
tavi credentials key --export | sudo systemd-creds encrypt --name=tavi-credential-key - /etc/tavi/credential-key.cred
tavi service unit --credential-encrypted tavi-credential-key=/etc/tavi/credential-key.cred --out tavi.service
# install and start the unit as its header says, then, with it running:
tavi credentials key --to-systemd
```

`--export` refuses to write to a terminal. `--to-systemd` runs on the service,
the one process that reads the credential (under `$CREDENTIALS_DIRECTORY`,
which every confined child is denied): it checks the credential holds the very
key `credentials.key` holds, and only then replaces the file with a reference
(`tavi-keychain:v1:systemd:tavi-credential-key`), reads the key back through
it, and deletes the file's copy. Nothing is re-encrypted. From then on only the
service reads the credentials: a command run without it (`tavi credentials
set` with the service stopped) fails `UNAVAILABLE`, naming the line it needs.
`tavi credentials key --to-file`, with the service running, moves the key back
into the file. The encrypted file is bound to that machine: keep a copy of the
key elsewhere (`--export`, before the move) for a restore anywhere else.

Naming conventions:

| Reference | Used for |
| :--- | :--- |
| `<provider>.apiKey`, or any name you choose | a model connection (`--credential`) |
| `search.<name>`, or the kind's own prefix (`brave.<name>`) | a web search provider; a model connection can never use such a key |
| `pdf.<sha256>` | the password of a PDF, by its full sha256 (the name a refusal gives) |

## Configuring models and credentials

![Settings → Models: the workspace default and the model each role uses](assets/screens/settings-models.png)

```bash
tavi models add <id> --base-url <url> [--credential <ref>] [--model <id>] [--local-only] [--header k=v] [--pdf-input none|openai-file] [--pdf-engine pdf-text|mistral-ocr|native|default] [--first-byte-timeout <s>|default] [--idle-timeout <s>|default]
tavi models list | show <id> | remove <id>
tavi models rebind <id> [--credential <ref>]  # point a connection at another key
tavi models discover <id>                     # ask the provider which models it offers
tavi models test <id> [--model <id>]          # one small, bounded generation
tavi models probe <id> --pdf [--model <id>]   # does the model read a PDF sent as a file?
tavi models probe <id> --video [--model <id>] # does the model watch a video sent whole?
tavi models video <id> --enable <model> --yes # send that model whole videos (after its disclosure)
tavi models video <id> --disable <model>      # back to frames
tavi models set-default --connection <id> [--model <id>]
tavi models clear-default
tavi models set-role <role> --connection <id> [--model <id>] [--fallback <conn>/<model> ...]
tavi models clear-role <role>
tavi models roles                             # what each role resolves to
```

`--credential` is required unless the connection is local (a loopback or
unix-socket base URL, or `--local-only`): a local server that takes no key gets
a placeholder of its own, stored under the connection's id (or `<id>-2`, … when
another connection or key has that name), as `tavi setup model` connects Ollama,
LM Studio and llama.cpp's `llama-server`. One key per connection keeps two local servers from sharing a key
across addresses.

Offline (no owner running), `discover` and `test` need `--credential-file
<path>`; on a running owner they use the stored credential and
`--credential-file` is refused.

A key named by connections at two addresses still serves chats on both, but
while an owner runs `models test`, `discover` and `probe` refuse to send it
(an attached client must not move a key to another origin): `models add` warns
when it makes such a pair, so give each connection a credential of its own.

`set-default` and `set-role` save a model the connection's catalog (from
`discover`) does not list — a model can be typed by hand — but warn on stderr,
naming the nearest listed id and `tavi models test <id> --model <model>`.

You can do the same from `tavi chat` (`/credentials set`, `/models add`,
`/models set-default`, `/models set-role`, `/models test`) and, except adding
a connection, from the web canvas's **Models** and **Credentials** views.

### Connection kinds

Connections speak Chat Completions; a Sign in with ChatGPT connection speaks
OpenAI's Responses API instead. A connection to Anthropic's endpoint speaks
Anthropic's own Messages API (`anthropic-messages`), which caches the prompt
and, when the model thinks (Claude 5 models do by default), keeps its thinking
across a step's tool calls; Google is reached
through its own OpenAI-compatible endpoint, where vendor extensions (thinking
settings) are not sent. `--local-only` declares a connection as operator-controlled local
infrastructure; a `localhost`/loopback or unix-socket endpoint counts as local
too. `models add`, `list` and `show` print both: `localOnly`, as declared, and
`local`, what Tavi treats the connection as. Adding a local connection also
reads its model list once (for up to 3 s), so Tavi knows each model's context
window and folds a long chat before the server refuses it; when nothing answers,
the add is still saved and prints a note to run `tavi models discover <id>`.

How each provider is told what to cache, at a glance (the details follow):

| Provider | What Tavi sends for its prompt cache |
| :--- | :--- |
| Anthropic's own endpoint (`anthropic-messages`) | `cache_control` breakpoints, natively |
| OpenRouter, an `anthropic/…` model | `cache_control` breakpoints on the last tool schema, the system message, the end of the earlier conversation and the newest message still carried; a `session_id` digest of the chat |
| OpenRouter, a `google/…` model | the last breakpoint alone; a `session_id` |
| OpenRouter, any other model | a `session_id` |
| OpenAI's own endpoint | a `prompt_cache_key` digest of the chat; GPT-5.6 and later also take the loop's breakpoints under the v2 layout (`prompt_cache_breakpoint`) |
| Any other endpoint, a local server | nothing: its automatic prefix cache applies |

A provider's automatic prefix cache (OpenAI and compatible gateways, a local
server's KV reuse) still applies. Within a turn, a model call starts with the
previous call's instructions and history unchanged (unless the offered tools or
the retrieved context changed) and adds only what is new. Memory, skills and an
ordinary chat's epoch summaries travel in a block of quoted data at the front
of the person's newest message, never in the instructions, so the tool schemas
and instructions stay the same from one message of a chat to the next. An
`anthropic/…` model on OpenRouter caches nothing by itself, so its requests
carry `cache_control` breakpoints on the last tool schema, the system message,
the end of the earlier conversation and the newest message the next call still
carries. Any other provider is sent the request unchanged. Under the v2 prompt
layout (`models.promptLayout`) the agent loop itself marks where the cacheable
prefix ends — the turn's opening message, and on a later call the newest message
before the step note — and the transport turns those marks into `cache_control`
for such a model and drops them for every other provider. A `google/…` model
on OpenRouter reads only the last breakpoint, so it is sent that one alone. A
call whose prompt no later call reads (a compaction summary, an activity
summary, the injection check) is sent no breakpoint, since writing a cache entry
costs more than sending the prompt plainly; a routine evaluation's calls, which
send each role's system prompt up to 40 times, mark it (a prompt below the
provider's cache minimum is simply not cached); a heartbeat
turn whose next check comes between 5 and 55 minutes later marks its tools and
system text to be kept for an hour (`ttl: "1h"`) rather than five minutes.
Besides breakpoints, OpenRouter is sent a digest of the chat's task id as
`session_id` (of the heartbeat provider's id for a heartbeat check, whose ticks
share their prompt), which keeps a chat's calls on the provider whose cache holds
its prefix, and OpenAI the same digest as `prompt_cache_key` (a new shard of the
key past 15 calls a minute); which preset takes which is its `promptCache` entry in
`packages/contracts/src/models-config.ts`. Any other endpoint is sent neither.
On OpenAI's own endpoint, GPT-5.6 and later also take the loop's breakpoints
under the v2 layout as `prompt_cache_breakpoint` (an older model is sent none),
and a heartbeat that keeps its prefix an hour asks them for a 30-minute cache
(`prompt_cache_options.ttl`), the longest OpenAI offers.

### Discovery

`tavi models discover` reads `GET /models` as the standard `data` array or the
`models` map some gateways answer with. Each entry's name
(`name`/`display_name`), context window (`context_length`, `limit.context`, …)
and output cap (`max_tokens`, `top_provider.max_completion_tokens`, …) are kept
in the catalog and shown on the Models cards and in the composer's picker.
Replies up to 4 MB and 500 models are read; a bigger listing is truncated. A
gateway's batch-only variants (OpenRouter's `<model>:batch`) are left out.

### Testing

`tavi models test` records the result in the model catalog. A model refused for
good (bad key, unknown model, no quota) is marked unavailable and skipped by
runs; a rate limit or a timeout is not recorded.

### Which model a run uses

1. A chat's own model, when one was chosen for it.
2. Else `--connection/--model`, if given.
3. Else role `main`'s binding (`set-role main`), then its fallbacks.
4. Else the workspace default.

A running `tavi serve` reads this at each turn, so a changed default, role or
connection (one added after it started included) takes effect on the next
turn, without a restart. An owner started with no model at all composes no
stand-in provider, refuses runs until a default resolves, and serves the first
model added from the next turn. A turn keeps the model it began with, and a
call goes to the endpoint its binding was resolved for.

`tavi serve --connection <id> --model <id>` pins the default instead.

### Each chat its own model

Pick one in the web composer, or send `/model <connection> <model>` in
`tavi chat`. The chat runs it from its next turn (a turn already running
finishes on its model), whatever the default does later. It is that chat's
alone: the default for new chats, and the roles that follow it, stay as they
are (`tavi models set-default` or **Default** in Settings → Models changes
it). Each model call is told which model it went to, in that call's own step facts. Workers the
chat delegates to run its model too.

Under an owner, `tavi run --connection <id> --model <id>` makes them that run's
own model without touching the default (with `--home` they only assert the
owner's default: Home's model is picked with `/model`). A model its
connection's catalog does not list is refused when picked, and a chat whose
model no connection offers any more is refused until another is picked.

### Failover

Role `main`'s fallback (up to three targets) takes over a call answered with a
rate limit or a provider fault. The failed call's partial text is discarded,
and the stream says so. A billing failure (out of credit, or a key's spending
cap such as OpenRouter's "Key limit exceeded") does not fail over; the run
fails with a note to raise the limit or pick another model.

A provider that stalls counts as a provider fault: a call that has had no
output for 60 seconds (180 for a call that reasons first: a reasoning effort
asked for, an OpenAI reasoning model, or a Claude model that takes an effort;
600 for a server on this computer, which reads the whole prompt before it
answers), or that goes quiet for 90 seconds mid-reply, is given up and fails
over. A model's thinking counts as output even where the stream carries it in a
field of its own, as Ollama's does. A slow endpoint can be given longer with
`tavi models add <id> ... --first-byte-timeout <seconds>` and
`--idle-timeout <seconds>` (1 to 3600; `default` puts one back); the setting
is kept across edits while the endpoint stays the same. A reply that never
ends (a local model caught in a loop) is cut off once it streams well past the
output tokens asked for (65,536 when none were), reasoning included, or after
30 minutes, and the call fails saying so.

A local server's context length is its own setting, not the model's: Ollama
runs a model at 4,096 tokens on most computers unless told otherwise, and a chat's first
request, with Tavi's instructions and its hundred tools, takes far more. How
much is the model's own doing: gpt-oss writes tools out briefly and reads about
19,000 tokens, and a model sent them as JSON, such as Qwen 3.5, more than twice
that, so give it 64K. That is the full tool set; a local model's chat has the
compact one unless you ask for the full one (`tools.profile`), and 16K is enough.
A server given less silently cuts what does not fit, and
answers whatever end of the prompt it kept, so a call whose server reports
reading far less than was sent (under one token per eight characters, tool
definitions counted at half their JSON length, since a template such as
gpt-oss's renders them far more compactly) fails with a note saying so and
naming the setting to raise. On Ollama, set the
context length in its Settings or with `OLLAMA_CONTEXT_LENGTH`, or make a model of your own with `PARAMETER num_ctx 16384`
in a Modelfile. On llama.cpp's `llama-server`, `-c` sets it; Tavi reads it from the
server's `/props` when it lists the server's models, and records there too whether
a projector is loaded (`--mmproj`, `modalities.vision`), so a model of any name that
the server reads images with is sent them. On LM Studio, it is the model's
Context Length in its load settings.
The compact set's first request is about 2,800 tokens to gpt-oss and 5,600 to
Qwen 3.5; the rest of the 16K is for the conversation. Under `voice`, give it 8K.
`tavi models test` holds a server on this computer to the request
itself, and `tavi models suggest` asks for these figures. It reads
the stored `tools.profile` only: an owner started with `--tool-profile full`
(or `TAVI_TOOL_PROFILE`) still gets a 16K suggestion.

Ollama also unloads a model five minutes after its last request, so the next
turn waits for it to load again. `tavi serve --local-keep-alive -1` (or
`TAVI_LOCAL_KEEP_ALIVE`) keeps it loaded: after each call on an Ollama
connection, Tavi asks Ollama's own API to keep that model for the given time
(`-1` always, or `30m`, `24h`). Ollama's OpenAI-compatible endpoint takes
neither a keep-alive nor a context length, so the context length stays the
server's setting above. A server started with `OLLAMA_KEEP_ALIVE=-1` needs
neither.

### Roles

| Role | Used for |
| :--- | :--- |
| `main` | Runs chats; its fallback takes over on failure. |
| `fast` | The cheaper model routing and heartbeat checks use. |
| `extraction` | Reads pages for the browser tools (`browser.extract`, `browser.find`), and runs memory's background calls: the flush before a rollover, the idle review, the weekly tidy-up. Falls back to `fast`, then `main`. |
| `compaction` | Writes the summary that folds older history once a chat's context fills. Falls back to `fast`, then the chat's own model. |
| `embedding` | A text-embedding model, called through the connection's `/embeddings` endpoint. Only an explicit binding is used, never the workspace default. Memory uses it for hybrid recall (`tavi memory config retrieval hybrid`). |

The summary, the flush and the idle review use their role when you bound it,
else `fast` when that is bound, else the chat's own model. None of them uses a remote role for a chat that used
or runs on a local model. A finished task's activity title and summary are
written by the workspace's `activitySummaryModel` when set, else by `fast`
when bound, else by the task's own model, under the same local rule; a chat
keeps the first title written for it as it goes on (only its summary
follows, and a later pass asks the model for the summary alone), and a task whose words have not changed since its summary was
written is not summarized again. The summary also stays on the chat's own model when the
role's known context window is too small for the span. The summary folds older
history once the conversation passes half the model's window (the catalog's,
from `tavi models discover`), capped at 64,000 tokens, or at 128,000 once the
chat's current model reports prompt-cache reads; with no known window, at
32,000 tokens, or 6,000 for a model on a local connection. A request past 85% of
a known window is folded before it is sent. Embedding calls are
metered like any other (purpose `embedding`, usage only, never the texts), and
a chat on a local connection never has its texts sent to a remote embedding
connection.

### PDF input

`--pdf-input` says whether a PDF a tool hands the model is sent to it as a
file. It is on by default for the OpenAI and OpenRouter endpoints, off
everywhere else, and never for Anthropic's compatibility endpoint, which drops
files; `--pdf-input none` turns it off. On another endpoint it cannot be set by
hand: `tavi models probe <id> --pdf` sends the model a one-page PDF holding a
random code, and PDF input goes on only when the model quotes the code back.
`--pdf-engine` picks OpenRouter's file parser.

### Native video

Native video is per model, and off until you turn it on. Without it, a chat
sees a video through at most three still images.

- **Which models.** One qualifies when the provider's catalog says it takes
  video (`tavi models discover` records it), or when
  `tavi models probe <id> --video` passes. The probe sends a 4-second clip of
  four random digits, encoded by your FFmpeg, and the model must read them back
  in order. Never on OpenAI's or Anthropic's endpoints.
- **Turning it on.** `tavi models video <id> --enable <model>` prints what it
  means (the whole clip, every frame and its sound, goes to the provider each
  time it is viewed) and turns it on only with `--yes`. In the canvas,
  a connection's page under Settings → Models lists its models under **Native video**: a
  switch for each model that reads video, which shows the same words and asks
  before it turns on, and **Test** for any other. The picker badges a model
  that reads video, and **Video analysers**' **Check** shows what `doctor` says
  of FFmpeg and the analyser chains.
- **What it keeps.** The setting stays across edits of the connection, and goes
  when its endpoint changes.

A clip is sent whole only when it is MP4, MOV or WebM, up to 2 minutes and 20
MiB, the whole clip is asked for, and a person is in the chat. See
[VIDEO.md](VIDEO.md).

## System prompt

The base instructions every chat runs under, from its next message. Settings →
Instructions edits them in the canvas; the CLI does the same over the owner.
The shipped default (`tavi-default-5`) treats search results as leads: for
exact current figures (prices, schedules, availability) the model opens a site
that has them, with the browser when it is offered, or says the figures are
unverified. It also tells the model that untrusted content arrives fenced as
data (see [SECURITY-MODEL.md](SECURITY-MODEL.md)), and to write at most one short
sentence before a tool call, never repeating what it just wrote or read: each
step's words are sent again on every later call of the turn. It asks for
independent read-only calls (reads, searches, lookups) to be sent together in
one step, since they run at the same time. If you say you attached a file and
none reached the turn, it says so rather than searching the disk: task folders
are not where your files are. A chat that started on an earlier version keeps
it; a new chat starts on `tavi-default-5`.

```bash
tavi system-prompt show
tavi system-prompt set --file ./my-prompt.txt
tavi system-prompt set --preset compact        # short shipped preset for small local models
tavi system-prompt set --preset voice          # one or two spoken sentences, no markdown
tavi system-prompt reset
tavi system-prompt preview --agent <agent-id>
```

`preview` lists what a new task's model request is built from, in order and
with lengths: the shipped default (or your prompt, with the default it replaces
struck out), the agent's persona, then the runtime facts and the memory and
skills context generated for each call (the facts shown as a sample, the
context with how many skills are active). It uses the same composition the
runtime does, so it cannot drift from what the model receives. With `--chat <id>`
it lists what that chat's next turn is built from: its own instructions too and,
in a device's own chat, what that device is.

How the request is composed:

- The memory and skills context is not part of the instructions: it is sent as
  a block of quoted data just before the person's newest message.
- The facts that hold for the whole turn are part of the instructions. The
  call's own step and tool-call budget and the local time are sent as a short
  note at the end of the request, after the conversation, so the instructions
  stay cacheable from call to call.
- A persona is appended after the base rather than replacing it (an edited
  persona is read again at each model call). A chat's own instructions
  (`tavi tasks instructions`) are the top layer, after the base and any
  persona. Those of a device or a chat app's conversation are kept with it, for
  its later chats too ([DEVICE.md](DEVICE.md#what-a-device-is-for)).
- A routine keeps its own pinned instructions, and the compaction summary call
  keeps its own prompt.

The file is read exactly as written (multiline and surrounding whitespace
kept), up to 20,000 JavaScript string code units, which is what the DOM counts,
so an astral character counts as two. Changes apply from the next message: a
new chat, and each existing chat's next message (Home included), run under the
saved base, while a turn already running keeps the base it was admitted under.
An approval or an answer resumes it under that base, so a turn never switches
prompts halfway. A chat whose base was an explicit one keeps it. A message
whose base did not change is sent the same instructions, byte for byte, so a
provider's prompt cache of them still holds.

Writes are a compare-and-set (`--expected-revision <n>` asserts the revision),
so two editors cannot silently overwrite each other: a stale write is refused,
and a timed-out write is an unknown outcome to check rather than a rollback.
The text is stored locally and sent to the model you run; do not put
credentials in it. Resetting it does not erase the per-task copies.

## Workspace settings

`tavi config` reads and changes one workspace's settings (`--workspace <id>`,
default `default`). On a live owner the change applies to the next model call;
without one the data directory is changed directly. The canvas
changes most of the same keys in Settings: `skills.suggestions` (**Skill
suggestions**) and `tasks.home` (**Your to-do list**, listing Tavi and the MCP
servers this workspace allows and has enabled) under **Abilities**, and
`models.toolDeferral` (**Rarely used tools**) under **Advanced**, and
`models.ollamaThinking` (**Think before answering**) under **Models**, where a
connection is an Ollama.

```bash
tavi config get [key]           # one setting, or every setting
tavi config set <key> <value>
tavi config unset <key>         # back to the default
```

`--expected-revision <n>` makes a write a compare-and-set.

| Key | Values | Default | Meaning |
| :--- | :--- | :--- | :--- |
| `workspace.timezone` | IANA zone, e.g. `Europe/Berlin` | the owner host's zone | The zone the agent states the local time in, and that "today" and relative times resolve in. |
| `operator.name` | one line, up to 80 characters | unset | What you are called; onboarding's about step sets it. |
| `workspace.locale` | `en`, `bg` | `en` | The language Tavi speaks to you in. Chat replies, channel messages, the canvas and the terminal follow it; CLI help, usage errors and `--format json` stay in English. See [LANGUAGES.md](LANGUAGES.md). |
| `activity.summaries` | `on`, `off` | `on` | Whether a finished task gets a generated title and one-line summary. |
| `activity.summaryModel` | `<connection>/<model>` | the workspace's `fast` role when bound, else the task's own model | The model that writes summaries; never used for a task on a local connection when it is remote. |
| `chat.home` | `on`, `off` | `on` | Whether the workspace has a Home chat that `tavi chat` and the canvas open on. Off, `/new` starts separate chats. |
| `chat.home-dm` | `<connection>:<sender id>[,...]`, or `off` | `off` | Your own chat-channel DM identities whose private chats with the bot are turns of your Home. Needs `chat.home` on. See [CHANNELS.md](CHANNELS.md). |
| `models.keptRequests` | `0`–`1000` | `10` | How many of a task's newest model calls keep their whole request; older calls keep usage, cost and a hash. |
| `models.maxOutputTokens` | `256`–`1000000` | `16384` | The most one model call may write (its `max_tokens`); a heartbeat's or an idea's own cap is used instead. A provider that refuses a call because the key can pay for fewer tokens (OpenRouter's "can only afford N") gets the same call once more, asking for that many. |
| `scheduled.monthlyTokenBudget` | tokens, 1,000 or more | none | What the workspace's schedules and routines, with their workers, are meant to use in a calendar month in its zone. Your Home is told once a month at 80%; nothing is stopped. `tavi doctor` and the Schedule page show the month's total either way ([AUTOMATION.md](AUTOMATION.md#schedules)). |
| `models.promptLayout` | `v1`, `v2` | `v2` | How a model call's prompt is laid out for prompt caching. `v2` is the cache-stable layout (see [ARCHITECTURE.md](ARCHITECTURE.md#token-and-prompt-cache-behaviour)), the default; `v1` is the layout earlier releases sent, and setting it is the rollback. Read on every model call, so a change reaches a running task's next call. |
| `tasks.home` | `tavi`, `mcp:<server>` | `tavi` | Where you keep your tasks. `tavi`: Tavi's own to-do list (`todos.*`). `mcp:<server>`: a task app connected as an MCP server (such as `tavi mcp add todoist --preset todoist`); the system prompt then sends your to-dos there and `todos.*` keep only Tavi's own follow-ups. No sync: `tavi todos export`, or ask in a chat to move them ([AUTOMATION.md](AUTOMATION.md#to-dos)). |
| `models.toolDeferral` | `auto`, `on`, `off` | `auto` | Whether an attended chat's rarely used built-in tools wait behind `tools.search` under `v2`. `auto` defers them unless the chat runs on a local model, which keeps the whole list; `on` always; `off` never. Whatever it says, a list past the 128 tools one request may carry defers the families. See [TOOLS-AND-SKILLS.md](TOOLS-AND-SKILLS.md#how-a-turns-tool-list-is-built). |
| `models.ollamaThinking` | `on`, `off` | `off` | Whether a chat's model on Ollama (a connection on port 11434) thinks before it answers. Off, each call of a chat, a schedule or a routine asks it not to (`reasoning_effort: none`), as the short calls behind a chat, such as its summary, always do: a small model can think for minutes over one step, and in a trial of Qwen 3.5 9B it chose the right tool as often without. A version of Ollama that refuses the switch is asked without it. No other provider is sent anything. |
| `tools.profile` | `auto`, `full`, `compact`, `voice` | `auto` | Upfront tool set. `auto` is `compact` for a chat on a local model and `full` for any other. `compact` keeps a small everyday core (~10 tools + `tools.search`) up front, in fewer words, and defers every other authorized tool behind `tools.search`, so a local model's 16K context holds a turn, a channel's and a schedule's too. `voice`, for attended chats, offers only `tools.voiceCore`, no `tools.search`, and at most two model steps a turn (three when the first only reads memory or has a proposal refused, up to ten while it moves the device), for spoken chats on a device. `tavi serve --tool-profile` overrides it for every workspace on that owner. See [TOOLS-AND-SKILLS.md](TOOLS-AND-SKILLS.md#toolsprofile-compact-and-voice). |
| `tools.voiceCore` | comma-separated tool ids, 1–8 | `reminders.spoken,reminders.list,reminders.cancel,memory.search` | The only tools a chat under `tools.profile voice` is offered. Set, it holds the chats of [devices served by name](DEVICE.md#devices-by-name) to it too, whatever the profile, except one given [tools of its own](DEVICE.md#how-it-speaks). `reminders.spoken` is the compact spoken form of `reminders.create` (a once-only or daily reminder), offered only to a voice core. An id the workspace does not have, or may not use, is left out. Where the computer's own screen has [pages for what you ask](DEVICE.md#devices-by-name), what is said to it is also offered `prices.quote`, `weather.forecast` and `screen.pages`. |
| `browser.noThumbnailHosts` | comma-separated hosts (`*.domain` matches subdomains), `none` | common webmail and payment hosts, and `*.bank` | Hosts whose pages never get a Command Center thumbnail. Replaces the default list. |
| `browser.sessionIdleMinutes` | whole minutes, `0`–`1440` | `30` | How long a browser session nobody is using stays open before it closes; its sign-ins stay in the profile. `0` keeps it until it is closed. |
| `browser.downloadMaxMiB` | whole MiB, `1`–`4096` | `256` | The largest file a browser download keeps; a larger one is cancelled and refused. |
| `browser.visionEngine` | `generic`, `native` | `generic` | What drives `browser.vision_act`: Tavi's own loop, or (experimental) the model's native computer-use tool on a native Anthropic connection or OpenAI's API, each action still run and checked by the browser. |
| `browser.visionMarks` | `auto`, `on`, `off` | `auto` | Whether acting by sight draws Set-of-Marks ref badges on its screenshots. `auto` draws them for a local model that is not a pointing model and sends any other model a clean screenshot with the elements listed beside it; `on` draws them for every model, `off` for none. See [BROWSER.md](BROWSER.md). |
| `desktop.grantedApps` | comma-separated bundle ids or app names, `none` | none | The apps experimental desktop control (`tavi.desktop`) may see and act in, each at its built-in tier. See [DESKTOP.md](DESKTOP.md). |
| `travel.flightSearch` | `on`, `off` | `on` | `travel.flights_search` asks Kiwi.com's public flight search (and Google Flights, below). Off, it refuses and the agent browses flight sites. |
| `skills.suggestions` | `on`, `off` | `on` | Whether the agent may offer, unasked, a procedure that worked as a skill for you to review (`skills.propose`). Off, it offers one only when asked. |
| `travel.googleFlights` | `on`, `off` | `on` | Flight searches ask Google Flights too (unofficial, best effort): through SerpApi with a key stored as the credential `serpapi`, else Google's own page, one-way fares only (a return trip gets them each way, as a reference). Answers link it to confirm a fare. |
| `pdf.enabled` | `on`, `off` | `on` | The PDF tools. Off, they refuse every call and the canvas takes no PDF upload. |
| `video.enabled` | `on`, `off` | `on` | The video tools. Off, they refuse. |
| `video.keepDays` | `1`–`3650` | `30` | How long a video or voice message from a channel, mail or the web is kept; a video's frames stay with its chat. |
| `tools.redactResults` | `on`, `off` | `on` | Mask credential shapes in tool results as `[redacted:<kind>]`. |
| `tools.parallelReads` | `1`–`32` | `8` | How many independent read-only calls of one model step run at the same time. `1` runs every call in turn. Results, cards and approvals keep call order whatever it says. See [TOOLS-AND-SKILLS.md](TOOLS-AND-SKILLS.md#parallel-read-only-calls). |
| `voice.followUpMs` | `0`–`60000` | `6000` | How long a spoken device keeps listening without its wake word once it has finished speaking, in milliseconds. `0` asks for the wake word every time. See [DEVICE.md](DEVICE.md#taking-turns). |
| `voice.endpointMs` | `200`–`3000` | `600` | The silence that ends what you say to a spoken device, in milliseconds. After the device asked a question it waits 60% of it (never under 200). See [DEVICE.md](DEVICE.md#taking-turns). |
| `voice.sessionIdleMs` | `0`–`86400000` | `600000` | How long, in milliseconds, a spoken device may be quiet before the next thing said starts short. A [device served by name](DEVICE.md#devices-by-name) then begins its one chat afresh: what was said stays there to read, and the model starts without it. Under `tavi serve --profile device`, Home's conversation is folded in the background, so the next turn starts short and never waits for it; a turn that starts meanwhile cancels the fold, and the memory it may suggest is drafted behind the next turn, at background priority. `0` never. See [DEVICE.md](DEVICE.md#taking-turns). |
| `voice.speculativePrefill` | `on` or `off` | `off` | Under `tavi serve --profile device` only, whose model is local: a spoken device's stable partial transcript (`device partial`) starts the model reading the prompt it would make (the last reply's call, that reply, and the words so far) before the person has finished, so the turn finds it cached. One call at a time, never while a turn runs, never for a backchannel or a fast intent. See [DEVICE.md](DEVICE.md#taking-turns). |
| `camera.glanceBudgetMs` | 500–60000 | `4000` | How long a spoken device's camera glance may take its model to read. The picture asked of the sidecar is the largest of 224, 336, 448, 560 and 768 pixels on its longer side that fits, by what `tavi models bench --vision` measured of Home's model; with no measurement it is 448. While the board conserves (`device.qos`) a glance is one size smaller, and at `minimal` the smallest. See [DEVICE.md](DEVICE.md#looking-through-the-camera). |
| `camera.listed` | JSON | none | The home's own cameras `camera.look` may look through, by name: `[{"source": "home-assistant", "entity": "camera.front_door", "name": "front door"}]`, at most 8, each name and entity once. Written by `tavi camera add` and `remove`. See [DEVICE.md](DEVICE.md#looking-through-the-camera). |
| `voice.shortFirstChunk` | `on` or `off` | `off` | A spoken reply's first chunk closes at its first comma or semicolon once it is 20 characters long, rather than 60, so the device's first synthesis is a second or two of audio and it starts speaking sooner. Later chunks are cut as before. See [DEVICE.md](DEVICE.md#speaking-a-reply). |
| `voice.ignoreDirections` | `from..to[:label],…` or `none` | none | Sectors around a spoken device whose speech it does not act on, in degrees clockwise from the first number to the second (0 ahead, positive to its right), such as `130..160:tv` for a television; up to 4, each at most 120° wide, one may cross behind the device (`170..-170`). Needs a sidecar at device protocol 10 that says where speech came from. Not even "stop" is heard from there. Approved `voice.ignoreDirection.*` memories the owner learned add sectors after these; setting this by hand revokes them. See [DEVICE.md](DEVICE.md#speech-from-the-television). |
| `voice.ignoreBeams` | `beam,…` or `none` | none | The microphone array's beams (0–15) whose speech the device does not act on, for an array that names beams and no angle; up to 8. |
| `voice.directionMinConfidence` | 0–1 | `0.6` | A direction less sure than this counts as none, and its speech is acted on. |
| `voice.hints` | `phrase[~misheard…][@lang],…` or `none` | none | Names a spoken device's recogniser should expect, as they are written, with up to three ways each has been misheard and its language, such as `Zlatina~Slatina,Пирин@bg`; up to 64. A hint that reads as an instruction is refused. Sent ahead of the approved `voice.hint.*` preference memories ([DEVICE.md](DEVICE.md#names-the-recogniser-should-know)). |
| `voice.moodTag` | `on` or `off` | `off` | Under `tools.profile voice` (which `tavi serve --profile device` sets), every chat's model is asked, typed chats included, to begin its reply with a mood tag (`[neutral]`, `[happy]`, `[sad]`, `[angry]`, `[relaxed]` or `[surprised]`). The device never says it, and its face and head show that mood while the reply is said and three seconds after. The chat keeps the reply as the model wrote it, tag included. Off by default until the mood-tag eval (`evals/display/`) finds no tag reaching speech on the small models a board runs: turned on, a tag a model writes in a form the owner does not expect may still be said. See [DEVICE.md](DEVICE.md#speaking-a-reply). |
| `sensor.onArrive`, `sensor.onLeave`, `sensor.onWave`, `sensor.onTap` | one line, up to 500 characters | unset | What Home is asked when a spoken device's camera sees someone arrive, leave or wave, or someone taps the device (`motion.tap`), such as "Greet whoever came in, briefly". Unset (`tavi config unset`), the event starts no turn. See [DEVICE.md](DEVICE.md#what-the-device-sees). |
| `sensor.chat` | one line, up to 80 characters | unset | The side chat of Home a spoken device's sensor turns run in, by its title, such as `Garage`: the first opens it from Home (or, with no Home yet, begins Home, and the next opens it), each after continues it, and Home gets a notice each time it settles. Keeps a room's sensor turns out of Home's own conversation. A side chat the person renames is theirs, and the next sensor turn opens another. Unset, they run in Home. See [DEVICE.md](DEVICE.md#what-the-device-sees). |
| `sensor.quietHours` | `HH:MM-HH:MM` or `off` | the hours outside the heartbeat's active hours when the heartbeat is on, else `22:00-08:00` | When a device's sensors start nothing, in the workspace's time zone (a span may cross midnight, and is read on the wall clock, so a daylight-saving change inside it moves nothing). They are also what "last night" means when you ask how a room was, where they are a night; with `off` it is `22:00-08:00`. Smoke, CO and water alarms (`safety.*`) pass. When the board's clock is not synchronised the hours follow it anyway, and `tavi doctor` says they may be off. See [DEVICE.md](DEVICE.md#what-the-device-sees). |
| `sensor.debounceMs` | `kind=ms,...` or `none` | `60000` for each kind | The least time between two turns one sensor kind starts, such as `presence.entered=120000`, counted on the owner's monotonic clock. Each 0–86,400,000 ms (a day), at most 32 kinds; a `safety.*` kind and the device's own kinds (the mute switch, a pickup) are refused here and in `sensor.turnsPerHour`. |
| `sensor.turnsPerHour` | `kind=n,...` (0–60) or `none` | `6` for each kind | The most turns one sensor kind starts in an hour, such as `gesture.wave=3`. |
| `motion.reflexes` | Any of `faceVoice`, `stopOnPickup` and `expressive`, comma-separated, or `none` | `stopOnPickup,expressive` | The motion controller's own reflexes that are on: `faceVoice` turns the head toward a voice (off while the device is muted), `stopOnPickup` stops the motors when the device is lifted, and `expressive` lets a version 3 head move a little on its own (a sway, a nod as you finish speaking, a look toward your voice), head only and inside a small envelope, never after a stop, in quiet hours, asleep or under load. The controller is told at once. See [DEVICE.md](DEVICE.md#moving). |
| `sensor.decide` | `off`, `shadow` or `on` | `shadow` | Whether the decision model chooses if a sensor's observation is worth acting on now, later or not at all. `shadow` decides and logs (`tavi device status --decisions`) but acts as `off`, the hard rules alone. It never passes a rule. See [DEVICE.md](DEVICE.md#what-the-device-sees). |
| `sensor.os` | `idle,mic,power,focus` (any of them) or `none` | `none` | Which of this computer's probes Tavi reads, about once a minute: how long since the last keyboard or mouse input, whether another program records from the microphone (Linux and Windows), whether it runs on battery and is held back by heat, and Do Not Disturb (GNOME). Only the answer is kept, in memory; a probe the computer cannot answer is marked unavailable in `tavi doctor`. Never read on a device's owner (`--profile device`): set there, it is saved with a warning that it takes effect only on a desktop owner. See [Let Tavi know when you are busy](use-cases/run-and-maintain/let-tavi-know-when-you-are-busy.md). |
| `sensor.sources` | Set with `tavi sensor source add` | none | The home systems Tavi reads sensors from: Home Assistant's address, or an MQTT broker's that carries Home Assistant's discovery messages (Zigbee2MQTT), the entities you listed and the credential its token or password is kept under. Only those entities are read; what they say is an outside system's, never an instruction, and at most three alarms an hour are taken from it. `tavi doctor` says whether it is connected. See [Connect your home's sensors](use-cases/run-and-maintain/connect-your-homes-sensors.md). |
| `home` | Set with `tavi sensor place`, `unplace`, `room`, `history` and `comfortable`, and `tavi home place`, `remove` and `server` | none | The one list of the home's rooms, in the order they are shown and each with the other names it goes by, and of what is in them, by the names you gave: its lights and plugs ([HOME.md](HOME.md)), and which sensor of `sensor.sources`, or which reading of a device of yours, is what. Its `matter` names the Matter servers that the home runs itself. Your devices stand in the same rooms (`tavi device area`). The screens of your devices show it, each only the kinds you turned on for it (`tavi device shows`), and of up to 40 rooms the first 12 that have something to show. A sensor named here and not listed in `sensor.sources` is read too, and only shown: it starts nothing and raises no alarm. Its `history` says which readings are remembered, and for how long: none without it. Its `comfortable` says from where to where a temperature and a humidity are comfortable, in the home or in one room by itself: 19 to 24 °C and 30 to 60% without it. A room that is `outside`, a balcony or a cellar, is called neither. See [DEVICE.md](DEVICE.md#the-homes-sensors-on-its-screen). |
| `sensor.learn` | `off`, `on` or `frozen` | `off` | Whether the decision model learns, for each kind and part of the day, from the times you let what a sensor started stand or stopped it, within bounds; `frozen` keeps using what it learned and stops learning in the background (`tavi sensor review --relearn` still learns on request). A lesson is learned only when your answers rule out the device's target (four in five let stand), and is used only when a replay of the stored decisions scores it better. `tavi sensor review` shows it. See [DEVICE.md](DEVICE.md#what-the-device-sees). |
| `sandbox.domains` | comma-separated hosts or `*.domain`, optionally with `:port`, or `@registries` | none | Domains this workspace's `sandbox.run` may reach, beside `serve --sandbox-domain`. See [SANDBOX.md](SANDBOX.md). |
| `sandbox.network` | `granted`, `ask` | `granted` | `ask` lets a `sandbox.run` name hosts nobody granted in `requestDomains`, which a person approves on its card for that call alone (no rule or unattended run does). See [SANDBOX.md](SANDBOX.md#network). |
| `security.taint` | `off`, `observe`, `enforce` | `enforce` | How the approval gate treats calls after untrusted content entered the chat. `observe` and `off` are opt-outs that `tavi serve` (at start) and `tavi doctor` warn about. `serve --taint-policy` overrides it. See [SECURITY-MODEL.md](SECURITY-MODEL.md). |
| `security.injectionDetector` | `off`, `patterns`, `model` | `patterns` | The detector that flags calls made after a likely prompt injection. See [SECURITY-MODEL.md](SECURITY-MODEL.md). |
| `mcp.servers` | comma-separated server ids | none | The MCP servers whose tools this workspace is offered. See [MCP.md](MCP.md). |
| `mcp.people` | comma-separated server ids (each also in `mcp.servers`) | none | The MCP servers that people bound on a channel, without an account at home, are offered (`tavi mcp people`). See [MCP.md](MCP.md). |
| `memory` | JSON | memory on, suggestions on | The whole memory section; `tavi memory config` changes one key at a time. See [MEMORY.md](MEMORY.md). |
| `ui.roles` | JSON, e.g. `{"browser-view":"acme.browserview"}`; `"off"` per role | the built-in (`tavi.browserview`) | Which plugin fills each UI role. See [MODS.md](MODS.md). |
| `ui.placements` | JSON per `<plugin-id>/<contribution-id>`: slots, or `"hidden"` | each manifest's own | Where plugin UI contributions are shown. See [MODS.md](MODS.md). |

## Workspace settings: timezone and task summaries

### Timezone

Each workspace has a timezone. The agent is told the current local time in it
on every model call, so "tomorrow" or "next Monday at 10" resolves in your zone
rather than the server's. Until you choose one, the owner host's zone applies.
Settings → Account (Settings → People while the hub is on) picks it from a
searchable list, whose first entry, the zone of Tavi's computer, goes back to
the default; the CLI does the same:

```bash
tavi config get workspace.timezone              # workspace.timezone = Europe/London (default: host zone)
tavi config set workspace.timezone Europe/Berlin
tavi config unset workspace.timezone
```

A name the platform does not know is refused. The change applies to the next
model call, including in a task that is already running.

While people sign in to this Tavi (`tavi hub on`), this zone and the language are
the household's: they are for everybody who has not chosen their own in Settings →
Account.

The web canvas says times in this zone too, not the browser's: a question's
deadline and answer receipt, when a memory record was last used, routine runs
and deliveries, instruction revisions and follow-ups. A time today shows alone
("14:30"); any other day adds it ("Tue 29 Sep 14:30").

### Your name

Your own name is a workspace setting too, which onboarding's about step sets:
`tavi config set operator.name "Robin"` (one line, up to 80 characters;
`tavi config unset operator.name` clears it).

### Task summaries

Task summaries are on by default. When a task finishes, the owner makes one
small model call (at most 60 output tokens, no tools) that gives it a short
title and a one-line summary, such as "Finish the SEO action plan / Delivered
the 90-day roadmap PDF", rather than the raw first line of the prompt. A
cancelled task's summary says why. A task that failed gets no call: it keeps the
title and summary it had, and its error says why. A task continued with a follow-up is
summarized again when it finishes again. The call is recorded against the task
like any other, so it shows in its cost.

The summary is written by the workspace's `fast` role when one is bound, else
by the same connection and model the task used. You can name another model with
`activity.summaryModel`; neither is ever used for a task that ran on a
local connection (a `localhost`/loopback or unix-socket endpoint, or one added
as local-only, such as Ollama, LM Studio or `llama-server`) when the chosen model is remote:
that task's own model writes its summary. The same holds for a task that used
several connections: if any of them was local, no remote model summarizes it
(the task is then left with its prompt's title).

To turn summaries off (no call is made; tasks that finish from then on keep the
first line of their prompt as the title, while a task summarized earlier keeps
its generated title and summary), use Settings → Abilities or:

```bash
tavi config set activity.summaries off
tavi config set activity.summaryModel ollama/llama3.1   # optional: <connection>/<model>
tavi config unset activity.summaryModel                  # back to fast, else each task's own model
```

## Web search

![Settings → Abilities → Web search: the services a search asks, in their order](assets/screens/settings-search.png)

`web_search` uses a single available provider automatically. With several, say
which are asked, and in what order, in Settings → Abilities → Web search or with
`tavi search order` (see
[PLUGINS.md](PLUGINS.md#web-provider-selection-and-receipts)). It is a gated
tool, and every workspace is seeded once with the `seeded-web-search` allow
rule, so chats and schedules run it without a round (existing workspaces get
the rule at their next start; remove it, or add an `ask` rule, to be asked
again). Under taint a search still asks when the chat holds private data, or
when the query is shaped like data leaving; in any chat, a query that looks
like a key or token asks once before it goes, and a run nobody attends is
refused it ([SECURITY-MODEL.md](SECURITY-MODEL.md#a-web-searchs-query)).
`tavi onboard`'s search step says so once a provider is added, and `tavi
doctor`'s `webSearch` section says whether the rule is still there. When no
provider answers, the error carries each provider's own reason (a refused
query's explanation included, such as Tavily's refusal of a bare `site:` query)
so the model can reword it.

```bash
tavi credentials set search.brave --file ~/.config/tavi/brave.key
tavi search add brave --kind brave --credential search.brave
tavi search add home --kind searxng --base-url http://127.0.0.1:8888
tavi search list | test <id> [--query <text>] | enable <id> | disable <id> | remove <id>
```

| Kind | Key | Notes |
| :--- | :--- | :--- |
| `tavily` | optional | Runs keyless without `--credential`. |
| `brave` | required | |
| `serper` | required | |
| `searxng` | none | Your own instance (`--base-url`), with `json` in its `search.formats`. |

A search key must be stored under `search.<name>` or the kind's own prefix
(`brave.<name>`), and a model connection can never use such a key. A running
owner offers `web_search` once an enabled provider exists: adding or enabling
one (the first included) takes effect from the next turn, with no restart;
disabling or removing one excludes it from new calls immediately. The canvas's
**Web search** view adds, tests, enables and removes providers too.

## Owner flags

What tools may reach, and how the owner runs, is set by `tavi serve` flags.
Nothing is reachable by default. The most used:

| Flag | Meaning | Default |
| :--- | :--- | :--- |
| `--connection`, `--model`, `--api-key-file` | Pin the model instead of the configured default | the configured default |
| `--allow <tool>` | Let every task call this gated tool without an approval round (repeatable; `*` refused) | none |
| `--http-allow-host <host>` | Hosts `http.request` and `web_fetch` may reach (exact or `*.suffix`); with none they are not offered | none |
| `--http-credential-host <ref>=<host>` | Bind a credential reference to a host it may be sent to | none |
| `--browser-allow-host <host>` | Hosts the browser may open when nobody was asked; the only way to let it open this machine or a private network address, listed as `host:port` | none |
| `--messaging-allow-destination <dest>` | Destinations `messaging.send_to` may address | none |
| `--messaging-allow-tool <tool-id>` | A held-back tool a chat-started task may use, in your own one-to-one chats | none |
| `--fs-root <path>` | A folder a chat may use as its working folder or attach (repeatable) | none |
| `--folder-cap`, `--chats-cap`, `--free-space-floor` | Working-folder budgets (K, M, G, T are powers of 1024) | 2GB, 20GB, 1GB |
| `--sandbox-domain`, `--sandbox-read`, `--sandbox-credential`, `--sandbox-memory`, `--sandbox-pids`, `--sandbox-cpu`, `--sandbox-tier`, `--sandbox-nested` | The shell sandbox; see [SANDBOX.md](SANDBOX.md) | |
| `--video-ffmpeg`, `--video-ffprobe`, `--video-allow-unconfined` | The video tools' FFmpeg | first on `PATH` |
| `--pdf-allow-unconfined` | Run the PDF parser child unconfined where the sandbox is unavailable, rather than refuse PDF calls | off |
| `--taint-policy <mode>` | Override every workspace's `security.taint` | unset |
| `--approval-expiry <hours>` | How long an approval sent to a chat or email waits (0.25–720) | 24 |
| `--log-file`, `--log-rotate-bytes`, `--log-keep` | The owner's log; see [OPERATIONS.md](OPERATIONS.md#logs) | `<data-dir>/logs/tavi.log`, 5242880, 3 |
| `--drain-deadline <ms>` | Shutdown deadline | 10000 |
| `--retention-sweep-artifacts` | Let the six-hourly sweep delete non-report artifacts | off |
| `--dev-plugin <path>` | Load a plugin folder without installing it; refused under a service | none |

`tavi serve --help` and [CLI.md](CLI.md#tavi-serve) list them all.

## Environment variables

| Variable | Meaning | Default |
| :--- | :--- | :--- |
| `TAVI_DATA_DIR` | Data directory (after `--data-dir`) | `$XDG_DATA_HOME/tavi` when that is set, else `~/Library/Application Support/tavi` on macOS, `~/.local/share/tavi` on Linux and `%LOCALAPPDATA%\tavi` on Windows |
| `TAVI_API_KEY_FILE` | Model key file for a run (after `--api-key-file`) | unset |
| `TAVI_BASE_URL` | Base URL of the default OpenAI-compatible endpoint when no connection is configured | `https://api.openai.com/v1` |
| `TAVI_ORGANIZATION` | `OpenAI-Organization` header | unset |
| `RHUMB_KEY` | [Rhumb](https://rhumbdata.com) API key for `tavi models suggest` (`RESOLVER_KEY`, its old name, is read when it is unset): a local model that fits the machine and price sheets for the cloud connections, printed and never applied ([CLI.md](CLI.md#tavi-models)) | unset: off, nothing is sent |
| `RESOLVER_URL` | Model resolver base URL | `https://rhumbdata.com` |
| `TAVI_CREDENTIAL_KEYCHAIN` | `off` keeps a new credential key out of the OS keychain: a new data directory then starts unencrypted, and `tavi credentials encrypt` writes a key file | the OS keychain where available |
| `TAVI_SANDBOX` | `off` turns `sandbox.run` off, as `serve --sandbox-tier unavailable` does | on where the host supports it |
| `TAVI_BROWSER_DOWNLOAD` | `0` never downloads the browser when a chat first opens a page, `1` does so on a Raspberry Pi too ([BROWSER](BROWSER.md)) | on; off on a Raspberry Pi |
| `TAVI_BROWSER_HEADED` | `1` opens the agent's browser in an off-screen window instead of headless; on Linux it then runs outside the sandbox | headless |
| `TAVI_BROWSER_LINUX_CHROMIUM` | `headless-shell` runs Playwright's headless shell only in a confined Linux launch; `auto` prefers the full Chromium where it starts confined | `auto` |
| `TAVI_SCREEN_READER` | `1` asks setup's prompts as plain numbered lines, as `--plain` does | Ink prompts at a terminal |
| `TAVI_SERVICE` | `1` marks an owner as a service (`tavi service unit` sets it): no setup offer, no `--dev-plugin` | unset |
| `TAVI_PERSISTENCE_MODE` | `worker` or `in-process`: where SQLite and directory ownership run (after `--persistence-mode`) | `worker` (`in-process` under `--low-memory`) |
| `TAVI_LOCAL_KEEP_ALIVE` | How long a local Ollama model (a connection on port 11434) stays loaded after each call, as `serve --local-keep-alive`: `-1` (always), `0`, or seconds, minutes or hours (`30m`, `24h`); another value is ignored | unset: Ollama's own (5 minutes) |
| `TAVI_BACKGROUND_MODEL_IDLE` | Seconds (0–3600) a model must have had no chat call before a background call starts on it, as `serve --background-model-idle`; another value is ignored | unset: off |
| `NODE_COMPILE_CACHE` | Node's own: the folder for the compile cache every `tavi` command keeps ([LOW-MEMORY.md](LOW-MEMORY.md#3-install-a-low-memory-service-unit)); `NODE_DISABLE_COMPILE_CACHE=1` turns it off | `$XDG_CACHE_HOME/tavi/compile`, else `~/Library/Caches/tavi/compile` (macOS), `%LOCALAPPDATA%\tavi-cache\compile` (Windows), `~/.cache/tavi/compile` |
| `TAVI_PROFILE` | `device`: as `serve --profile device` (a standalone small device: low memory, voice tools, Ollama keep-alive `-1`, a 30 s idle wait for background calls, and no ideas, timed memory jobs, task summaries or model lifecycle sync); another value is ignored | unset |
| `TAVI_DEVICE_DIR` | The folder of a device's endpoint for its sidecar, under `--profile device` ([DEVICE.md](DEVICE.md#the-device-endpoint)) | `<data-dir>/device` |
| `TAVI_SOCKET_DIR` | The folder the owner's socket is bound in, on macOS and Linux, as `ipc-<hash of the data directory>.sock`: for a data directory on a drive that holds no sockets (exFAT) or with a path too long for one. It must be private to the account (it is made `0700` when it is not there), and several owners may share it; clients find the socket through the data directory's `runtime/ipc.json`. A service does not inherit it: add it to the unit's environment, and in a systemd unit give the unit write access to the folder, and not one under `/tmp`, which `PrivateTmp` hides from clients | `<data-dir>/runtime` |
| `TAVI_SIMULATE` | `1`: as `serve --simulate`, under `--profile device`: a test may force the board's load (`tavi device simulate-qos`, [DEVICE.md](DEVICE.md#what-the-device-sees)) and step the owner's clock (`tavi device simulate-clock`) | off |
| `TAVI_SQLITE_CACHE_KB` | SQLite page cache budget in KiB (`PRAGMA cache_size = -<kb>`, min 64) | `64000` (`4000` under `--low-memory`) |
| `TAVI_SQLITE_MMAP_BYTES` | SQLite memory-mapped I/O window in bytes (`PRAGMA mmap_size = <bytes>`, `0` disables) | `268435456` (`0` under `--low-memory`) |
| `TAVI_SQLITE_DRIVER` | Under Bun, set `better-sqlite3` to opt out of the built-in `bun:sqlite` adapter | `bun:sqlite` on Bun, `better-sqlite3` on Node.js |
| `TAVI_CHECKPOINT_BLOBS` | `1` in `tavi serve`'s environment stores checkpoints per channel, `0` inline (see [ASYNC-PERSISTENCE](ASYNC-PERSISTENCE.md)) | unset: inline checkpoints, per channel under `--profile device` |
| `TAVI_PREVIEW_CHATGPT` | `1` offers Sign in with ChatGPT in setup (a preview) | unset |
| `TAVI_NO_REBUILD` | `1` makes `pnpm tavi` skip its rebuild check | unset |
| `TAVI_AGENT_SIGNATURE_KEY_ID`, `TAVI_AGENT_SIGNATURE_KEY_FILE` (or `TAVI_AGENT_SIGNATURE_PRIVATE_KEY`), `TAVI_AGENT_SIGNATURE_AGENT` | Sign the browser's and `web_fetch`'s requests as your agent with an Ed25519 key (opt-in; [BROWSER.md](BROWSER.md)) | unset: requests are not signed |
| `USER` | Acting principal fallback | `operator` |

See also [CLI.md](CLI.md#environment-variables).

## Architecture

Configuration, credentials, model connections, system prompts, and web search providers span `@tavi/contracts`, `@tavi/runtime`, `@tavi/agent-host`, and `@tavi/cli`:

| Layer | Module / Path | Responsibility |
| :--- | :--- | :--- |
| **Contracts** | `packages/contracts/src/models-config.ts`, `language-model.ts`, `workspace-settings.ts`, `system-prompts.ts`, `web-search.ts` | Schemas and bounds for model connections, role bindings (`main`, `fast`, `extraction`, `compaction`, `embedding`), workspace settings (`tavi config`), compare-and-set system prompt revisions, and web search providers. |
| **Runtime Config & Secrets** | `packages/runtime/src/models/{config,discovery,provider,provider-stream}.ts`, `packages/runtime/src/access/secrets.ts` | `0600` file-backed and AES-256-GCM encrypted credential store (`credentials.key`), `/models` catalog discovery, portable `LanguageModelProvider` streaming adapter, and per-call connection resolution. |
| **Agent-Host Model Execution** | `packages/agent-host/src/models/{models,openai-stream-compat,prompt-cache}.ts` | OpenAI Chat Completions and Responses API transport, Anthropic's Messages API (`anthropic-messages`), prompt-cache breakpoint placement, PDF/video capability probes, and role failover. |
| **CLI & Owner Handlers** | `apps/cli/src/features/{models,credentials,config,search,system-prompt,http}/*` | CLI parsers, live-IPC and offline handlers for `tavi models`, `tavi credentials`, `tavi config`, `tavi search`, and `tavi system-prompt`, plus shared `web_search` / `web_fetch` provider dispatch. |

See [ARCHITECTURE.md](ARCHITECTURE.md) for how configuration changes take effect on the next model call without restarting `tavi serve`.

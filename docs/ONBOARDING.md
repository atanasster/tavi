# Setting up Tavi

Tavi needs one thing to answer: a model. Everything else is offered once, can be skipped, and is asked for again only when you need it. This guide is for anyone installing Tavi for the first time, or returning to a step they skipped. It covers setup in [the terminal](#in-the-terminal) and in [the browser](#in-the-browser), [the checklist](#the-checklist), [what setup writes](#what-setup-writes), [replacing the flow](#replacing-the-flow), and the [architecture](#architecture) behind it.

## In the terminal

```bash
tavi onboard
```

`tavi onboard` walks only what is still open, the model first. A first run asks two things before it: the language Tavi speaks to you in, English on Enter ([LANGUAGES.md](LANGUAGES.md)), and [who will use Tavi here](#who-will-use-tavi-here). It offers a key it finds in your environment or an Ollama already running; for OpenRouter, **Sign in with OpenRouter** opens your browser and OpenRouter makes a key for Tavi (`--paste` over SSH). With a ChatGPT plan and `TAVI_PREVIEW_CHATGPT=1` set (the sign-in is a preview), **ChatGPT (preview)** signs you in with it instead, and answers use the plan's allowance; the sign-in is kept only in an encrypted credential store (`tavi credentials encrypt`). Otherwise it asks for a key, hidden. With a key it lists the provider's models. It proposes a main and a fast model, never an embedding model, and checks each with one short request that must call a tool; in the web UI, when a local server lists an embedding model it offers it for meaning search, on by default: it tests the model with one embedding, binds it as the `embedding` role unless one is already bound, and sets memory's search quality to hybrid (a remote provider's embedding model is set in Settings → Models, after its disclosure); when a lifecycle sync has already stored what Rhumb says of the connection's models (a connection set up again), it leaves out those retired, deprecated, closed to new users, or retiring or redirected within 30 days, unless that would leave a role with nothing. Each one becomes a role only once it passes. With a provider Rhumb lists (OpenRouter, OpenAI, Anthropic, Gemini) it then offers a free Rhumb key (https://rhumbdata.com/sign-up; Enter skips it), stored as the credential `rhumb`, so Tavi can say before a model you use retires (`tavi models sync`); it is not asked with `RHUMB_KEY` set or a key already stored. Then come the optional steps: your name and time zone, where you keep tasks, a channel (Telegram by default, or the one a plugin offers in its place; paired to you with a one-time code), voice messages (the owner installs whisper.cpp and FFmpeg with Homebrew and downloads a speech model, on your yes; it needs `tavi serve` running), starting Tavi with your computer (a user-scope service, never `sudo`), and three first prompts.

Coming from OpenClaw or Hermes, `tavi onboard import` brings over their model connections and Telegram bot. `--dry-run` shows what it would copy, naming where each key is but never the key itself, and it asks before copying any key.

Ctrl-C keeps what was set up. `tavi onboard status` prints the checklist and exits `0` when the model is set up, `3` when not. An install that had a model before setup existed is checked once from the answers it already gave, so it reads as set up straight away, whether or not `tavi serve` has run since. `tavi setup` goes through every step again, keeping each on Enter.

### Who will use Tavi here?

**Just me**, the default, leaves Tavi as it is: it opens on this computer only, and nobody signs in. **My household** turns the hub on ([`tavi hub`](CLI.md#tavi-hub)): it asks for your name and a password, makes the first account from them, and prints the addresses the other devices of your home open. That account is the main admin's, and holds the chats, memory and reminders already here. If you have [devices](DEVICE.md#in-a-household), it says first what each becomes: everybody's at home, unless you gave it to a person. An admin who has a password already is not asked for another. Asked once; `tavi setup` asks again with your answer picked, and wants a yes before it turns a running hub off. `tavi hub on` and `tavi hub off` change it any time, and nothing is lost either way. [FAMILY-HUB.md](FAMILY-HUB.md) goes on from there: other devices, inviting people, an encrypted address.

### Where do you keep tasks?

One question, skippable like the rest: **Tavi's own list** (the default: nothing is saved, the step is just marked done, and a task app saved before is cleared), a task app already connected here (saved as `tasks.home: mcp:<server>`, so to-dos go there and Tavi's own list keeps only its follow-ups), or **Todoist**. Todoist signs in through your browser, which the terminal step cannot open, so it prints the commands that connect it and leaves the step open:

```bash
tavi mcp add todoist --preset todoist
tavi mcp probe mcp.todoist          # signs in through the browser
tavi mcp approve mcp.todoist <version>
tavi plugins enable mcp.todoist
tavi config set tasks.home mcp:todoist
```

Nothing is copied between the two lists ([AUTOMATION.md](AUTOMATION.md#to-dos)). `tavi setup tasks` asks again; **Settings → Abilities → Your to-do list** and `tavi config set tasks.home` change it any time.

### A model at home

A model of your own keeps every chat at home. Two choices in the model step lead to one:

- **A model on this computer** (in [the browser](#in-the-browser)). Tavi reads this computer's memory, graphics chip and free disk, and names the model that fits it, its size, its licence and how long a first answer took on such a computer. If Ollama is missing, **Install Ollama** runs Ollama's own installer, and only when you press it; on Linux Tavi shows the command instead, since the installer asks for your password. The download shows how much came and how long is left. It goes on by itself after the network drops, and also if you close the page; **Stop** keeps what came. A model is offered only once it has been tried with Tavi on a computer of that size, so none may be offered yet for yours. A Raspberry Pi, or a computer with no usable graphics chip, is told why none is, and led to the next choice.
- **A model on another computer at home.** Type its name or address (`studio.local`, `192.168.1.20`), or let Tavi look for it: it asks the addresses of your home network for an Ollama, LM Studio or llama.cpp server, once, when you ask. Only addresses of a home network are ever asked. That server must listen to other computers: in Ollama's settings, **Expose Ollama to the network**.

An Ollama gives a model little context unless told otherwise, too little for a chat. When the check finds that, Tavi makes a copy of the model with room for one (`tavi-qwen3.5:9b-32k`) and uses the copy. The two share one file, so the copy takes no space, and your own model stays as it was.

The check also says how long a new chat's first answer takes to begin: "about 6 seconds". Later answers begin sooner. On a computer quick enough, a checkbox offers to list every tool up front ([`tools.profile`](CONFIGURATION.md#workspace-settings)).

### Headless setup

`tavi setup --non-interactive` asks nothing: each flag sets its step, and a step without its flags is left as it is. The key comes only from a file (`--key-file`) or standard input (`--key-stdin`), never from an argument.

```bash
tavi setup --non-interactive --preset openrouter --key-file ~/.config/tavi/openrouter.key
tavi setup --non-interactive --preset custom --base-url http://10.0.0.5:8000/v1 --key-file ./server.key --model qwen3-32b
tavi setup --non-interactive --preset ollama --model qwen2.5-coder:32b
```

- `--preset ollama` needs no key, and its connection is marked local-only.
- `--preset custom --base-url <url>` takes any OpenAI-compatible endpoint; an Ollama on another computer is `http://<its address>:11434/v1` with `--local-only`. A local one (a loopback address, or `--local-only`) needs no key; `--first-byte-timeout <s>` gives a slow one longer for its first word.
- `--preset anthropic` speaks Anthropic's own Messages API, with prompt caching ([CONFIGURATION.md](CONFIGURATION.md)).

A required step left open exits `3` and names the flag it needs; `--json` answers with the exit, the missing flag, what comes next and the checklist. `--channel-secret <channel>:<field>=<path>` (repeatable: `--channel-secret telegram:token=bot.token`) adds that channel on a running owner, with each field read from its file, and leaves pairing to `tavi channels link <channel>` (or `tavi channels pair <channel>`). With no owner running, a channel step exits `4`: a channel lives in the owner.

### Skipping and coming back

Every step but the model can be skipped. A skipped step stays on the checklist and in `tavi onboard`, which asks about it next time; `tavi setup <step>` goes to it straight away. Offline, the steps the browser does (apps, web search) print the command that does each, and the first idea says personal ideas start once `tavi serve` runs. When the fast model failed its check, the end of `tavi onboard` and the checklist both say **Fix the fast model**, with the advice: the main model works, but ideas and summaries run on the fast one. With no setup flow installed, `tavi onboard` prints what is open with the command for each, and asks nothing.

## In the browser

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screens/welcome-dark.png">
  <img src="assets/screens/welcome.png" alt="Welcome, step 1 of 2: choose the model Tavi thinks with, a model at home or a provider, with OpenRouter recommended">
</picture>

`tavi start` and `tavi ui` open **Welcome** (`/welcome`) on a first run, once a browser session, and only from the empty chat. An install that already had a model is never redirected. Welcome is a page of its own: no chat list, page tabs or model strip around it, just the steps in a rail (a row on a phone) beside a card for the one shown, with **Back**, **Skip** and **Continue** at its foot.

A first run asks three things: who will use Tavi here, the model, and your first question. Everything else is left for later on [Home's checklist](#the-checklist), and in a terminal `tavi onboard` still asks each in its place. Open one of those steps from the checklist and Welcome walks the rest too.

The rail keeps a finished step, checked, and counts the steps it walks ("1 of 2 done", "Step 2 of 2"); you can go back to one, but Welcome opens on the first step still to do and moves on to the next one. An optional step offers **Skip** until its own action is done, and **Continue** only once it is. Before the steps, a first run asks who will use Tavi here, as [in the terminal](#who-will-use-tavi-here) (`/welcome/who`; **Who uses Tavi here** in the rail goes back to it). **My household** leads to **Create your account**: your name, a password, and what you call your home, which the sign-in page shows. It then shows the addresses to open on your other devices, by number and by name, with a QR code for a phone. Only a page opened from a link of `tavi start` or `tavi ui` asks this: a browser that signed in goes straight to the steps.

Under the first answer, **Add a person** and **Add a device** stand side by side, and on Home's checklist too while setup is open. The first opens the invitation in **Settings → People**, or asks who will use Tavi here where nobody signs in yet; the second opens **Settings → Home devices** where a device is added.

Welcome's steps:

- **The model**, as in the terminal. A key is sent once and never shown again. A local server (found running, or a local preset chosen) says what its connection is before you verify: local-only, so none of its chats' work goes to a cloud model, and a call waits up to 600 s for its first words, as the model may load first. **A model on this computer** and **A model on another computer at home** are [a model at home](#a-model-at-home). A preset's note shows its commands as code, and after a model passed, **Verify** becomes **Test again**.
- **About you**: your name and time zone, saved in this workspace's settings and, while memory is on, as two preferences you can see and forget. You can untick that.
- **Apps**: Gmail or Google Calendar, each card saying what it may read and that anything that changes or sends something asks first.
- **Where do you keep tasks?**: **Use Tavi's list** (nothing to set up), **Use** a task app already connected, or **Connect** Todoist, which opens the same connect sheet the Apps page does and adds Todoist as you sign in; once you have, Todoist becomes `tasks.home` (review its tools when the sheet asks). As in the terminal, choosing Tavi's own list clears a task app saved before.
- **Channels**: Telegram, tested with your bot token, then paired to you with a one-time code (`ABCD-2345`): scan the QR code with your phone's camera, tap **Open in Telegram** (`https://t.me/<bot>?start=ABCD-2345`), or send `/link ABCD-2345` to the bot. Once your message arrives, Tavi links your Telegram account to `operator`. Until you link, nobody's messages are answered.
- **Voice messages**: which of FFmpeg, whisper.cpp and Whisper's base speech model are here, each ticked, and **Set up voice messages**, which has the owner install the tools with Homebrew as your user (never `sudo`), download the model (about 148 MB, MIT, from Hugging Face, kept only when its checksum matches) and name it in `analyzers.json`, with its progress shown until it is done. Without Homebrew, the commands to run instead and **Check again**. Voice messages are then transcribed on this computer ([Video](VIDEO.md#voice-messages-and-other-audio)). The step is done only once a voice message can be transcribed, and unavailable with the video plugin turned off.
- **Add your lights**: lights and plugs that speak Matter, one after the other, in the same window as [Settings → Home devices](HOME.md#adding-a-light-or-a-plug). The step is done with the first that has a room, and unavailable where Tavi runs on Windows. In a terminal it is listed with `tavi home add <code>`.
- **Web search**: a provider and its key (optional for Tavily, which also runs keyless; SearXNG takes its instance's address instead), tested with one search. On a setup where every model connection is local only, Welcome offers SearXNG first and says that the provider receives every search query: searches leave the computer even when the models do not. Once it is added, `tavi onboard` says that searches go to it without asking (the seeded `seeded-web-search` rule), that a query that looks like a key or token still asks, and so does a chat that read a page or an email before a search that could carry private data out, and how to be asked every time (`tavi permissions rm seeded-web-search`) or stop searching (`tavi search disable <kind>`).
- **Ask your first question**: a box for a question of your own. *Ask*, or Enter, sends it in a new chat. Below it are three things Tavi can do now, drawn from [Ideas](IDEAS.md), marked "New with Gmail" when an app connected in this workspace makes them possible. Better ones replace them in place when Tavi's background look finds some; with models at home alone it does not look yet, so your question need not wait for it. An idea that uses the web says so when no search provider is set up. Below the ideas, Welcome names the steps not set up yet and where to finish them: the Setup checklist on Home, or `tavi setup` in a terminal. *Try it* opens a new chat with the prompt in the box, which is sent when you send it.

**Do this later** goes to Home; **Don't show again** stops the redirect and dismisses the Home checklist too. `/welcome/<step>` opens one step. A key the provider refuses offers **Change the key**:

![Welcome's model step after Verify: the key was refused, with Choose another provider, Change the key and Retry](assets/screens/welcome-refused.png)

If the chosen flow plugin's steps can't be used, Welcome says why and shows Tavi's own.

## The checklist

Every surface reads the same checklist: Welcome, the card on Home and `tavi onboard status` name the same steps in the same order and count "N of M done" over the same steps. A step one surface cannot do is still listed there, with where it is done: the canvas lists **Keep Tavi running** with `tavi setup service` (with `--data-dir <dir>` when the owner runs on a data directory other than the default, and on WSL2 the note on keeping the distribution running), and the terminal lists **Connect an app**, **Add your lights** and **Web search** with `tavi ui` or the command that does each now, on an indented line under the step so the row fits a narrow terminal. A model you connected with `tavi models add` and `set-default` counts as set up, with **Verify** offered for the one check not made yet.

After Welcome, a **Setup checklist** card on Home lists what is still open, one link each, with **Continue setup** and **Dismiss**. It goes when nothing is open. Dismissed, it stays gone. A later release that adds a step brings it back once, showing only the new step (the built-in flow's version 2 added **Where do you keep tasks?**, version 3 **Voice messages**, version 4 **Add your lights**). It shares its place with the heartbeat's offer: the checklist comes first while the model is not set up, and the offer comes first once only optional steps remain. While Tavi runs in a terminal rather than as a service, the card's **Keep Tavi running** row says that channels and schedules stop with `tavi serve`, and that `tavi setup service` in a terminal does it.

Once you finish setup (your first question, or its last screen's **Go to Home**), Home says when your first ideas will be ready, usually "Tomorrow morning I'll have ideas for you", until Tavi's next look has run. That look always asks for new ideas, even if nothing else changed. Nothing is pushed to you.

An app connected anywhere counts: a chat's *Connect* card says when connecting also finishes a setup step, with a link to it, and the checklist updates once the sheet closes.

**Settings → Advanced → Go through setup again** goes through every step, done ones included (`/welcome?all=1`).

## What setup writes

Every change goes through the same commands the Settings pages use (`models`, `credentials`, `channels`, `search`, `workspace-settings`, `memory`), so nothing setup does is hidden. Keys go to Tavi's credentials file (`0600`), never into a command line, a log or an answer. Setup rebinds or overwrites only what it created itself, and a channel whose token fails its test is removed again. `tavi onboard reset` forgets skips and the dismissal; it keeps what is set up.

## Replacing the flow

A plugin can replace which steps setup walks and their words, for example a company putting its own Slack first (`tavi onboard provider <id>` selects it). Readiness and every change stay Tavi's own. See [ONBOARDING-PLUGINS.md](ONBOARDING-PLUGINS.md).

## Architecture

Onboarding and setup share a single readiness and checklist model across `@tavi/contracts`, `@tavi/plugin-kit/onboarding`, `@tavi/agent-host`, `@tavi/runtime`, `@tavi/cli`, and `@tavi/canvas`:

| Layer | Module / Path | Responsibility |
| :--- | :--- | :--- |
| **Contracts & SDK** | `packages/contracts/src/onboarding.ts`, `onboarding-ipc.ts`, `onboarding-plugin.ts`, `packages/plugin-kit/src/onboarding/*` (`@tavi/plugin-kit/onboarding`) | Schemas for readiness steps, checklist state, custom flow descriptors, and the onboarding provider conformance suite. See [ONBOARDING-PLUGINS.md](ONBOARDING-PLUGINS.md). |
| **Host & Default Flow** | `packages/agent-host/src/hosts/onboarding-host.ts`, `packages/builtin/defaults/src/onboarding.ts` (`@tavi/plugin-defaults`) | Computes workspace readiness from live model/channel/search/app state, validates custom onboarding flow plugins, and provides the default step order (`tavi.onboarding`). |
| **Persistence** | `packages/runtime/src/persistence/onboarding-repository.ts` | Worker-backed SQLite persistence for step marks (`skipped`, `seen`, `created_ref`), checklist dismissal, selected onboarding provider, step verifications, and funnel events. |
| **CLI Setup (`tavi onboard` / `tavi setup`)** | `apps/cli/src/features/onboard/*` | Interactive terminal wizard (`tavi onboard`), OpenClaw/Hermes importer (`tavi onboard import`), and repeatable/headless step runner (`tavi setup --non-interactive`). |
| **Web Canvas (`Welcome`)** | `apps/ui/src/features/welcome/*` (`ConnectSteps.tsx`, `WelcomeTasksStep.tsx`), `apps/ui/src/ui/QrCode.tsx` | First-run `/welcome` wizard, Telegram QR-code and `https://t.me/<bot>?start=XXXX-XXXX` deep-link pairing (`ConnectSteps.tsx`, `QrCode.tsx`), starter Ideas chips, and the Home **Setup checklist** card. |

See [ARCHITECTURE.md](ARCHITECTURE.md) for how `OnboardingProviderRegistry`, `deriveStatus`, `validateFlow`, and `hostFallbackFlow` are wired into the owner.

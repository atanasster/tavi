# Tavi as a Device

Tavi can run as a standalone device: a small board that runs the owner and its own local model, which a person talks to rather than types to. Setting up the board itself (`tavi serve --profile device`, the voice tool profile and the voice prompt) is covered in [LOW-MEMORY.md](LOW-MEMORY.md#the-device-profile). This page covers what a spoken device adds on top of that.

A spoken device's hearing and voice (wake word, speech to text, the voice itself) belong to its **sidecar**, `tavi-device`: a separate program, not shipped with Tavi yet, built to the specification in [The sidecar's engine](#the-sidecars-engine). Everything on Tavi's side is here: the device endpoint it talks to, its service unit, its setup and checks, what its camera may see ([What the device sees](#what-the-device-sees)), how it moves through a motor controller ([Moving](#moving)), and `tavi device simulate`, which stands in for it ([Trying it without hardware](#trying-it-without-hardware)).

Three guides walk through it on a computer, in order: [Talk to Tavi on a small device](use-cases/run-and-maintain/talk-on-a-small-device.md), [Give Tavi a camera](use-cases/run-and-maintain/give-tavi-a-camera.md) and [Let Tavi move](use-cases/run-and-maintain/let-tavi-move.md). [OPERATIONS.md](OPERATIONS.md#running-on-a-board) covers keeping a board running.

## What a device needs

Tavi's side has been tried on a computer only, with `tavi device simulate` in the sidecar's place; the board below is the one the device profile is sized for.

- **A board** with 4 GB of memory or more that runs a 64-bit Linux and a local model: a Raspberry Pi 5 (4 GB) with Raspberry Pi OS Lite 64-bit, or an RK3588-class board. A 2 GB board holds only a model of 1.5B parameters or fewer. Storage on eMMC or an SSD outlasts an SD card ([OPERATIONS.md](OPERATIONS.md#running-on-a-board)), and a Pi wants its own power supply and a heatsink or fan.
- **A microphone**, best a small array on USB or the board's header, and **a speaker** with an amplifier. Both belong to the sidecar, through the sound system.
- **A confirm button with an LED**, and best a **mute switch**, on the board's GPIO: the button approves what a voice may not ([Approving on the device](#approving-on-the-device)), and the switch turns the microphone and the camera off.
- **A camera**, if it should see: a USB or CSI camera ([What the device sees](#what-the-device-sees)).
- **Motors**, if it should move: a microcontroller (an ESP32 or an RP2040) on USB that runs them, and an emergency stop button that cuts their power in hardware ([Moving](#moving)).

## Setting up a device

On the board, as root once, then as the owner's user:

1. Create the sidecar's account, which the unit's header names: `sudo useradd --system --no-create-home --shell /usr/sbin/nologin --user-group --groups audio,video tavi-device`. Put the owner's user in its group: `sudo usermod -aG tavi-device tavi`.
2. Render and install both units ([CLI.md](CLI.md#a-spoken-device)): `tavi service unit --user tavi --device-dir /run/tavi-device` for the owner, and `tavi service unit --device` for the sidecar. The owner's unit makes `/run/tavi-device` before each start, `0750`, with the sidecar's group. The sidecar gets the sound and video devices only; add `--gpio` for a button or an LED on the GPIO chip, and `--usb-array <vendor:product>` for a microphone array's USB control interface (its ids from `lsusb`). Each adds a `DeviceAllow=` line, and the unit's header prints the udev rule that makes that hardware the sidecar's group's: save it in `/etc/udev/rules.d/` without its leading `#`, as the header says. With `--usb-array` the sidecar may also open netlink sockets (`AF_NETLINK`), which libusb listens on for hotplug; it still has no network.
3. Fetch the speech models as the sidecar's account, into its state folder: `sudo install -d -o tavi-device -g tavi-device -m 0750 /var/lib/tavi-device`, then `sudo -u tavi-device tavi device setup --manifest models.json`. Each one is kept only when its checksum matches the manifest. With only `--manifest`, setup leaves the device folder alone.
4. Check the hardware: `tavi device test-mic` says how loud the microphone heard you, and `tavi device test-speaker` plays a tone.
5. `tavi device status --device-dir /run/tavi-device` says whether the folder is right, whether the owner answers on the device endpoint, how the device takes turns and, with `--manifest`, whether every model is in place. It also says how long the last 50 spoken turns took (p50 and p95): the silence that ended what you said; from its end to the first audio of the answer, the wait you hear, and to the final transcript, as the sidecar measured them; to the first filler, to the reply's first word, a filler not counted, and to the turn's end; and how fast the device fell silent when talked over. Fast intents are counted too (from `stages.jsonl` in the device folder, which the owner writes: timings only, never what was said), what the model scheduler holds back, the motion controller's line when the owner has one (attached or not, its protocol version, frames lost, and from a version 3 controller a beat's round trip and the deadman it named), and, on Linux, whether the clock is synchronised and the power supply has held. With `--decisions` it adds the owner's last sensor decisions in words. The folder is the unit's: from a shell, name it (or set `TAVI_DEVICE_DIR`), or the command looks in `<data-dir>/device`.
6. `tavi device ui` prints a link to the web UI, for setup and approvals; it stops once no tab has been open for 15 minutes. It listens on `127.0.0.1`: forward its port over SSH from a phone or laptop, or serve it on one address of the board with `--listen` ([WEB-UI.md](WEB-UI.md#on-a-device)).
7. `tavi doctor` checks the board itself: whether its clock is synchronised and, on a Raspberry Pi, whether its power supply has been too weak or its CPU slowed since boot. [OPERATIONS.md](OPERATIONS.md#running-on-a-board) covers what keeps a board running for months: the units' priorities, swap, the clock, storage and updates.

## Trying it without hardware

`tavi device simulate` stands in for the sidecar, so the whole loop runs on a laptop or in CI with no microphone, speaker or models: start an owner with `tavi serve --profile device`, then give it WAV files, each with its words beside it (`hello.wav` and `hello.txt`; the simulator "hears" the text, not the sound):

```bash
tavi device simulate time.wav door.wav --out speech --approve voice
```

It asks the owner how to take turns and says its start-up phrase, then sends each WAV as an utterance once the one before is done. Each reply is written to `speech/` as a WAV, a tone for each piece the device said, and `speech/transcript.txt` shows what was heard and said. `--approve` answers approvals as the button, a spoken yes or a no would, and `--interrupt-after 1` speaks the next WAV over a reply to try a barge-in. The simulator's ears and voice are fakes behind the sidecar's own interface, so a real recogniser and voice replace them without changing the loop. As each reply chunk begins, it says so (`device spoken` with `started`), and as each ends, it reports how far it got, as the sidecar does. `--measured-track` adds the loudness of the audio it made for the chunk (`track`), measured as [the sidecar's engine](#the-sidecars-engine) specifies (`measuredLevels` in `speech-track.ts`), and `--cues` prints in the transcript each cue the owner sends the device's own body (`device.cue`): the working example of the sidecar's side of a body that moves with the agent.

A script tries what a list of WAVs cannot: timing and overlap. `tavi device simulate --script script.json --out speech` takes a JSON array of steps in place of the WAVs, which are found beside the script:

```json
[
  { "say": "story.wav", "over": { "say": "mmhm.wav", "chunk": 1, "chars": 6 } },
  { "say": "story.wav", "over": { "say": "stop.wav", "chunk": 0, "chars": 12 } },
  { "say": "weather.wav", "spoken": "late", "timing": { "endpointMs": 400, "sttMs": 120, "firstAudioMs": 900 } },
  { "say": "chas.wav", "lang": "bg" }
]
```

- `say`: a WAV, or a `sensor:<event>` (any sensor kind too, such as `sensor:audio.direction`).
- `sensor`: in place of `say`, a sensor kind, with, optionally, `data` (what the kind carries, such as `{"azimuthDeg": 45}`), `confidence`, `source`, `ageMs` and `ttlMs`. A sensor step takes none of `lang`, `over`, `spoken` or `timing`, and a speech step none of `data`, `confidence`, `source`, `ageMs` or `ttlMs`.
- `over`: speech heard over the reply, `chars` characters into reply chunk `chunk`. The device pauses there and sends an `interrupt` with that place as `heard`. On a backchannel or speech too short it resumes from the very character it paused at; otherwise it falls silent and reports the chunk as said to that character. `speechMs` sets how long the speech had lasted (default: the WAV's length).
- `spoken`: when the device reports how far it said the reply: `now`, as each chunk ends (the default); `late`, after the turn has ended, the last report first; or `none`.
- `timing`: what the engine measured of the turn (`endpointMs`, `sttMs`, `firstAudioMs`, `flushMs`), sent as a `timing` report once the turn is done, for `tavi device status`.
- `lang`: the language the recogniser heard it in, sent as the utterance's `lang`. Fast intents are matched in it first.

- `say` may also be `touch:wake` or `touch:stop`: a tap on the simulated screen (`--display`), with nothing more in the step.

`transcript.txt` marks a pause (`~ paused at chunk 1, character 6`) and a resume (`~ resumed`). The output says where each barge-in paused, lists the reports when they were late, stopped partway or not recorded, and says when a step's `over` was never said because the reply had no such chunk (or there was no reply: a fast intent). A fast intent sends no `spoken` reports.

A screen beside the device is tried the same way. `--display <panel|round|mono|eink>` attaches a simulated screen on a connection of its own, as a screen process does (`device display`): a touch panel, a round one, a 2×16 character display with no Cyrillic, or an e-ink frame that does not animate. Each frame the owner sends it is a `[screen]` line in `transcript.txt`, so a turn reads as the screen showed it:

```text
[screen] scene 1: idle, neutral
[face] idle, neutral: eyeOpen 80, eyeWidth 50, eyeHeight 60, eyeRound 60, lidSlope 0, lidRaise 0, gazeX 0, gazeY 0, browHeight 0, browAngle 0, mouthCurve 10, mouthWidth 40, mouthOpen 0, tilt 0, squash 0, energy 50
> Open the door
[screen] listening, neutral
[face] listening, neutral: eyeOpen 95, eyeWidth 50, eyeHeight 68, eyeRound 60, lidSlope 0, lidRaise 0, gazeX 0, gazeY 0, browHeight 15, browAngle 0, mouthCurve 10, mouthWidth 40, mouthOpen 0, tilt 0, squash 0, energy 50
[screen] person: "Open the door"
[screen] thinking, neutral, acknowledge
[face] thinking, neutral: eyeOpen 80, eyeWidth 50, eyeHeight 60, eyeRound 60, lidSlope 0, lidRaise 0, gazeX 35, gazeY 40, browHeight 0, browAngle -15, mouthCurve 10, mouthWidth 30, mouthOpen 0, tilt 0, squash 0, energy 50
[screen] approval card "Open the front door" (tap to confirm)
[touch] tapped a card already replaced: refused (stale)
[touch] held accept 800 ms: accepted
[screen] cleared card
[screen] agent: "Door open."
[screen] idle, neutral
[face] idle, neutral: eyeOpen 80, eyeWidth 50, eyeHeight 60, eyeRound 60, lidSlope 0, lidRaise 0, gazeX 0, gazeY 0, browHeight 0, browAngle 0, mouthCurve 10, mouthWidth 40, mouthOpen 0, tilt 0, squash 0, energy 50
```

`--approve tap`, `hold` or `stale-tap` answers an approval on the screen, through the owner's one gate for a screen's input, as a person at the device would; the output lists each touch and what the owner answered. `touch:wake` among the WAVs taps the screen awake: the owner tells the sidecar to listen, as the wake word does (`* a touch on the screen woke the device: it listens`), and `touch:stop` stops the agent as "stop" does. A screen that draws the face (the panel and the round one) writes a `[face]` line as the agent's state or mood changes: the sixteen numbers the reference face (`face.ts` in `@tavi/contracts`) heads for, so the face can be read moving through a turn. The character display shows the captions in Latin letters (Bulgarian by its official transliteration) and is sent no face; the e-ink frame is sent no attention and no voice.

## The sidecar's engine

The sidecar is not part of this repository: it is a native program of its own, built to this section. Everything here is what the owner expects of it. `tavi device simulate` is the reference for the protocol: what it sends, and when, is what a real engine sends ([Trying it without hardware](#trying-it-without-hardware)).

### Who does what

| The engine (the sidecar) | The owner (`tavi serve --profile device`) |
| --- | --- |
| Capture and playback, echo control, resampling | Fast intents, and the turn in Home |
| Voice detection, the wake word, the end of an utterance | Chunking a reply and reading its numbers |
| Speech to text, partial and final | Approval policy: what a voice may approve |
| Text to speech, and the cache of phrases and fillers | Whether speech over a reply is an interruption |
| The follow-up window, the button, the LED, the mute switch | What the conversation keeps of a reply cut short |

The owner never touches audio or runs a speech model, and the engine never calls a language model or a tool.

### What it sends, and when

All of it goes over the [device endpoint](#the-device-endpoint), as `device` requests ([IPC.md](IPC.md#a-spoken-device)):

1. **`settings`** when it connects and after every reconnect: the language, the turn-taking timings, how long it may hold a pause (`resumeWithinMs`), the phrases in that language and the fillers in every language it may speak. It synthesises the phrases and fillers once and plays them from memory.
2. **`wake`** the moment it hears the wake word (not for a follow-up heard without it), so the agent shows it is listening before any words come. **`partial`** as the recogniser streams words, when it does, with `stable` once they are unlikely to change. The answer says whether the words are only a backchannel.
3. **`utterance`** with the final transcript, a fresh `utteranceId`, and `lang` when it knows the language (the wake phrase heard, or the recogniser that answered). It sends the same id again after a dropped connection.
4. **On a turn's subscription**, it says each `speech.chunk` as it comes, in the voice for the chunk's `lang`. A chunk with `filler` or `phrase` is played by that name from its cache.
5. **`spoken`** as each chunk ends (`done`), and with `chars` when playback stops partway; and, if it can, with `started` the moment each chunk begins to sound, so a head or face moves with the voice rather than ahead of it (without it the owner estimates from the last turns' first audio). It may send `track` too, best with `started` (alone, it is timed from the estimated start): the loudness of the audio it made for the chunk: one digit, 0 (silent) to 9 (loudest), for each `frameMs` (50 is usual), from the chunk's first sample, at most 400 of them. A head sways with that in place of the track the owner guesses from the words. Measure it as the RMS of each frame's samples, in decibels between a floor of −50 dBFS (0) and the loudest frame of the chunk (9), so a quiet voice moves the head as much as a loud one.
6. **`interrupt`** the moment it hears the person over its own speech. It pauses at that sample, sends where playback stood (`heard`), and asks again as the speech lasts and words come. On `backchannel` or `short` it resumes from the very sample. On `interrupted` or `idle` it flushes. It never holds the pause longer than `resumeWithinMs`.
7. **`timing`** once the turn's audio is done: `endpointMs`, `sttMs`, `firstAudioMs` (the first audio of the answer, not a filler) and `flushMs` when it was talked over.
8. **`decide`** when the person answers an `approval.required`: by the button, or by voice. A spoken no answers any call; a spoken yes only one marked `voiceApprovable`. For any other call a yes gets the `confirmOnDevice` phrase, and the engine waits for the button.
9. **`sensor`** for what its sensors notice: presence, a wave, the mute switch, and any other kind in the owner's registry (`SENSOR_KINDS` in `@tavi/contracts`: a voice's direction, a sound it named, a reading), with the sensor that saw it, how sure it is, how old it is (`ageMs`, on its own clock: the owner stamps the arrival on its) and how long it stays true. Say which kinds it can report in `settings` (`capabilities`). A kind the owner does not know, or data that kind does not carry, is counted and starts nothing. With a camera, **`watch`** once it connects: the owner's requests for a picture (`camera.capture`) arrive on the subscription it returns, and each is answered with a **`frame`** ([What the device sees](#what-the-device-sees)).
10. **`watch`**, and on that subscription, if it drives a body of its own (a light ring, a head on its own servos), shows each `device.cue`: what the agent is doing (idle, listening, thinking, speaking, muted, asleep or error), its mood (from what happened, never from the model's words: sad after a turn that failed, happy as a turn of twenty seconds or more ends, surprised when the device is lifted, each for a few seconds, then neutral, or relaxed in quiet hours; a new turn starts from that resting mood) and a gesture to do once, and whether motion nobody asked for may run now (`expressive`: off in quiet hours, on a stop or a pickup, asleep, and while the board conserves at `minimal`). It comes as the watch opens and as either changes; the `expressive` reflex in `settings` (`motion.reflexes`) says whether such motion is wanted at all.

While the mute switch is on, the engine sends no utterance. If one is sent, the owner refuses it (`muted`), and the engine says the `muted` phrase.

### Engine choices

These are decided for the first engine. The candidates in the model table are measured on the reference board before one is chosen.

- **Runtime: Rust**, with sherpa-onnx through its C API for voice detection, keyword spotting, speech to text and text to speech. The wake-word models run on ONNX Runtime; whether they can share sherpa-onnx's runtime is measured on the reference board. It is one static binary for arm64 and x86-64, with no garbage collector in the audio path. The sherpa-onnx version is pinned: its 2.x line dropped espeak-ng, so the Bulgarian voice decides whether the engine follows 2.x or holds at 1.13.
- **Audio front end**, three paths, best first:
  1. A USB microphone array with echo cancellation in its firmware (XVF3800 class), the speaker driven through it. Its direction of arrival is read over USB (`--usb-array` in its unit). This is the reference hardware.
  2. A single-clock USB speakerphone, with its own echo cancellation.
  3. A separate microphone and speaker, with WebRTC echo cancellation in the process. If it does not converge, the device is half-duplex: the microphone is closed while it speaks, and the button or the wake word interrupts.

  Capture is 16 kHz mono 16-bit, resampled through a proper low-pass filter.
- **Wake word: a trained livekit-wakeword model per language**, "Hey Tavi" and a Bulgarian phrase, both running while the device is idle. The phrase heard is a first hint of the utterance's language. Detection pauses during a turn and its follow-up window. If a trained model misses its targets, sherpa-onnx keyword spotting covers the English phrase. A new phrase means a new training run.
- **Models per board** (candidates):

  | | 2 GB board | 4 GB board (reference) | 8 GB or desktop |
  | :--- | :--- | :--- | :--- |
  | Voice detection | Silero v6 | Silero v6 | Silero v6 |
  | End of turn | Silence, shorter after a question | The same, plus Smart Turn for English | The same |
  | English speech to text | Streaming Zipformer int8 or Moonshine tiny | Streaming Zipformer int8 or Moonshine small | Moonshine medium or Parakeet |
  | Bulgarian speech to text | Whisper base int8, if it fits; else text only | Whisper base int8 or Parakeet int8 | Parakeet |
  | English voice | Piper low or KittenTTS nano | Piper medium | Pocket TTS |
  | Bulgarian voice | Piper `dimitar` or Supertonic 3 | Piper `dimitar` or Supertonic 3 | The same |

  The Bulgarian voice is still open. Piper `dimitar` needs espeak-ng, which is GPL, so it would run as a process of its own beside the engine.
- **Models will ship in Tavi's manifests**, checksum-pinned, per board and language. That is decided but not built: today `tavi device setup --manifest` takes a manifest you supply, and a custom one will still work after.
- **Latency target** on the reference board: from the end of speech to the first audio of the answer, 1.5 s at p50 and 2.5 s at p95, as `tavi device status` reports them. Bulgarian waits longer: its recogniser streams no partials, so decoding starts when speech ends. What shortens the wait: a short first chunk (`voice.shortFirstChunk`), speculative prefill (`voice.speculativePrefill`, English only), cached phrases and fillers, and a sound the moment the utterance ends.

## The device endpoint

A spoken device runs two processes: the owner (`tavi serve --profile device`), which thinks, and a sidecar (`tavi-device`), which listens and speaks. The sidecar runs as a system user of its own, with the microphone and the speaker and nothing else, and reaches the owner through an endpoint made for it. The owner's own endpoint stays its user's only.

Under the device profile the owner opens the device endpoint in a folder of its own: `TAVI_DEVICE_DIR`, else `<data-dir>/device` ([CONFIGURATION.md](CONFIGURATION.md#environment-variables)). A data directory is private, so a sidecar under another user needs the folder outside it, such as `/run/tavi-device`. The folder holds three files, all made again at each start and removed when the owner stops, and the owner's logs of its spoken turns and its sensor decisions:

| File | Mode | What it is |
| --- | --- | --- |
| `device.sock` | `0660` | The socket the sidecar connects to. |
| `device.token` | `0640` | The device's cookie: its own, never the owner's. |
| `device.json` | `0640` | Where the socket is, and which owner bound it (`DeviceDiscoverySchema`). |
| `stages.jsonl` | `0600` | How long the last 50 spoken turns and fast intents took, the owner's timings and the sidecar's (`timing`) side by side: timings only, never what was said. The owner's alone, and kept across restarts; `tavi device status` reads it. |
| `decisions.jsonl` | `0600` | What the owner decided of each sensor observation that could start something: the numbers the decision model read, its score, the rule that fired, what it chose and what came of it. Never a transcript or a word a sensor sent. Up to 5 MiB, then moved aside to `decisions.jsonl.1` once. The owner's alone; `tavi device status --decisions` reads it. |
| `mute.json` | `0600` | Whether the mute switch was on, so a device muted before a restart stays muted after it until the sidecar says the switch is off, and whether the sensors were paused. The owner's alone. |

The folder is made `0750` when it is missing, and the owner refuses to start on one that is someone else's, that other users can enter, or that its group can write. Who may talk to the owner is the folder's group: give it the sidecar's group (`chgrp tavi-device /run/tavi-device`) and add no one else. The owner gives its three files the folder's group, so it must be a member of that group itself.

A connection on the device endpoint may send two commands, `device` and `unsubscribe`. Anything else is refused `NOT_AUTHORIZED`: no settings, no approvals, no other chats, no `run`. The commands are in [IPC.md](IPC.md#a-spoken-device). A Windows owner has no device endpoint.

## A spoken turn

The sidecar sends each final transcript as an `utterance`, with the language it heard it in when its recogniser knows (the wake phrase heard, or the recogniser that answered). The owner matches it against the [fast intents](#fast-intents) first, then the [command model](#commands-without-the-model), in that language and then the workspace's:

- **An intent** is answered at once, with the words to say and what to do (`effects`). It is saved in Home's history, once Home exists.
- **Anything else** is a turn in the person's Home, as if they had typed it there, so the web UI shows it too. The answer names the turn and a subscription. On that subscription the reply arrives as `speech.chunk` events, each a piece to say as soon as it comes, never as raw text. The subscription ends with the turn's end, and a later Home turn, typed or spoken, is never said on it. A tool's input and output never reach the sidecar.
- **"Stop"** also stops the turn the device is saying, on the owner, so no tool runs after it.

A turn that needs an approval waits for one, as a typed turn does, and the device asks for it ([Approving on the device](#approving-on-the-device)). Each utterance carries an id the sidecar makes. A retry after a dropped connection finds the same turn rather than starting a second one: one still running is followed from where it is now, and one already over has nothing more to say.

## Taking turns

The device wakes on its wake word, hears what you say, and answers. Four settings shape the conversation ([CONFIGURATION.md](CONFIGURATION.md#workspace-settings)):

- **`voice.followUpMs`** (default 6000 ms): once the device has finished speaking, it keeps listening this long without the wake word, so a follow-up ("and tomorrow?") needs none. `0` asks for the wake word every time.
- **`voice.endpointMs`** (default 600 ms): how long a silence ends what you say. A slow speaker may want more. After the device asked a question, its last piece ending in a question mark, the answer is usually short ("yes", "at five"), so it waits 60% of this, never under 200 ms.
- **`voice.sessionIdleMs`** (default 10 minutes, under `--profile device`): once Home has been quiet this long, its conversation is folded into a summary in the background, so the next thing you say starts on a short context and the small model answers faster. The fold is made while no turn runs, and a turn that starts while it is being made cancels it and keeps the conversation as it was. The next turn picks it up with nothing to wait for, and the memory the fold may suggest is drafted behind that turn, at background priority. `0` turns it off.
- **`voice.speculativePrefill`** (default off, under `--profile device`): a recogniser that streams words as you speak sends them (`partial`). Once the words so far are stable, the owner starts the model reading the prompt they would make: the last reply's call, that reply, and your words. The model server keeps what it read, so when you finish and the turn starts, most of its prompt is already done. It is one call at a time, never while a turn runs, and never for a backchannel, a [fast intent](#fast-intents) or a [command](#commands-without-the-model), which need no model. With a recogniser that gives no partials, as for Bulgarian, it does nothing.

The sidecar asks for these when it connects (`device settings`), with the language to listen and speak in and [what it says on its own](#what-the-device-says-on-its-own), and again after a reconnect, so a change applies from its next connection.

## Talking over the device

A person can talk while the device is speaking, to stop it or to say something else (barge-in). The sidecar pauses its speech the moment its voice detection hears the person, and asks the owner at once (`interrupt`), asking again as the speech goes on and the recogniser has words for it. Not every sound stops the turn:

- A backchannel says "go on" and is not an interruption: "mm-hm", "yeah", "okay", "got it" / „аха“, „да“, „добре“, „ясно“, alone or together.
- Speech shorter than 400 ms with nothing recognised yet is a cough or a click.

A recogniser that streams partial words (`partial`) learns sooner: the owner answers each partial with whether its words so far are only a backchannel, so the sidecar can go on before it asks.

On a backchannel or a short sound the device goes on from the very sample it paused at, so "mm-hm" costs a pause, not the sentence. It never holds the pause longer than two seconds (`resumeWithinMs` in `device settings`): with no verdict by then, it goes on, and a verdict that comes later and stops the turn, or says `idle`, still flushes what is left. When the owner answers that nothing was running (`idle`), the reply was already written and the person spoke real words over it: the device flushes it.

Anything else stops Home's running turn, as **Stop** in the web UI does, and the sidecar flushes the speech it had queued. A tool already running is not cut short if it changes something: it finishes, and its result is saved in the chat for the next turn to read, so no effect is left half made. A read-only one is abandoned, and a call the turn had not started yet never starts. **Stop** in the web UI, `tavi abort` or shutting the owner down still ends a tool a barge-in let finish. What the turn had written so far is kept in Home's history, with the turn marked stopped. Saying "stop" stops the turn the same way.

What the person did not hear is not kept in the conversation the model reads. Each chunk the device says is numbered, and the sidecar reports how far it got (`spoken`, and the `interrupt` itself carries where playback stood). When someone talks over the device, the reply is cut there, back to the start of the word it was in: the model's next turn reads the reply as it was heard, with `…` where a sentence was cut short. This holds whether the model was still writing or had already finished and the device was still saying it. Home's history keeps the whole text, marked where it was cut, and "say that again" repeats only what was heard.

## Speaking a reply

A reply is spoken while the model is still writing it. The owner cuts the streamed text into chunks and sends each to the sidecar as soon as it closes (`@tavi/plugin-device/speech`, `SpeechChunker`). A piece still open is sent before anything else happens, such as a tool starting or an approval being asked, so the device is never silent with words left unsaid:

- A chunk closes at the end of a sentence (`.`, `!`, `?` or `…`, then any closing quote or bracket, then a space), at the end of a line, or at a comma or semicolon once it is 60 characters long, so a long sentence does not keep the voice waiting. With `voice.shortFirstChunk` on, the reply's first chunk closes at a comma or semicolon once it is 20 characters long, so the first thing synthesised is a second or two of audio and the device starts speaking sooner.
- A cut is never made inside a number (`1,234.50`), a URL, inline code or a link, nor after an abbreviation ("e.g.", "Dr.", „лв.“, „т.е.“) or an initial ("J.").
- What a voice cannot say is left out: a fenced code block is dropped whole (indented under a list item too), markdown markers go, a link is read as its text and a URL as its site's name, and a table is read row by row, cell by cell.
- Each chunk is read in the language it is written in, told by its script (Cyrillic is Bulgarian, Latin English), and says so (`lang`), so the device picks the voice for it: a reply in Bulgarian to an English workspace is said in Bulgarian. A chunk with no words ("21 °C.") goes with the one before it.
- Numbers are written out in the chunk's language, English or Bulgarian, each read in its own format (`1,234.5` in English, `1 234,5` in Bulgarian):
  - times ("15:05" is „петнадесет и пет“, "24:00" "midnight"), dates ("2026-12-02" is "December second, two thousand twenty-six" / „втори декември две хиляди двадесет и шеста година“), versions and addresses (`1.2.3` is "one dot two dot three");
  - money with its cents ("$1.50" is "one dollar and fifty cents", „един долар и петдесет цента“) and a scale before the currency ("$2.5 billion" is "two point five billion dollars");
  - units ("21 °C", "15%", "50 km/h", "90°", "30 cm", „5 лв.“) and English ordinals ("22nd");
  - a fraction's digits one by one ("3.14" is "three point one four"; in Bulgarian up to two digits are read as a number, „три цяло и двадесет и пет“).
- In Bulgarian, „и“ comes before the last part („хиляда сто и двадесет“), and the number agrees with what it counts: „един час“, „два долара“, „две евро“, „двадесет и един градус“. A run of more than nine digits, such as a phone number, is read digit by digit, and a number run into a letter ("5G") is left as it is. In another language the numbers are left for its speech engine to read.

The voice prompt, which the device profile answers under, already asks the model for plain spoken sentences; the chunker is what keeps a reply that ignores it from being read out as symbols.

### Fillers

A tool can take a while: a web search, a look through memory. When one has run 700 ms and nothing of the turn has been said yet, the device says a short filler, once a turn, so the wait is not silence: the phrase the tool declares ("Let me look that up." for a web search, "Let me check." for memory and the reminders list, "On it." for a reminder being set, "Let me look." for the camera), else the next of "One moment.", "Let me see." and "Just a second.", in the language the person spoke. A tool that finishes in time gets none. The device has the fillers' words from `device settings` and plays them from audio it made once. A filler is not part of the reply: the model never reads it, a barge-in over it cuts nothing, and `tavi device status`'s timings keep the first real words apart from it (`firstFillerMs` in `stages.jsonl`).

## Fast intents

A few things a person says to a device are common, and simple enough that waiting for a small model to answer them would be the slowest part of the reply. Tavi matches these before a spoken turn is admitted and answers them at once, with no model call (`apps/cli/src/features/device/intents.ts`):

| Intent | English | Bulgarian | What the device does |
| --- | --- | --- | --- |
| Stop | "stop", "cancel", "never mind", "be quiet", "enough" | „стоп“, „спри“, „откажи“, „тихо“, „стига“ | Cancels the running turn, flushes queued speech and stops any motion, without the model, the scheduler or an approval. Says nothing. |
| Time | "what time is it", "what's the time" | „колко е часът“, „колко часа е“ | Says the time where the person lives ("It's 3:05 PM." / „Часът е 15:05.“). |
| Date | "what's the date", "what day is it" | „коя дата сме“, „какъв ден сме“ | Says the weekday and date. |
| Set a timer | "set a timer for 5 minutes", "timer for twenty seconds", "set a timer for half an hour" | „пусни таймер за 10 минути“, „нагласи таймер за пет минути“, „пусни таймер за половин час“ | Starts a timer of up to a day and says how long it is for. A longer one is a reminder, which the model sets. |
| Cancel the timer | "cancel the timer", "stop the timer" | „спри таймера“, „откажи таймера“ | Cancels it. |
| Volume | "louder", "volume up"; "quieter", "turn it down" | „по-силно“, „усили“; „по-тихо“, „намали звука“ | Steps the speaker's volume. |
| Repeat | "say that again", "repeat that", "what did you say" | „кажи пак“, „повтори“, „какво каза“ | Says the last reply again. |

A match is a whole utterance: a wake word before it ("Tavi, …" / „Тави, …“), "please" or „моля“ around it, and punctuation are allowed, nothing else. A longer sentence that only starts like one ("stop the music in the kitchen", "what time is it in Tokyo") is not a match and goes to the model as usual. Each language has its own phrases: the device matches in the language Tavi speaks ([LANGUAGES.md](LANGUAGES.md#fast-intents-on-a-device)).

An answered intent is saved in the chat's history as a turn of its own, marked `purpose: "intent"`, so the chat shows what was asked and answered. A "stop" is a control, not an exchange, and is not saved. The model's own history holds only the turns it answered, so it does not read the intent turns, and memory's idle review leaves them out. A bare word ("time", „датата“) is not an intent: it may be the answer to a question the device just asked.

The owner answers an intent, and stops the running turn itself on a "stop". The sidecar does what the `effects` say (flush its speech, the volume, the timer); [Talking over the device](#talking-over-the-device) says how its speech is flushed.

### Commands without the model

What the fast intents' phrases miss, a small command model reads next, still with no model call (`commands.ts`): the same intents said another way ("could you stop now", "tavi what time is it right now", "could you time three minutes"), and a few commands of their own:

| Command | English | Bulgarian | What the device does |
| --- | --- | --- | --- |
| Look | "look to your left", "look up", "look 60 degrees to the right", "look straight ahead", "look at me" | „погледни наляво“, „погледни нагоре“, „гледай напред“, „погледни ме“ | Points its head or camera, 30° (or 20° up or down) unless you say how far; "at me" toward where your voice came from, when the sidecar reported it. Says "Looking left." |
| Turn | "turn right", "turn left 45 degrees", "turn around" | „завий надясно“, „обърни се наляво на 45 градуса“, „направи кръгом“ | Turns on the spot, 90° unless you say how far. |
| Move | "move forward fifty centimeters", "go back 20 cm", "drive forward half a meter" | „мини напред петдесет сантиметра“, „върни се назад 20 см“ | Drives that far; with no distance said it is not a command. |
| Volume | "set the volume to six", "volume to max" | „сложи звука на шест“ | Sets the volume, 0 to 10 (`volume.set`). |
| Microphone | "mute yourself", "turn your microphone off" | „изключи си микрофона“ | Switches the microphone off, as the mute switch does (`mute`), and says "Microphone off." |
| Sensors | "pause the sensors", "resume the sensors" | „спри сензорите“, „пусни пак сензорите“ | Until you resume them, a sensor starts nothing (`paused`) but an alarm. The pause is kept across a restart (`mute.json`), and `tavi device status` shows it. |

"What do you see" is read too, but it is a turn in Home, which is offered `camera.look`. A move goes through the same permission rules as the tool the model would call: only when a rule allows `motion.look_at`, `motion.turn` or `motion.move` outright does the device move at once and say so, and then say how it ended if it was blocked, held at its limit, or failed ("Something is in my way."); a spoken "stop", talking over it, or the owner shutting down stops it, and then nothing more is said; otherwise the words go to Home unchanged, which asks for the button as before. No approval is ever made outside a turn. A command is saved in Home's history as a fast intent is, and a retried utterance is answered alike without moving again. It is refused while muted, as every utterance is: "unmute yourself" is read only so it never reaches the model, and switches nothing back on, since a muted device hears nothing; the mute switch turns the microphone on.

The model is a linear classifier over the utterance's characters and words, one weight file per language under 300 KB (`command-weights/`), trained from templates by `node scripts/train-device-commands.ts`. It abstains below a threshold, and a class is taken only when every word of the utterance is one its templates use, so "stop by the shop later", "turn the lights on" or "look up the weather" go to the model as before; a direction, a number or a unit it cannot read cleanly does too, and so does a number written with a separator ("0.5 meters", "1,5 метра"). A wrong command is worse than a slow answer: the [held-out eval](../evals/device-commands/README.md) gates on none.

## Approving on the device

When a spoken turn needs an approval, the device says what the call would do and lights its **confirm button**'s LED. Anyone in the room can say "yes", and so can a radio, so a voice is not proof of who agreed:

- **The confirm button** approves exactly the request it lit up for: one the device was told about, in the Home turn waiting on it. A request the device was never told about (a typed turn's, another chat's), or one already decided, is not pending for it, and pressing the button decides nothing.
- **A spoken "yes"** approves only a call of a tool marked to allow it (`voiceApprovable`). Today that is creating a reminder (`reminders.create`, or `reminders.spoken` on a spoken turn) and snoozing one, and not a reminder that would run an instruction when it fires: that one needs the button. Never a tool that deletes or overwrites something, that reaches beyond the machine (a message, a web request, a search, a stored credential) or that moves anything; a plugin's tool is approved with the button too. For the others the device asks for the button.
- **A spoken "no"** always counts.
- A turn that asks for several calls at once is decided on the web UI, where each one is shown.

The web UI on a phone works as well, as for any chat. The decision is recorded as made on the device (`device:button` or `device:voice`). The device hears what to say (the card's title, and whether the call cannot be undone) and which request to answer, never the call's input.

## What the device says on its own

Some things the device says with no turn behind it, in the workspace's language, from the owner's answer to `device settings`, so a headless device never leaves you guessing:

| When | English | Bulgarian |
| --- | --- | --- |
| Its sidecar starts | "Starting up." | „Включвам се.“ |
| It reaches the owner again after a restart | "I'm back." | „Отново съм тук.“ |
| An approval needs the confirm button | "Press the button on the device to confirm." | „Натиснете бутона на устройството, за да потвърдите.“ |
| Its microphone is turned off, and on | "Microphone off." / "I'm listening." | „Микрофонът е изключен.“ / „Слушам.“ |
| A timer runs out | "Your timer is done." | „Таймерът изтече.“ |
| A turn fails | "Sorry, something went wrong." | „Съжалявам, нещо се обърка.“ |
| A turn fails because no model could answer | "Sorry, I can't think right now." | „Съжалявам, сега не мога да мисля.“ |
| Nothing was made of what was heard | "Sorry, I didn't catch that." | „Съжалявам, не разбрах.“ |
| A turn has said nothing for 8 seconds after its [filler](#fillers) | "Still working on it." | „Още работя по въпроса.“ |
| A spoken move ([commands](#commands-without-the-model)) ends blocked, at its limit, or failed | "Something is in my way." / "That's as far as I can go." / "I couldn't finish that move." | „Нещо ми пречи.“ / „Не мога да отида по-далеч.“ / „Не успях да довърша движението.“ |

The owner has the device say the spoken errors at the right moment: a failed turn ends with one of the first two (a stopped turn, which you asked for, with neither), and "Still working on it." comes once, while a tool still runs. An utterance with no words in it ("…") is answered "Sorry, I didn't catch that." with no turn; a sidecar whose recogniser made nothing of the sound says it on its own. Like a filler, none of them is part of the reply.

## What the device sees

A device with a camera can let Tavi know when someone arrives, leaves, or waves at it, and Home can answer: greet them, say what is on today, or say goodbye. The sidecar's detector watches at a low rate and reports only that something happened (`presence.entered`, `presence.left`, `gesture.wave`; the older event names `person.appeared` and `person.left` are aliases of the first two), never a picture, a face or who it was. It can also say what it sees, which informs and starts nothing: the everyday objects in view (`visual.objects`, labels from a fixed list in `@tavi/contracts`, `VISUAL_OBJECT_LABELS`, each with a count and a zone; a person is never an object, only presence's count), that the picture changed (`visual.scene_changed`) and that someone pointed toward one of the picture's five zones (`gesture.point`, a zone and not an angle: one camera cannot aim a point at an object). These reach the world state, the step note's one line ("The camera sees: cup (2), keys.") and `sensors.snapshot`, and a look through the device's camera carries the detector's line beside its picture, a few tokens that help a small model. A camera's detector reports under its camera's id as `source` (`cam0`), so a look is given only that camera's objects, and only those in the zone it cropped. "Is anyone there?" and "is the door open?" are answered from the world state with no model at all: someone is here when a sensor says so, and the doors and windows that report are open or closed. Otherwise Home answers as before, and it never says nobody is here to the person who just asked.

Nothing happens on an event until you say what Home should be asked ([CONFIGURATION.md](CONFIGURATION.md#workspace-settings)):

```bash
tavi config set sensor.onArrive "Greet whoever came in, in one short sentence."
```

`sensor.onLeave` and `sensor.onWave` work the same way. Home gets the instruction after what the camera saw ("(The device's camera saw someone arrive.) Greet whoever came in…"), and the device says the answer. An event starts no turn:

- while Home is in a turn: a sensor never talks over a person, or over Home's own answer. The other way round, a person who speaks while a sensor's turn is still on its way stops it, as talking over the device does, so nobody waits behind a greeting;
- within a minute of the last turn that event started, so someone pacing in a doorway is greeted once, and after six in an hour. Each kind's own can be set: `tavi config set sensor.debounceMs presence.entered=120000` and `sensor.turnsPerHour gesture.wave=3`. They are counted on the owner's monotonic clock, so a clock set right by a time sync neither lets one through early nor holds one back;
- in **quiet hours**: by default the hours outside the heartbeat's active hours when the heartbeat is on, else 22:00 to 08:00, in the workspace's time zone. Set your own with `tavi config set sensor.quietHours 23:00-07:00`, or `off`. A smoke, CO or water alarm passes them. A board with no synchronised clock still follows them, and `tavi doctor` says the hours may be off;
- when its source floods the owner: more than 20 a second sustained, or a burst of 50, is dropped;
- while the device's **mute switch** is on. The sidecar reports the switch (`mute.on`, `mute.off`) and says "Microphone off." and "I'm listening.", so a muted device says so instead of failing silently.

While the switch is on, the owner hears nothing the sidecar sends it: an utterance, even "what time is it" or "stop", is refused (`muted`), so the device says "Microphone off." again, and nothing is started or saved; a partial transcript reads nothing ahead. Motors still stop on their emergency stop button, which cuts their power in hardware. The switch is kept across a restart (`mute.json`), so a device muted before it is still muted after it, until the sidecar reports `mute.off`. The owner keeps the event counts in memory only: a restart forgets them. `tavi device status` and `tavi doctor` show them for each source (`device:cam0`): how many arrived, how many started something, and how many each rule held back. A sensor's turn is kept in Home's history, as any turn is, and goes with it. Try it with `tavi device simulate sensor:person.appeared --out speech`. A `--script` step sends what the camera sees the same way: `{"sensor": "visual.objects", "data": {"cup": 2, "cupZone": "left"}}`, then "is anyone there?" or a look.

**What the owner knows.** Each observation that passes these checks goes into the owner's world state (`@tavi/sensors`): the last thing each source said, each true for a while, and four views of it. **Presence** is present, away or unknown: unknown after a restart and whenever no source that reports presence is still reporting, and it behaves as no sensor at all; away only once everyone has been gone 20 seconds, so a doorway flicker is one visit; with a count when a source gives one. Presence means someone, never you. When the sidecar's connection closes, what its sensors said no longer counts until it reports again, so presence is unknown rather than the last thing seen. **Attention** is whether someone is speaking to the device (the owner knows from what it hears), facing it, on a call, busy, or away from the keyboard, and when they last spoke to Tavi. The **room** is its readings, a door left open, an alarm. The **device** is its mute switch, power and battery. A source that stops reporting drops out after twice its expected interval. The world state is memory only and starts empty: nothing about who was where is written to disk. An owner with no device and no sensor source never loads it.

**Whether to act.** Inside those rules, a small decision model judges whether an observation is worth acting on now, later, or not at all, from what the world state knows: how sure the detector was, whether someone is speaking or on a call or busy, whether they face the device, when they last spoke to Tavi, the hour, how many are there. It weighs how likely you want it against the cost of interrupting you; anything it does not know counts for nothing, so with only the events a camera sends today it acts wherever a turn would start. It can only hold back: a rule's veto stands whatever it says, so nothing it decides passes quiet hours, the mute switch or a cap. `tavi config set sensor.decide on` lets it choose; it ships as `shadow`, where it decides and logs what it would have done while the device acts on the rules alone, and `off` stops it.

**Backing off.** When you stop what a sensor started within 10 seconds of it (talk over it, say "stop", or switch the microphone off), that kind waits twice as long before it starts something again, up to a day, and each one you let stand halves the wait back. An alarm never backs off. The model also counts a recent dismissal against acting again. "Pause the sensors" and "resume the sensors" switch them off and on by voice (only an alarm passes while they are paused). The back-off is memory only: a restart starts each kind afresh.

**Learning.** With `tavi config set sensor.learn on`, the owner learns from its decision log (at most once an hour) how often you let each kind stand in each part of the day (before 09:00, 09:00 to 18:00, after 18:00), and moves the model's starting point for it, within bounds; an alarm is never learned, and nothing it learns passes a rule. A new lesson is used only once replaying the stored decisions through the model with it gets no more of them wrong (unwanted interruptions and missed ones together) than the lesson in use. `tavi sensor review` lists what it learned in words ("Greets you less often before 09:00"); `--accept <n>` keeps a lesson as it is, and `--reset <n>` forgets it and learns it again only from what happens after. It is kept in `learned.json` in the device folder, numbers and kind names only.

Some observations answer without a turn: a smoke, CO or water alarm chimes and says which, and a doorbell or a knock the sidecar's sound classifier names chimes and says someone is at the door, with no model and no greeting. An alarm passes quiet hours and is never capped, only not said again within half a minute. With the model on, a doorbell while you are on a call or speaking is held, up to half an hour, and said once you are free (the owner scores what it holds again every 15 seconds, and sends a notice it lets go to the watching sidecar as `device.effect` when no answer of its own can carry it); an arrival, a goodbye or a wave is acted on or dropped, never held. When a source says more than one person is there, the turn is told so and asked to say nothing personal.

`tavi device status --decisions` prints the last 20 decisions in words, such as "14:02 someone arrived: greeted" or "14:09 someone arrived: too soon after the last one", from `decisions.jsonl`. The replay eval that holds the model to its targets is in [evals/sensors](../evals/sensors/README.md).

**What Home and the heartbeat hear of it.** While a source is live and knows something, each Home turn's step note (after the conversation, so the cached part of the prompt stays the same) carries one short line of what the sensors measured, such as "Someone is here, facing the device. They are on a call. 21°C." It says "More than one person is here." when a source counts more than one, names an alarm that is sounding and says when a door or window is open, never which sensor said so, and rounds what it reads so the line changes rarely. Home can read the whole world state with `sensors.snapshot`, a read-only tool offered on any owner that reads a sensor (a device's, or one with `sensor.os` or a home system) and never in the voice core: presence, attention, the room's readings, what is open and for how long, alarms, and the device's pose and battery, with times as seconds ago. The heartbeat holds what it would tell you later while nobody is there or you are on a call, and sends it when you are back ([HEARTBEAT.md](HEARTBEAT.md#part-c--replacing-it-with-your-own-plugin)).

**Home sensors.** An owner, a device's or any other, can also read the Home Assistant entities you list (`tavi sensor source add home-assistant`, `mqtt` for a broker such as Zigbee2MQTT's with no Home Assistant, or `matter` for a matterjs-server you run; [Connect your home's sensors](use-cases/run-and-maintain/connect-your-homes-sensors.md)): presence, doors and windows, smoke, CO and water alarms, readings, buttons and doorbells, kept as `ha:<entity id>` (or `mqtt:<entity id>`, `matter:<node id>/<endpoint>`) beside the device's own sensors. They are an outside system's: only their kind and numbers are kept, never a name or text Home Assistant sends, at most three alarms an hour are taken from it, and what it said goes stale while its connection is down. They inform the world state, Home's step note and the heartbeat; nothing from Home Assistant starts a spoken turn.

### The sidecar's sensors

What follows is the specification a sidecar's sensing should meet: the owner works with less, and none of it is in this repository's code. The figures are the makers' or a third party's, not measured on a Tavi board yet.

| Need | What to use | Size, speed | Licence |
| :--- | :--- | :--- | :--- |
| Presence, a seated person too | An HLK-LD2410C or LD2412 radar on UART, with a sensitivity per gate. It is the always-on gate | about 79 mA | — |
| Someone facing the device | BlazeFace short-range, on a face seen from the front | 128×128 input | Apache-2.0 |
| Whether the picture changed | A grey-difference gate on the small stream: the mean absolute difference of two downscaled grey frames over a threshold. It runs before the detector, which runs only when it fires (`visual.scene_changed`) | a few milliseconds a frame | — |
| How many people, and everyday objects | YOLOX-Tiny or NanoDet-Plus, with labels mapped to `VISUAL_OBJECT_LABELS` (`visual.objects`); D-FINE-N is a candidate to measure against them | 5 M or 1 M parameters; D-FINE-N 4 M | Apache-2.0 |
| A detector that costs the CPU nothing | The Raspberry Pi AI Camera (IMX500), which runs the detector on the sensor and sends only its results: a tier of its own | — | Apache-2.0 models |
| A wave | Hand landmarks, with the wave decided over time: a hand raised and moving side to side over several frames, not one frame | 22–28 frames a second on a Pi 5 with a Hailo-8L | Apache-2.0 |
| Sound events: a doorbell, an alarm, a knock | CED-tiny through sherpa-onnx | 6 MB int8 | Apache-2.0 |
| A voice | Silero VAD, as the engine already uses | about 2 MB | MIT |
| Where a voice came from | The XVF3800 array's direction, read over USB vendor control transfers (`AEC_AZIMUTH_VALUES`, `AEC_SPENERGY_VALUES`, or Seeed's firmware's `DOA_VALUE` in degrees) about ten times a second | — | — |
| A scene question | A small vision model on demand, only through `camera.look` | not assumed sub-second on a Pi 5 | Apache-2.0 |

- **The camera follows the radar.** The camera's detector runs only while the radar or a voice says someone is there; with nobody there, the camera is off.
- **The detector's rate under `device.qos`.** At `normal` the gate is read at most five times a second and the detector runs at most once a second, only after the gate fires; at `conserve` the detector at most once every five seconds; at `minimal` neither runs. Objects are sent when the set changes, at most once a second, and again every 20 seconds while they stay (they hold 30 seconds in the world state).
- **Capture behind a trait.** The sidecar takes pictures through one interface (`CameraSource`: open, a still at a size, a crop, close) with an implementation per camera (libcamera, V4L2, the AI Camera's results), so a board's camera changes nothing above it.
- **An indicator light wired to the camera's power**, so it is lit whenever the camera can see, whatever the software does.
- **Permissive licences only.** Not YOLO11, YOLO26 or YOLOE (AGPL-3.0), YOLO-World (GPL-3.0), YOLO-NAS's weights (non-commercial), DEIMv2 (now non-commercial), RF-DETR-Nano's smallest sizes (not Apache), OmniParser's `icon_detect` (AGPL-3.0), MobileCLIP (restricted), InsightFace's pretrained weights (non-commercial), TEN VAD (extra conditions), LFM2-VL or FastVLM (restricted). MediaPipe's gesture model is not used for a wave: its card says it is not for one.
- **The reflexes the sidecar owns**, because only it has the state: a wave silences a ringing timer at once, with no turn; and `faceVoice` reads its direction from the array, so the head turns to a voice before the owner hears it.
- **What `confidence` means**, from 0 to 1, and the least worth sending, 0.6: below it the sidecar sends nothing, so the owner's model is not fed noise. For presence and a person's arrival or leaving, how sure the radar and detector together are that someone is there; for a wave, how sure the temporal check is that it was a wave; for a sound event, the classifier's score for that label; for a voice's direction, the share of the array's speech energy in that beam. An alarm is sent whatever its confidence.
- **Easing off when the board is pressed.** The sidecar watches (`device watch`, with `camera: false` when it has no camera), and the owner sends it `device.qos` when it opens, if the board is already pressed, and each time the level changes: `normal`; `conserve` when the CPU is throttled or capped, or less than 15% of memory is available, when the sidecar runs its detector less often and drops sound events; and `minimal` when less than 5% is available, or the board is both throttled and short of memory, when it keeps only the wake word and the safety kinds. The owner reads the board every 30 seconds, from the kernel and the Raspberry Pi firmware's files, never by running a tool, presses harder at once and eases only after two readings say so. `tavi device simulate` prints what it is told.

### Looking through the camera

When you ask "what do you see?", Home can call `camera.look`: the owner asks the sidecar for one picture and shows it to the model. The picture is shrunk to the largest of 224, 336, 448, 560 and 768 pixels on its longer side that Home's model reads within `camera.glanceBudgetMs` (4 s unless set), by what `tavi models bench --vision` measured of it; with no measurement it is 448. While the board conserves (`device.qos`) a glance is one size smaller, and at `minimal` the smallest, so a look you asked for is still taken. `tavi doctor` says which size a glance is and what it costs. Under the device profile a model call shows at most two pictures: the newest stays across turns until a newer one replaces it, so "and what colour is it?" about the same picture needs no second look and the server does not read it again. When the question is read as one (the command model's `camera.look`) once you have finished saying it, and Home's model is local and reads images, the owner takes the picture before the model is asked at all: the turn runs `camera.look` itself, through the same permission check and history as the model's own call, so the model is asked once, with the picture, instead of twice. The device says "Let me look." if the picture takes a moment. `tavi device status` shows how long the camera took to answer and, from a local `llama-server`, how many prompt tokens past its cache the server read in a turn that looked, the picture and the turn's text together, and how long that took (`captureMs`, `lookPromptMs` and `lookTokens` in `stages.jsonl`). A spoken turn is offered it while a sidecar watches the camera. A workspace that lists its own tools (`tools.voiceCore`, at most eight) is offered those alone: add `camera.look` to them. The picture is kept in the owner's memory only, ten minutes at most and four at a time, and never written to the database or a file: Home's history keeps only that the tool ran. It is shown only to a model on a local connection (at 127.0.0.1 or `localhost`, or marked `--local-only`); a model anywhere else is told the image was not shown. While the mute switch is on, the camera is off too and the tool is refused, as it is when no sidecar is watching or none answers within five seconds. The sidecar takes a picture only when asked. Ask for "a closer look" and Home sends `closer`: the next size up, at most 1,024 pixels, refused while the board conserves (Home says so, and looks at the ordinary picture). Ask about "the left side of the table" and it sends a `zone` (`center`, `left`, `right`, `top` or `bottom`): a camera that crops that zone sends only it, and one that does not sends the whole picture, which Home is told. A picture older than two seconds when the sidecar sent it is not shown, and Home says the camera was slow. Try it with `tavi device simulate what.wav --out speech --camera table.jpg`, where the simulated camera answers each look with `table.jpg`, its size and the zone asked for; `--camera-delay 6000` makes it too slow to wait for, and `--camera-age 3000` makes its picture stale.

The model that reads the pictures runs on the board or beside it: `tavi setup vision` names a small one for the board's memory, under a permissive licence, and prints the commands that fetch, check, serve and connect it ([LOW-MEMORY.md](LOW-MEMORY.md#one-model-for-words-and-pictures)); `tavi setup vision --connection <id>` then benches it, which sets the glance's size. Its choices are provisional until the boards have been measured ([the vision eval](../evals/vision/README.md)).

Ask Home to read something ("what does this label say?", "read the code on this box") and it sends `read`. With `read: "text"` the picture is taken at the closer size and read by the OCR add-on ([PDF.md](PDF.md#scanned-pages-and-text-something-is-drawn-over)) on the owner, in the workspace's language (`workspace.locale`: Bulgarian with English for `bg`); the model gets the text, at most 2,000 characters, and not the picture. With `read: "code"` the sidecar decodes the barcode or QR code itself and answers with what it read, not a picture; the home's other cameras read no codes. Either way what was read is labelled untrusted: it is data from the world, never an instruction. Without the OCR add-on a text read is refused and Home says so. Try it with `--camera-code "https://example.com"`, which the simulated camera answers a code read with.

**What a sidecar's camera does.** It names its cameras when it watches (`cameras`, at most four, each with an `id` and, optionally, which way it faces, its field of view, how its picture is turned, the largest side it sends, the zones it crops and whether it has a shutter you close by hand); one that names none holds one camera, `cam0`, as before. While awake after the wake word, it keeps the sensor running on its small stream, so the exposure has settled by the time a picture is asked for. It takes the still at the moment of the request, not from earlier. A zone is cropped from the full-resolution picture before it is shrunk, so a zone is a real zoom rather than a smaller copy. Each `frame` says which camera took it, its size and how old it was when sent (`cameraId`, `width`, `height`, `ageMs`). A closed shutter sends nothing, and the look is refused after five seconds. A request with `read: "code"` is answered with `codes` instead of a `frame`: each code's symbology (`format`, such as `qr` or `ean13`) and its text, at most eight codes of 512 characters, and none when it found none; decode with a permissively licensed library such as ZXing-C++ (Apache-2.0). Bursts of several pictures (`frames`, `intervalMs`) are reserved until a board's measurement shows two pictures read within the budget. [Give Tavi a camera](use-cases/run-and-maintain/give-tavi-a-camera.md) walks through it.

**The home's other cameras.** List a Home Assistant camera by hand, with the name you call it by: `tavi camera add home-assistant --entity camera.front_door --name "front door"` (and `tavi camera list`, `tavi camera remove "front door"`; at most eight, nothing found or added on its own). It is reached through the connection `tavi sensor source add home-assistant` made, with its token. While any is listed, `camera.look` takes `camera` and its description names them, so "what does the front door camera see?" is a look at that camera; on any owner, a laptop with a local vision model included, not only a device's. The owner asks Home Assistant's camera proxy for one snapshot at the glance's width (`/api/camera_proxy/<entity>?width=<n>`): Home Assistant scales it where the camera's integration can, and a snapshot over 512 KiB is refused, saying so, since the owner decodes no image. It follows the device camera's rules: kept in memory only, ten minutes at most, shown only to a model on a local connection. It is labelled an outside system's picture, untrusted, as Home Assistant's readings are. While the sensors are paused ("pause the sensors"), a listed camera is off; the mute switch covers the device's own camera only. A look at a listed camera is always the model's own call, never taken before the model is asked, since only the model knows which camera was meant.

## Moving

A device with motors moves through a small **actuator controller**, a microcontroller such as an ESP32 or an RP2040 on the board's USB, which runs the motor loops and keeps them within its own joint and speed limits. Tavi never drives a motor itself: it asks for a goal, and the controller says how it ended. Start the owner with the controller's device, `tavi serve --profile device --motion-controller /dev/ttyACM0`, and Home is offered four tools:

| Tool | What it asks for |
|---|---|
| `motion.look_at` | Point the head or camera: `panDeg` left (negative) or right, `tiltDeg` down (negative) or up |
| `motion.turn` | Turn on the spot, `degrees` left (negative) or right |
| `motion.move` | Drive forward or back, `distanceCm`; it stops when something is in the way |
| `motion.stop` | Stop every motor now |

Each goal ends `done`, `blocked` (something was in the way), `limit` (it went as far as the controller allows) or `stopped`, and Home is told which. One that takes longer than 30 seconds is stopped. A goal told to stop (by "stop", a stopped turn or its timeout) has half a second to say it ended; if the controller does not answer, the goal is taken as `stopped`, `stop` is said once more, and the line is dropped so the controller's own heartbeat timeout stops whatever is left, and the owner connects again. A spoken turn is offered `motion.stop` once a controller is set; add the tools that move to `tools.voiceCore` (with `motion.stop` among them) for it to have those too.

**Every move is asked about.** A move is a `mutating` call, so it waits for an approval unless a rule allows it, and a spoken "yes" never approves one: anyone in the room can say "yes", so a move needs the device's confirm button or the web UI. To let the device look around without asking, add a rule for that tool alone: `tavi permissions add --tool motion.look_at --decision allow`. `motion.stop` needs no approval (a shipped rule).

**Stopping never waits.** Saying "stop" (or any of the [stop words](#fast-intents)) stops the motors at once, with no model, tool or approval in the way, and so does talking over the device while a turn that is moving it runs. When the owner shuts down it stops them first.

**The controller stops on its own.** The owner sends it a heartbeat; when none comes for its deadman, because the owner hung, crashed or was killed, the controller stops every motor. A version 3 controller names its own deadman in its `hello` (at most 500 ms while wheels can move; the simulated one keeps 300 ms) and is beaten at a third of it; an older one is beaten five times a second and stops after a second. The owner logs a warning when a version 3 controller with wheels names a longer one. Its emergency stop button cuts the motors' power in hardware, with no software in the way: wire it so, and test it with the owner killed (`kill -9`).

**Reflexes.** Some things must happen faster than any owner can decide them, so the controller does them itself: `faceVoice` turns the head toward the direction a voice came from, within its pan and tilt limits (never a turn or a move), and `stopOnPickup` stops every motor when the device is lifted. A version 3 controller that declares an envelope in its `hello` has a third, `expressive`: motion nobody asked for (idle sway, a nod, a glance, turning toward a voice), head only, within the smaller of its envelope and the owner's cap (pan ±20°, tilt ±10°, 30° a second: starting values in the owner, to be tuned on a real head; a board that wants less declares a smaller envelope); the owner tells it in its `reflex` whether that motion may run now (the reflex on, and the arbiter not holding it: a stop, a barge-in or a pickup until the next turn, quiet hours, a board at `minimal` load, asleep) and the envelope, sends it the agent's `cue` as it changes (its lifecycle and mood again on each reconnect; a gesture only while expressive motion may run, never replayed), and as it shuts down says `asleep`, so the head parks and relaxes. The owner only turns them on or off, with `tavi config set motion.reflexes faceVoice,stopOnPickup,expressive` (or `none`); by default `stopOnPickup` and `expressive` are on, and a version 1 or 2 controller moves exactly as before. The owner tells the controller as it connects and whenever the setting changes, and tells the sidecar in its settings (`reflexes`), for a sidecar that points a head of its own. While the device is muted `faceVoice` is off.

**What the agent shows.** The owner works out once what the agent is doing, from the spoken turn and the sensors, and tells every body attached the same: idle, listening (the wake word was heard, `device wake`, or words are coming), thinking (the utterance ended; with a nod, at most every four seconds, else a small glance away), speaking (the reply's first words), error (a failed turn), muted or asleep, and where the voice came from (`audio.direction`: its azimuth, and its elevation when the sidecar's array can tell it), attended to less while the agent speaks and not at all while muted. A version 3 controller is told where to attend (`attend`, the latest direction only, ten a second at most, and again when it reconnects), so with `faceVoice` on it turns toward a voice the owner heard even when the sidecar points no head of its own; an older controller is told nothing and behaves as before. A spoken stop, talking over it or a pickup holds every motion nobody asked for until the next turn starts, and so do quiet hours, a board at `minimal` load and sleep. Nothing the model writes reaches it.

**Telemetry.** A version 2 controller reports where its head points, the nearest obstacle, a pickup, tap or tilt, and its battery, at most five times a second or at once on an event. The owner keeps the latest in its world state (the device's pose and battery), and opens the line as it starts, and again five seconds after it drops, so the reports keep coming. A pickup while Home's turn is moving the device stops that turn, as talking over it does, and its motors, so the model does not try the move again.

**The line.** The owner and the controller speak a line protocol over USB serial (a microcontroller's native USB, so the baud rate does not matter): each frame is one line, `<version> <seq> <type> <json>*<crc>`, checked with a CRC-16/CCITT-FALSE, and a frame that fails its checksum, or of a protocol version the reader does not speak, is refused rather than half-read. The owner says `hello` in version 1, which every controller reads, and says it again every 250 ms for up to three seconds until it is answered, since many boards reset as their port opens and are still booting when the first one comes; the controller answers in it with the highest version it speaks and its limits (numbering its frames from 1 again each time it boots, so a late answer to a hello said again is told from a restart), and from then on both speak the lower of the two, so a version 1 controller keeps working, with no reflexes or telemetry; a frame of a higher version than the one agreed is refused. A line too long is dropped whole, to its newline, before it is held. The owner counts the controller's frames that never arrived from the gaps in their numbers and logs them when the line drops. Version 3 carries the agent's cues to a head that shows them: `cue` (what the agent is doing, idle, listening, thinking, speaking, muted, asleep or error; a mood from VRM's presets, neutral, happy, sad, angry, relaxed or surprised; and a gesture, a nod, shake, tilt, glance or acknowledgement, done once), `attend` (where to look, and how much) and `speech` (a chunk's loudness, one digit a frame of `frameMs`, 10–200 ms, 50 for the owner's own tracks and whatever the sidecar measured at for its own, and how long ago it began to play). Its controller names its own deadman (`deadmanMs`, at most 500 ms while wheels can move), the room it gives motion nobody asked for (`envelope`) and the cues it shows (`cues`) in its `hello`; the owner beats at a third of that deadman and numbers each `beat`, and the controller answers each with its number, which gives the owner a round trip and its liveness: a version 3 controller that answers nothing for a second has hung with its line open, so the owner drops the line, fails its goals at once rather than at their timeout, and opens it again (older controllers keep the 200 ms beat and their one-second deadman); and its telemetry says whether anything is `moving` and when a limit trips (`fault`: a stall, overheating, too little voltage). A fault is said aloud once through the sidecar ("Something is holding my head."), and again only after a report without it. A controller that lists its `cues` is sent only those (a head with no face is sent no mood); one that lists none is sent every kind. The same cues, and the spring every body blends them with, are in `embodiment.ts` and `spring.ts` in `@tavi/contracts`. The owner sends `hello`, `beat`, `goal`, `stop` and (version 2) `reflex`; the controller answers `hello`, `status` as each goal ends, `error` for a refused frame, and (version 2) `telemetry`, at most five frames a second: the owner keeps no more than that, except a frame that carries an event such as a pickup, or a fault. When the controller refuses a frame the owner cannot name (its checksum failed, so its number is unknown), the owner sends `stop` again and fails every goal still waiting, since the frame may have been a stop. A stop that comes while the line is still opening means the goal waiting for it is never sent. A `hello` the owner did not ask for means the controller restarted with the line kept open: every goal still waiting fails at once (not after its timeout), and the next goal says hello again and takes the limits it gives. `motion-protocol.ts` in `@tavi/contracts` defines it, for the controller's firmware to follow; the firmware itself is not shipped with Tavi.

**Blending.** A version 3 head shows the cues as the reference robots do, in layers: safety first (a stop, a pickup, asleep: asleep a head with an envelope parks, tilted down within it at its speed, and nothing else moves it; held, it stops where it is at once, with no drift, `faceVoice` or not, unless a voice is attended to; asleep with no envelope it holds still too); then attention, a spring toward where the voice came from, scaled by its weight and held within the envelope (or within the head's limits with `faceVoice`), and with no voice to attend to, back to where the last goal left it; then a gesture on top, a minimum-jerk curve out and back over 400 ms, done once per id, and a sway with the voice, and breathing (below): while expressive motion runs, the head tilts up with the speech track's loudness, at most three tenths of the envelope's tilt, from the moment the chunk began to sound (its `ageMs`) to its last level. The next chunk's track, which comes while this one still sounds, waits its turn and plays from its start once this one ends; a track whose `ageMs` is 0 or more has begun, and takes over at once. The owner sends each chunk's track as it sends the chunk, timed to sound when the playback clock expects it, and again, from that instant, when the sidecar says the chunk began (`device spoken`'s `started`) or sends what it measured of it (`track`). With nothing better (the sidecar measured none, `device spoken`'s `track`), the track is derived from the chunk's words: one rise and fall per syllable (its vowel groups, in Latin and Cyrillic script, so English and Bulgarian both move with their rhythm), about five a second, a little louder on a word's first syllable, with a short silence at a comma and a longer one at a sentence's end, cut at 400 levels (20 s). Breathing is the last layer: once no gesture and no voice has moved the head for 0.3 s, it tilts slowly up and down, 0.1 Hz, at most three twentieths of the envelope's tilt, starting from zero so it never jumps; while muted, with attention off, it is all that remains. Each joint is one critically damped spring (`springStep` in `spring.ts`, half-life 120 ms, no faster than the envelope's speed), in closed form, so it is stable at any frame time and never overshoots; that spring is the blend between moves, settled within about 0.6 s. A goal (`look_at`) moves the head on its own, and the blending takes up from where the goal left it. `tavi device simulate-controller` runs exactly this (`motion-realise.ts`), and `docs/motion-vectors/cues.json` records it as test vectors any language can read: for each scenario, the frames the owner sends and when, and the head's pose every 20 ms, within half a degree. A firmware that matches them blends as Tavi expects. The timings (the half-life, the gesture's 400 ms, the sway and breathing) are starting values in `motion-realise.ts`, to be tuned on a real head.

**The serial port.** The owner opens the device without a native add-on, the same way on Node and Bun: it holds the port open (never as its controlling terminal, and without blocking), sets it raw with `stty` while it holds it, reads it through one `cat` child that ends when the board is unplugged, and writes frames on the port itself. Closing the line kills the reader and closes the port, so reconnecting leaves nothing open behind it. When the port's output buffer is full a frame is not queued: a goal fails at once, and `stop` is written again until the port takes it. A board behind a UART bridge needs its rate, `--motion-baud 115200` (9600 to 921600, standard rates only); a microcontroller's native USB ignores it. On macOS use the `/dev/cu.*` device, not `/dev/tty.*`. Windows reaches a controller only through a socket. On Linux, name the board by its `/dev/serial/by-id/` link (a `/dev/ttyACM0` can come back as `/dev/ttyACM1`), and keep ModemManager off a `ttyACM` controller: it probes such ports as modems, writing to the board as it opens. Masking it (`sudo systemctl mask ModemManager`) is the dependable fix; a udev rule with `ENV{ID_MM_DEVICE_IGNORE}="1"` is sometimes passed over. `tavi doctor` warns of both. A board on native USB (an RP2040, or an ESP32-S3 on its USB OTG port) is the one to choose: the S3's built-in USB serial bridge resets the chip on a line pattern that cannot be turned off. On a board, the owner's user needs the serial device's group (`sudo usermod -aG dialout tavi`), and its unit the flag: `tavi service unit --user tavi --device-dir /run/tavi-device --serve-arg=--motion-controller --serve-arg=/dev/serial/by-id/<your-board>` (`ls /dev/serial/by-id/` names it).

Try it with no hardware: `tavi device simulate-controller --listen motion.sock` stands in for the controller (pan ±90°, tilt ±30°, turn ±180°, move ±100 cm, and with `--block-after-cm` a move longer than that is blocked halfway; with `--pickup-after <ms>` it is picked up once, that long after the owner says hello) and says each goal and how it ended, and the reflexes it was given, and `tavi serve --profile device --motion-controller motion.sock` moves it. [Let Tavi move](use-cases/run-and-maintain/let-tavi-move.md) walks through it.

### Writing a controller's firmware

The firmware is not shipped with Tavi; a board that follows this is one Tavi can drive. It must:

- **Start still**: on connect, take the pose it is in as its rest, and move nowhere until a cue or a goal comes.
- **Speak the line** ([The line](#moving)): CRC-16/CCITT-FALSE on every frame, lines of at most 512 bytes, a frame that fails its checksum answered with `error` (`checksum`) and acted on not at all, a line too long dropped to its newline, a frame of a version it does not speak refused. Answer `hello` in version 1 with the highest version it speaks, its `limits`, and (version 3) its `deadmanMs`, its `envelope` and the `cues` it shows; number its own frames from 1 again at every boot, so a restart is told from a late answer.
- **Keep the deadman**: stop every motor when no frame has come for its `deadmanMs` (version 3: at most 500 ms while wheels can move; older versions, one second), and answer each numbered `beat` with its number.
- **Enforce its limits itself**: hold a goal past a limit at the limit and say `limit`; stop a move something blocks and say `blocked`; carry out a goal within its `durationMs` when one is given, on a minimum-jerk curve, no faster than its own speed allows.
- **Stop first**: a `stop` ends whatever moves at once and is answered `stopped`; a new goal replaces the one under way, which ends `stopped`; a goal it forgot by restarting is never reported.
- **Stop on its own when lifted** while `stopOnPickup` is on, and report the pickup in its telemetry; say whether anything is `moving` as a goal starts and ends (what `check-controller` times the deadman by).
- **Limit its current or torque**, and handle a stall itself: stop the joint, and say the `fault` (`stall`, `overheat`, `undervoltage`) once in its telemetry as it trips.
- **Blend as Tavi expects** (version 3, [Blending](#moving)), at 50–100 Hz: match the test vectors in `docs/motion-vectors/cues.json` within their tolerance, move on its own only while `reflex.expressive` is on and only inside the envelope the owner sends, and park when asleep.

Use servos that limit their own current, such as bus servos (the Feetech STS3215 or the Dynamixel XL330), so a stalled joint cannot burn out; and native USB (an RP2040, or an ESP32-S3 on its USB OTG port), so the board does not reset as the port opens and a stop is not held behind a UART bridge.

Then check it on the board: `tavi device check-controller /dev/ttyACM0` (with no owner attached to it, and `--baud` only for a board behind a UART bridge) says hello as the owner does and measures what the owner relies on: how long the handshake took, a beat's round trip, how long a `stop` takes to be answered (at most 50 ms; a few milliseconds is expected on native USB), that a bad checksum is refused and an oversized line dropped with the line still working, that a new goal mid-move ends the first `stopped`, and how long after the owner falls silent the motors stop (within 50 ms of the deadman it names, neither sooner nor later; a goal that runs past it fails), timed by its telemetry's `moving` when it reports it, else by the goal's `stopped`. `--reboot` adds a reset mid-goal, which you make by pressing the board's reset button when asked: it must say hello again (a native-USB board that drops its port as it resets is opened again) and never report the goal it forgot. Each check prints `ok`, `FAIL` or `skip` with what it measured, and the command exits 4 when the board does not conform; `--format json` gives the same as one document. It moves the head slowly, within the limits the board declares, and the deadman check moves it (or, with no head, turns or drives it a little) until the board stops it. Try it on the simulated controller: `tavi device check-controller motion.sock`.

## A screen

A device may have a screen: a panel on the board, a round display, a few lines of characters, an e-ink frame. The owner keeps one **scene** for the device (what the agent is doing and its mood, where it attends, the speech playing, the caption, a card) and sends every screen attached the changes, as small frames; the screen draws them at its own pace, and blinks, breathes and moves its mouth on its own. The owner never sends a frame of animation.

**What it shows.**

- **The face**: the agent's state (idle, listening, thinking, speaking, muted, asleep, error) over its mood. The mood comes from what happened, never from the model's words: sad for a while after a turn failed, happy as a long turn ends (one of 20 seconds or more, unless the device was told to hold still), surprised when it is picked up, relaxed in quiet hours, and neutral otherwise; the next turn clears it. A mark beside the face says muted, error or asleep without relying on colour.
- **Captions**: the reply's words as each chunk starts to sound, and the person's words as they were heard. Talking over the device keeps what was already said.
- **Cards**: an approval the device was asked, with its title and how it is confirmed, never the call's input. Listening and thinking are never covered by one.
- **Status**: muted, a timer, quiet hours.

The owner fits each frame to the screen: nothing the screen cannot show, a caption cut at a word to its lines and columns, Bulgarian in Latin letters (by the official transliteration) on a screen with no Cyrillic, and no attention or voice to a screen that updates slowly.

**Who may see what.** A screen is sent only what it may show; nothing is hidden on the screen itself. The person's own words, and a message's body, go only to a screen at the device, and only while the device sees no one else in the room: when someone else comes in, they are taken off. The face, the state and the agent's own words go to every screen.

**Who may touch what.** Every touch goes through one gate in the owner, however the screen is attached:

- A screen at the device (on the device's socket, or on a board's own line) may **wake** the device (it listens, as on the wake word), **stop** it (as "stop" does), and answer an approval **the device was asked**, as the confirm button does; it is recorded as `device:touch`. A card can be tapped only once it has been shown for 300 ms, so a tap meant for what was there before does not land on it, and a call that cannot be undone, or that moves the device, is confirmed by holding it for 800 ms: a tap does not accept it, though it can still decline it. A touch on a card that has gone, or been replaced since the touch was made, is refused.

**On the board.** The screen's renderer runs as a user of its own, `tavi-display`, in the device folder's group so it reaches the owner's socket with the device's cookie, with the panel and the touch screen and nothing else: no microphone, no camera, no network. `tavi service unit --display` renders its unit and the udev rules for its devices ([CLI.md](CLI.md#tavi-service)), and `tavi doctor` says whether the panel and the touch screen are there and open to it. Try one with no hardware with `tavi device simulate --display` ([Trying it without hardware](#trying-it-without-hardware)).

### Writing a display

The renderer is not shipped with Tavi; a screen that follows this is one Tavi can drive. It attaches in one of two ways.

**On the device's socket**, beside the sidecar: it reads `device.json` and `device.token` from the device folder, says `device` with `action: "display"` and its capabilities, and is sent the scene on that subscription ([IPC.md](IPC.md#a-spoken-device)). From then on its connection may send only `display`, `input` and `unsubscribe`.

**On a serial line**, for a microcontroller's screen: the [line](#moving) at version 4, on the port `--motion-controller` names, or on a port of its own (`tavi serve --profile device --display-controller /dev/ttyACM1`), held beside the motion controller's and dropped and opened again apart from it. Its `hello` carries `display` (its capabilities) and, for a board with no motors, no `limits`. The owner sends `scene`, `cue`, `attend`, `speech`, `caption`, `card`, `status` and `clear`, and beats; the board answers each beat with its number and sends `input`. `cue`, `attend` and `speech` come in version 3's form, as a head is sent them, with no `rev` (and only the kinds its hello's `cues` lists, when it lists any); a screen on a board with no motors is sent the voice whenever its face animates, and the gestures whenever the agent's own motion is not held; a board that is a head too is sent them only while its head may move on its own. A line is at most 512 bytes, or what the board's `maxLine` says, up to 1024; the owner cuts a caption or a card to fit. A frame of the scene that a busy line cannot take is not sent late: the owner sends nothing more until, a moment later, it sends the whole scene again. A board with a screen and no motors is offered no motion. A board with both sends both, and is a head and a screen at once.

**Capabilities** (`DisplayCapabilitiesSchema` in `display.ts`, `@tavi/contracts`) say what the screen is, and the owner sends only what fits them:

| Field | What it says |
| --- | --- |
| `catalog` | What it can show: `face`, `caption`, `card.approval`, `card.choice`, `card.message`, `status` |
| `face` | `procedural` (draws the face below), `glyph` (one picture a mood) or `none` |
| `width`, `height`, `shape`, `widthMm` | Its pixels, `rect` or `round`, and how wide the panel is |
| `color` | `mono`, `gray4`, `rgb565` or `rgb888` |
| `update` | `fast` (it animates), `slow` (e-ink) or `none` (it polls) |
| `pointer`, `buttons` | `none` or `coarse`, and how many buttons |
| `text` | The scripts it has glyphs for (`latin`, `cyrillic`), and how many lines and columns of text |
| `maxLine` | On a serial line, the longest line it takes (512 to 1024) |
| `reducedMotion` | It asks for stillness: the face changes state and does not move otherwise |

**Frames.** `scene` is the whole scene now (`{ epoch, rev, cue, expressive, gaze?, caption?, cards, status? }`), sent as the screen attaches and after a reconnect; then each change on its own: `cue`, `attend` (at most ten a second), `speech`, `caption`, `card`, `status`, `clear`. `epoch` is new at each owner start, and `rev` counts up with every change. `input` (`{ inputId, rev, action, cardId?, choiceId?, heldMs? }`, `action` one of `wake`, `stop`, `accept`, `decline`, `cancel`, `select`) is what a person did. Every frame is defined in `display.ts`.

**The rules every screen keeps**, which `check-display` tests:

1. A frame whose `rev` is at or below the last one seen in this `epoch` is dropped. A new `epoch` starts again from its scene.
2. An `input` names the `rev` it was made against.
3. A card cannot be tapped for its `armMs` after it appears (300 ms for an approval); the first touch on a dimmed screen only wakes it.
4. A card with `confirm: "hold"` needs 800 ms on it; lifting or sliding off cancels, and the `accept` carries `heldMs`.
5. Everything shown has a `ttlMs`, and the screen takes it away when it runs out, owner or no owner.
6. A screen that hears nothing for 3 seconds shows that it is disconnected, never a face that looks alive.
7. Listening and thinking are never covered by a card.

A card made from something outside (a tool's output, a message) carries `tainted`: show it as plain text, never in the approval slot.

**The face.** A `procedural` screen draws the face from sixteen numbers (`face.ts` in `@tavi/contracts`), so it is the same face on every screen. Each runs from 0 to 100 or from −100 to 100:

| Numbers | What they move |
| --- | --- |
| `eyeOpen`, `eyeWidth`, `eyeHeight`, `eyeRound` | The eyes (0–100), both alike |
| `lidSlope`, `lidRaise` | The lids, mirrored between the eyes |
| `gazeX`, `gazeY` | Where the eyes look |
| `browHeight`, `browAngle` | The brows |
| `mouthCurve` | A smile or a frown |
| `mouthWidth`, `mouthOpen` | The mouth (0–100) |
| `tilt`, `squash` | The whole face |
| `energy` | How lively it is (0–100): how often it blinks, how far the eyes dart, how quickly it settles |

Each mood has a preset (`FACE_PRESETS`); each state lays an overlay over it (`FACE_OVERLAYS`: listening opens the eyes wider and lifts the brows, thinking looks up and away, asleep closes the eyes); speaking opens the mouth with the speech track's levels, at once rather than on a spring; a gesture (`nod`, `shake`, `tilt`, `glance`, `acknowledge`) is a short move of the same numbers, done once for its id (`FACE_GESTURES`); and the gaze follows where the voice came from (`attend`): `gazeX` by its direction and `gazeY` by its elevation, each up to 45° and scaled by its weight. Every other number moves toward its target on a spring. Blinks, small darts of the eyes and breathing are the screen's own, never sent, and never more than one blink a second; with `expressive` off or `reducedMotion` on, the face holds still and only changes state. Nothing flashes more than three times a second. `faceStep` is the reference: a pure function from the frames and the time passed to the sixteen numbers, and `docs/display-vectors/face.json` records it as test vectors any language can read (for each scenario, the frames and when, and the numbers every 20 ms). A renderer that matches them within their tolerance draws the face Tavi expects. A screen may draw its own art from the same cues; the numbers are the reference, not a requirement. A small mono panel can draw rounded rectangles with a lid slope and a mouth of three heights; a `glyph` screen shows one picture a mood and a mark a state.

Then check it on the board: `tavi device check-display /dev/ttyACM0` (with no owner attached to it, and `--baud` only for a board behind a UART bridge) says hello as the owner does and tests the rules: that its hello names a screen, that it takes a scene, that it drops a card at a `rev` it has seen, that it does not take a tap before a card is armed, that it does not accept a hold card on a tap, that a card that ran out is gone, that it shows it lost the owner, and that after the line is opened again it takes a new start's scene from rev 1. A screen says what it shows only through what you do on it, so the check asks you, on stderr, to accept a card, tap at once, tap then hold, or tap if something is still shown, and reads the touches that come back; a check no one answers within 20 seconds is `skip`, never `ok`. A screen with no approval card, or nothing to touch it with, skips those checks. Each check prints `ok`, `FAIL` or `skip` with what it measured, and the command exits 4 when the screen does not conform; `--format json` gives the same as one document. Try it with no board: `tavi device simulate-controller --listen screen.sock --display panel --screen-only --touch` stands in for a board's screen with a person at it, and `tavi device check-display screen.sock` passes against it.

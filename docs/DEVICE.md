# Tavi as a Device

Tavi can run as a standalone device: a small board that runs the owner and its own local model, which a person talks to rather than types to. Setting up the board itself (`tavi serve --profile device`, the voice tool profile and the voice prompt) is covered in [LOW-MEMORY.md](LOW-MEMORY.md#the-device-profile). This page covers what a spoken device adds on top of that.

A spoken device's hearing and voice (wake word, speech to text, the voice itself) belong to its **sidecar**, `tavi-device`: a separate program, not shipped with Tavi yet, built to the specification in [The sidecar's engine](#the-sidecars-engine). Small boards that run no Tavi need none of it: they join an ordinary Tavi through its door, which Tavi has ([Devices by name](#devices-by-name)). Everything on Tavi's side of a spoken device is here: the device endpoint it talks to, its service unit, its setup and checks, what its camera may see ([What the device sees](#what-the-device-sees)), how it moves through a motor controller ([Moving](#moving)), and `tavi device simulate`, which stands in for it ([Trying it without hardware](#trying-it-without-hardware)).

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
5. `tavi device status --device-dir /run/tavi-device` says whether the folder is right, whether the owner answers on the device endpoint, how the device takes turns and, with `--manifest`, whether every model is in place. It also says how long the last 50 spoken turns took (p50 and p95): the silence that ended what you said; from its end to the first audio of the answer, the wait you hear, and to the final transcript, as the sidecar measured them; to the first filler, to the reply's first word, a filler not counted, and to the turn's end; and how fast the device fell silent when talked over. Fast intents are counted too (from `stages.jsonl` in the owner's state folder, `<data-dir>/device-state`, which the owner writes: timings only, never what was said), what the model scheduler holds back, the motion controller's line when the owner has one (attached or not, its protocol version, frames lost, from a version 3 controller a beat's round trip and the deadman it named, and how often it reported a tap, a tilt or a pickup), the board's load (`normal`, `conserve` or `minimal`, and whether `tavi device simulate-qos` forced it), whether the device is muted, and, on Linux, whether the clock is synchronised and the power supply has held. With `--decisions` it adds the owner's last sensor decisions in words. The folder is the unit's: from a shell, name it (or set `TAVI_DEVICE_DIR`), or the command looks in `<data-dir>/device`.
6. `tavi device ui` prints a link to the web UI, for setup and approvals; it stops once no tab has been open for 15 minutes. It listens on `127.0.0.1`: forward its port over SSH from a phone or laptop, or serve it on one address of the board with `--listen` ([WEB-UI.md](WEB-UI.md#on-a-device)).
7. `tavi doctor` checks the board itself: whether its clock is synchronised and, on a Raspberry Pi, whether its power supply has been too weak or its CPU slowed since boot. [OPERATIONS.md](OPERATIONS.md#running-on-a-board) covers what keeps a board running for months: the units' priorities, swap, the clock, storage and updates.

## Trying it without hardware

`tavi device simulate` stands in for the sidecar, so the whole loop runs on a laptop or in CI with no microphone, speaker or models: start an owner with `tavi serve --profile device`, then give it WAV files, each with its words beside it (`hello.wav` and `hello.txt`; the simulator "hears" the text, not the sound):

```bash
tavi device simulate time.wav door.wav --out speech --approve voice
```

It asks the owner how to take turns and says its start-up phrase, then sends each WAV as an utterance once the one before is done. Each reply is written to `speech/` as a WAV, a tone for each piece the device said, and `speech/transcript.txt` shows what was heard and said. `--approve` answers approvals as the button, a spoken yes or a no would, and `--interrupt-after 1` speaks the next WAV over a reply to try a barge-in. The simulator's ears and voice are fakes behind the sidecar's own interface, so a real recogniser and voice replace them without changing the loop. As each reply chunk begins, it says so (`device spoken` with `started`), and as each ends, it reports how far it got, as the sidecar does. `--partials` sends what a streaming recogniser hears of each utterance before it ends (`device partial`: the first half of its words, then all of them). A refused `wake` is only noted, and when the owner closes the connection the simulator reads the folder's discovery file and cookie again, connects again, asks for its settings and watches, and sends again the call the close cut off. `--measured-track` adds the loudness of the audio it made for the chunk (`track`), measured as [the sidecar's engine](#the-sidecars-engine) specifies (`measuredLevels` in `speech-track.ts`), and `--cues` prints in the transcript each cue the owner sends the device's own body (`device.cue`): the working example of the sidecar's side of a body that moves with the agent.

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
- `sensor`: in place of `say`, a sensor kind, with, optionally, `data` (what the kind carries, such as `{"azimuthDeg": 45}`), `confidence`, `source`, `ageMs` and `ttlMs`. A sensor step takes none of `lang`, `from`, `over`, `spoken` or `timing`, and a speech step none of `data`, `confidence`, `source`, `ageMs` or `ttlMs`.
- `from`: where the speech came from, as a microphone array says it (`{"azimuthDeg": 145, "confidence": 0.9}`, or a `beam`), sent with the step's wake, partials and utterance; `over` takes one too. A step from a direction the workspace ignores prints `not acted on` ([Speech from the television](#speech-from-the-television)).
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

The sidecar of a device that runs Tavi itself is not part of this repository: it is a native program of its own, built to this section. (The one that speaks for the home's small boards, [`tavi door serve`](CLI.md#tavi-door), is; it [hears and speaks](#talking-to-a-board).) Everything here is what the owner expects of it. `tavi device simulate` is the reference for the protocol: what it sends, and when, is what a real engine sends ([Trying it without hardware](#trying-it-without-hardware)).

### Who does what

| The engine (the sidecar) | The owner (`tavi serve --profile device`) |
| --- | --- |
| Capture and playback, echo control, resampling | Fast intents, and the turn in Home |
| Voice detection, the wake word, the end of an utterance | Chunking a reply and reading its numbers |
| Speech to text, partial and final | Approval policy: what a voice may approve |
| Text to speech, and the cache of phrases and fillers | Whether speech over a reply is an interruption |
| The follow-up window, the button, the LED, the mute switch | What the conversation keeps of a reply cut short |

The owner, `tavi serve`, never touches audio or runs a speech model, and the engine never calls a language model or a tool. The door keeps to the same line: it is a process of its own beside the owner, and calls neither.

### What it sends, and when

All of it goes over the [device endpoint](#the-device-endpoint), as `device` requests ([IPC.md](IPC.md#a-spoken-device)):

1. **`settings`** when it connects and after every reconnect: the language, the turn-taking timings, how long it may hold a pause (`resumeWithinMs`), the phrases in that language and the fillers in every language it may speak. It synthesises the phrases and fillers once and plays them from memory.
2. **`wake`** the moment it hears the wake word (not for a follow-up heard without it), so the agent shows it is listening before any words come. **`partial`** as the recogniser streams words, when it does, with `stable` once they are unlikely to change. The answer says whether the words are only a backchannel.
3. **`utterance`** with the final transcript, a fresh `utteranceId`, and `lang` when it knows the language (the wake phrase heard, or the recogniser that answered). It sends the same id again after a dropped connection.
4. **On a turn's subscription**, it says each `speech.chunk` as it comes, in the voice for the chunk's `lang`. A chunk with `filler` or `phrase` is played by that name from its cache.
5. **`spoken`** as each chunk ends (`done`), and with `chars` when playback stops partway; and, if it can, with `started` the moment each chunk begins to sound, so a head or face moves with the voice rather than ahead of it (without it the owner estimates from the last turns' first audio). It may send `track` too, best with `started` (alone, it is timed from the estimated start): the loudness of the audio it made for the chunk: one digit, 0 (silent) to 9 (loudest), for each `frameMs` (50 is usual), from the chunk's first sample, at most 400 of them. A head sways with that in place of the track the owner guesses from the words. Measure it as the RMS of each frame's samples, in decibels between a floor of −50 dBFS (0) and the loudest frame of the chunk (9), so a quiet voice moves the head as much as a loud one. An engine that times its phonemes (Piper's alignments, a cloud voice's visemes) may add `shapes`: the mouth's shape each frame, one letter a frame beside the levels, Rhubarb's seven (`A` closed for m, b and p; `B` slightly open on clenched teeth, most consonants; `C` open, eh and ae; `D` wide open, aa; `E` slightly rounded, ao and er; `F` puckered, uw, ow and w; `X` at rest), which VRM's five visemes and Azure's 22 fold into. A screen that draws them shapes its face's mouth with them; a head ignores them.
6. **`interrupt`** the moment it hears the person over its own speech. It pauses at that sample, sends where playback stood (`heard`), and asks again as the speech lasts and words come. On `backchannel` or `short` it resumes from the very sample. On `interrupted` or `idle` it flushes. It never holds the pause longer than `resumeWithinMs`.
7. **`timing`** once the turn's audio is done: `endpointMs`, `sttMs`, `firstAudioMs` (the first audio of the answer, not a filler) and `flushMs` when it was talked over.
8. **`decide`** when the person answers an `approval.required`: by the button, or by voice. A spoken no answers any call; a spoken yes only one marked `voiceApprovable`. For any other call a yes gets the `confirmOnDevice` phrase, and the engine waits for the button. An approval nobody answers does not hold the device: the person's next utterance moves past it, the waiting call is answered as not run, and the approval leaves `tavi approvals list` and the web UI's inbox.
9. **`sensor`** for what its sensors notice: presence, a wave, the mute switch, and any other kind in the owner's registry (`SENSOR_KINDS` in `@tavi/contracts`: a voice's direction, a sound it named, a reading), with the sensor that saw it, how sure it is, how old it is (`ageMs`, on its own clock: the owner stamps the arrival on its) and how long it stays true. Say which kinds it can report in `settings` (`capabilities`). A kind the owner does not know (`unknown-kind`), or data that kind does not carry (`bad-data`: `env.reading` takes `{"quantity": "pressureHpa", "value": 1013}`), is counted apart and starts nothing. With a camera, **`watch`** once it connects: the owner's requests for a picture (`camera.capture`) arrive on the subscription it returns, and each is answered with a **`frame`** ([What the device sees](#what-the-device-sees)).
10. **`watch`**, and on that subscription, if it drives a body of its own (a light ring, a head on its own servos), shows each `device.cue`: what the agent is doing (idle, listening, thinking, speaking, muted, asleep or error), its mood (from what happened: sad after a turn that failed, happy as a turn of twenty seconds or more ends, surprised when the device is lifted, each for a few seconds, then neutral, or relaxed in quiet hours; a new turn starts from that resting mood; with `voice.moodTag` on, also the mood the reply's tag names, while it is said) and a gesture to do once, and whether motion nobody asked for may run now (`expressive`: off in quiet hours, on a stop or a pickup, asleep, and while the board conserves at `minimal`). It comes as the watch opens and as either changes; the `expressive` reflex in `settings` (`motion.reflexes`) says whether such motion is wanted at all.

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

Under the device profile the owner opens the device endpoint in a folder of its own: `TAVI_DEVICE_DIR`, else `<data-dir>/device` ([CONFIGURATION.md](CONFIGURATION.md#environment-variables)). A data directory is private, so a sidecar under another user needs the folder outside it, such as `/run/tavi-device`. The folder holds three files, all made again at each start and removed when the owner stops, and nothing else of the owner's, so a folder in `/run`, emptied at boot, loses nothing:

| File | Mode | What it is |
| --- | --- | --- |
| `device.sock` | `0660` | The socket the sidecar connects to. |
| `device.token` | `0640` | The device's cookie: its own, never the owner's. |
| `device.json` | `0640` | Where the socket is, and which owner bound it (`DeviceDiscoverySchema`). |

What the owner alone reads and writes it keeps under the data directory, in `<data-dir>/device-state` (mode `0700`), which a reboot does not empty. An owner from before this kept them in the device folder: it moves them at its next start.

| File | Mode | What it is |
| --- | --- | --- |
| `stages.jsonl` | `0600` | How long the last 50 spoken turns and fast intents took, the owner's timings and the sidecar's (`timing`) side by side: timings only, never what was said. The owner's alone, and kept across restarts and reboots; `tavi device status` reads it. |
| `decisions.jsonl` | `0600` | What the owner decided of each sensor observation that could start something: the numbers the decision model read, its score, the rule that fired, what it chose and what came of it. Never a transcript or a word a sensor sent. Up to 5 MiB, then moved aside to `decisions.jsonl.1` once. The owner's alone; `tavi device status --decisions` reads it. |
| `mute.json` | `0600` | Whether the mute switch was on, so a device muted before a restart or a reboot stays muted after it until the sidecar says the switch is off, and whether the sensors were paused. One that is there but cannot be read counts as muted. The owner's alone. |
| `directions.jsonl` | `0600` | Where each spoken request the owner acted on came from, rounded to 5°, and which the person dismissed soon after: numbers only, never the words. Kept to the last 30 days once it grows. The owner's alone; it learns sectors to ignore from it. |
| `learned.json` | `0600` | With `sensor.learn on`, what the owner learned of your answers to its sensors, which `tavi sensor review` shows and changes. The owner's alone. |

The folder is made `0750` when it is missing, and the owner refuses to start on one that is someone else's, that other users can enter, or that its group can write. Who may talk to the owner is the folder's group: give it the sidecar's group (`chgrp tavi-device /run/tavi-device`) and add no one else. The owner gives its three files the folder's group, so it must be a member of that group itself. One owner serves a device folder at a time: an owner started on a folder whose socket another owner still listens on is refused before it touches anything there, so the first keeps its cookie and its sidecar, while a socket an owner left as it crashed is cleared. The socket's path must fit a unix socket (100 bytes), or the owner refuses to start and says how long it is. To run more than one owner on a computer, give each a data directory and a device folder of its own ([OPERATIONS.md](OPERATIONS.md#running-on-a-board)).

**On Windows** the sidecar runs as the owner's own account, so there is no group to share with. The endpoint is a named pipe under a fresh random name at each start, which `device.json` gives as its `endpoint`: there is no `device.sock`. The pipe admits this account, SYSTEM and Administrators, and no network logon; the folder is made private to the same three, and the owner refuses to start on one other accounts can reach, naming the `icacls` command that closes it. `tavi device setup` takes no `--group` there. An owner started on a folder another owner is using is refused before it touches anything there; what a crashed owner left is taken over. A sidecar must check that the pipe belongs to its own account (or SYSTEM or Administrators) before it sends the cookie. An actuator controller is reached through a pipe or socket, never a serial port.

**Versions.** The device endpoint keeps a protocol version of its own, apart from the owner's: `device.json` names the newest it takes (`protocolVersion`) and the oldest (`minProtocolVersion`), and a sidecar says hello in any version between them; `ready` answers with that version, and both speak it. A hello outside the range gets no answer: the owner closes the connection. So an owner can move on while a sidecar already on a board keeps the version it was built for. The owner takes 9 to 20 today (`DEVICE_PROTOCOL_MIN_VERSION` and `DEVICE_PROTOCOL_VERSION` in `@tavi/contracts`). 10 adds where speech came from (`source` on `wake`, `utterance`, `partial` and `interrupt`) and the answers that say speech was not acted on for it (an utterance's `ignored`, a wake's and a partial's `ignored`, an interrupt's reason `direction`), and recognition hints (a `settings` call's `capabilities.hints`, and the `device.hints` event on its watch); the owner sends those answers and that event only to a sidecar that said hello in 10 or later, and refuses a `source` or `capabilities.hints` from one in 9 with `INVALID_INPUT`, so a sidecar that mixes versions fails in its own tests. 11 adds `brief`, a spoken reply's short form for a small screen. 12 adds a reminder said on the device it was set on: the `device.notice` event on its watch, sent only to a sidecar that said hello in 12, and `notice`, what came of it. 13 adds a card on a named device's screen: `capabilities.cards` in `settings`, the `device.card` event on its watch, `onCard` on the `approval.required` it asks, and `card`, the person's answer. 14 adds what a device served by name says it is: `capabilities.manifests` in `settings`, `device` in its answer, `manifest`, which sends one the owner has not seen, and the `device.named` event on its watch, with the language and the voice it was given for itself (`voice` in the settings too). 15 adds what a chat has such a device do, and what it is set to: the `device.say`, `device.show`, `device.call`, `device.cancel`, `device.peers` and `device.set` events on its watch, and `accept`, `progress`, `result`, `catalog` and `applied`. 16 adds what a named device's screen shows of the home's sensors, the `device.home` event on its watch, and `chart`, the chart of one that is remembered; and what it is asked to show, to a sidecar whose `settings` said `capabilities.home`: the page that answers (`device.page`), and the numbers of an answer that was a table (`figures` in `brief`). 17 adds the pages that a person asked a named device for: `capabilities.pages` in `settings`, the `device.pages` and `device.fill` events on its watch, and `seen` and `arrange`, what is looked at and what the person did with them. 18 adds, to `device.home`, `chart` and `device.page`, the readings that only a device has a name for (`of:soilMoisture`), and what is comfortable in one room by itself; a sidecar that said hello in an earlier one is sent the home without them. 19 adds how a sensor is that says a state and no number: the kind `device.state` in `sensor`. 20 adds the faults a device says it has, `faults`. The exported schemas mark each with `x-tavi-since`, the version that added it. Every event keeps the client protocol's version in its envelope, whichever version the connection speaks. An owner from before the range writes no `minProtocolVersion` and takes `protocolVersion` only. `tavi device simulate` and `status` say hello in the newest version both speak, and say which versions the owner takes when they share none.

A connection on the device endpoint may send two commands, `device` and `unsubscribe`. Anything else is refused `NOT_AUTHORIZED`: no settings, no approvals, no other chats, no `run`. The commands are in [IPC.md](IPC.md#a-spoken-device).

A sidecar written in another language checks itself against the same contracts as JSON Schema: what it sends, what the owner answers each action with, the events it is sent and the frames on the socket, in [schemas/](schemas/README.md), which also says how frames travel (framing, limits and the handshake) and has accept and reject vectors, a whole session on the socket among them.

### Conformance

A device not from this repository, in any language, is held to the same three tests as Tavi's own, and passing them is what conforming means: `tavi device check-sidecar` for its sidecar (below), `tavi device check-controller` for its motion controller ([Writing a controller's firmware](#writing-a-controllers-firmware)) and `tavi device check-display` for its screen on a serial line ([its rules](#a-screen)). A device with no motors or no screen of its own skips that check. The sidecar's check: Stop the owner, then run it on the device. It opens the device endpoint in the device folder as the owner does (the socket, a fresh cookie and the discovery file, with their modes) and answers from a script in place of an owner, with no data directory and no model. Start the sidecar, and it checks:

| Check | Passes when |
| :--- | :--- |
| `handshake` | The sidecar reads the discovery file and the cookie, says hello in the owner's version, and every frame it sends can be read (none over 1 MiB, each JSON and a frame) |
| `settings` | Its first `device` call on its connection is `settings`, and the sensor kinds it declares parse (a screen's own connection starts with `display`) |
| `refused` | Its first `wake` is refused, and it keeps the connection: it goes on on it, or holds it until the check closes it |
| `wake` | A `wake`, then an `utterance` with words |
| `partial` | `partial`s, when it sends them, come before their utterance, under its id, and grow |
| `speech` | The turn's three chunks are reported `started` (when it says so), then done, in order; a measured `track` comes once a chunk, before that chunk is done |
| `filler` | The filler before the first chunk is never reported as said; skipped when there are no `spoken` reports to tell it by |
| `interrupt` | Speaking over the reply sends `interrupt`, its `heard` no further than what was sent |
| `muted` | With the mute switch reported on, no `utterance` comes until it is off |
| `timing` | A `timing` report for a turn's utterance |
| `qos` | After `device.qos` at `conserve`, then `minimal`, it keeps the connection and eases off as the levels ask: no `audio.event` and no detector (visual) report until the check tells it `normal` again, 1.5 s later |
| `sensor` | Every `sensor` report parses, of kinds it declared in `settings`, and a kind the owner knows carries that kind's data |
| `camera` | A watch that holds a camera answers a `camera.capture` with `frame` (within the contract's size) or `codes` |
| `cue` | After a `device.cue` and a released `device.effect`, it keeps the connection |
| `reconnect` | The check closes the connection and opens the endpoint again with a new cookie, as an owner restarting does; the sidecar reads the folder again, comes back, and asks for `settings` first |
| `decide` | An approval in its second turn is answered with `decide`, naming that approval, from the device's own controls: a spoken yes may not approve it, since the call is not voice-approvable (a spoken no may decline it) |
| `screen` | A screen that attaches with `display` is sent its scene: one that can show an approval card and has something to touch it with is sent a card to hold, and what it sends back passes the owner's own input gate: nothing before the card is armed, and a hold card accepted only when held. Unattended, or with nothing to touch a card with, a screen passes on attaching and taking its scene |
| `report` | Every `report` parses |
| `source` | At device protocol 10, its speech says where it came from (`source`). One that reports `audio.direction` but sends no source passes with a note of what that costs; a `source` sent on a connection that agreed 9 fails; a sidecar at 9 is skipped |
| `hints` | A sidecar that says it takes recognition hints (`capabilities.hints`, device protocol 10) keeps the connection through a `device.hints` event; said on a connection that agreed 9, it fails. One that says nothing of hints is skipped |

What needs a person, the wake word, talking over the reply, an approval's button, holding the screen's card and the mute switch, the check asks for on stderr (each ask marked `>`), waiting `--within` (30 s by default) for each step. With `--unattended`, nobody is there: such a check is judged only if the sidecar does it of itself, as when its own test input feeds it a recording, and is `skip` otherwise. A check the sidecar has nothing for (no partials, no sensors, no camera, no screen, no reports) is `skip`, never `ok`. Each prints `ok`, `FAIL` or `skip` with what it saw, and the command exits 4 when the sidecar does not conform; `--format json` gives the same as one document.

`tavi device simulate` is the reference: run against the check with a script whose steps carry the engine's `timing`, `--partials` and `--display panel`, it passes every unattended check, skipping `interrupt`, `muted`, `sensor`, `camera`, `report`, `hints` and `decide` (an approval nobody at the device answers) (its script's first step carries a `from`, so `source` passes). Its tests (`sidecar-check.test.ts`) also hold the check to failing a sidecar that does not ask for settings first, reports its chunks out of order, sends a frame over the limit, does not come back after the connection closes, still reports sounds once the board is pressed, or has a screen that answers its card before it is armed or accepts a hold card on a tap.

## Devices by name

The device profile is for a board that runs Tavi itself, and has one device. An ordinary Tavi can serve up to 64 small devices by name instead, such as a speaker in the kitchen that only hears and speaks, each in a chat of its own. [Put small devices around your home](use-cases/run-and-maintain/put-small-devices-around-your-home.md) is the short way through it:

```bash
tavi device add kitchen --name "Kitchen"
tavi device list
```

`add` takes an id (1 to 32 letters, digits, dots, hyphens or underscores), which names the device's folder and never changes, and a name of up to 40 characters in any script, which `tavi device rename` changes. No two devices share either. Settings → **Home devices** in the web UI does all of this too, for an admin ([WEB-UI.md](WEB-UI.md#hardware)). A running `tavi serve` opens a device endpoint for each at once, with no restart, as [above](#the-device-endpoint), in `<data-dir>/devices/<id>`, where that device's sidecar connects. A small board that has none joins through [the door](CLI.md#tavi-door) instead, which speaks for it there: turn home devices on in Settings → **Home devices** once (or run `tavi door on`, then `tavi start`, which keeps its program running), then `tavi device pair kitchen` for the code to give it. What a board and the door say to each other is in [LINK.md](LINK.md), for whoever writes a board's firmware. Which endpoint a request came through says which device is speaking. A device whose endpoint cannot be opened is left out with a warning, and Tavi serves without it.

**Its chat.** The device has an ordinary chat, titled with its name, and everything it hears goes on there, not in Home. It is among your chats once you [approved](#what-a-device-says-it-is) what the device is, and is begun by the first thing said to one you have not. The chat is remembered by its id: rename the device and the same chat takes the new name, unless you gave the chat a title of your own. "Stop", "repeat that" and talking over the reply act on that chat alone. Erase it, and the next thing said begins another.

A device that neither speaks nor shows anything, but measures or does something, has one too: a sensor on the balcony. Write there, "how warm is it?" or "measure every five minutes", and the answer is written there; at the device nothing is said. Only one that has nothing to be asked, such as a box of buttons, has no chat.

That is its one chat, until you [delete it](WEB-UI.md#deleting-a-chat): the next thing said to the device then begins a new one. Once it has been quiet for [`voice.sessionIdleMs`](CONFIGURATION.md) (10 minutes unless you set another), the next thing said to it, or written there, begins it afresh: the model starts with none of what was said before, so an old conversation neither slows the answer nor makes Tavi ask before it does things because of a web page it read hours ago. Everything said stays in the chat for you to read, and Tavi can still look it up there with `sessions.search`. The chat's settings, the model you chose, its instructions and the folders you attached stay; approvals you gave for the chat end, as they do a day after you gave them. What Tavi answers without the model, such as the time or a timer, neither begins the chat nor counts as using it, and a chat with something waiting for your approval goes on as it was. Set it to `0` and the chat never begins afresh. You can write in it like in any other chat. A device that was in use before it kept to one chat still has its earlier ones, with their dates in the title: they are ordinary chats, yours to keep, archive or delete.

**What it may do.** What is said to it can do what a typed message can. Its chat has the everyday tools up front (reminders, to-dos, memory, web search) and finds the rest with `tools.search`, as under [`tools.profile compact`](TOOLS-AND-SKILLS.md#toolsprofile-compact-and-voice), whichever model answers. A turn has as many steps as a typed one, and at most 4,096 output tokens a step. Its replies are written to be read aloud, whoever writes in the chat: it starts on the voice prompt, unless you set a [prompt of your own](CONFIGURATION.md#system-prompt). A device you [approved](#what-a-device-says-it-is) as answering another way than aloud (its description's `style.channel`, or a description that gives it no speaker) answers as a typed chat does instead: with the ordinary prompt and as much room. One that answers on a `screen` and says how much the screen holds gets a prompt of its own: plain text, the answer first, and no more than fits, whose size it is told ("Its screen holds 6 lines of 22 characters"). It has the 4,096 tokens a step of a spoken one. A device that speaks and shows your chat's words on a small screen too is told that size beside the voice prompt. While one of its boards still waits for you, it answers aloud unless one you approved says otherwise. Four things differ from a typed chat:

- **The owner's own hardware.** It never uses the owner's motors, screens or sensors (`motion.*`, `display.*`, `sensors.*`), nor a home camera, only [its own camera](#what-a-named-device-sees) and [its own screens](#a-screen-a-board-carries) (`display.show` and `display.ask`, never `display.prefer`). An agent it starts uses none of these, its own neither. What it may have [another device](#having-a-device-say-show-look-or-do-something) do, a look through that one's camera too, such an agent may as well, on the same terms. Desktop control (`desktop.*`) is not one of these: it works as in any chat, for the apps you granted it. The limit does not follow a task that a reminder, a schedule or a routine made from it starts later: that task runs in a chat of its own.
- **Questions.** It asks in its reply, not with `operator.ask_user`: the next thing said to a device is a new message.
- **Approvals.** What waits for an approval is decided in the web UI, unless the device has a screen and you let it approve ([below](#approving-on-a-named-devices-screen)). A spoken "yes" approves nothing.
- **Reminders.** A reminder set by speaking to it is shown in the app when it is due, and the device says it too, in quiet hours as well, since you chose the time. If the device can take an answer, done there takes it off the app's list and later brings it back in 10 minutes. One that fell due while the device was off is said when it is back, with the time it was for, for up to six hours. A sidecar from before device protocol 12 is sent none.

**A reminder set with no question.** A plain reminder you ask it for ("remind me at five to call Ana") is set without asking, also after the chat has read a web page, as long as its text is a run of the words you just said, with none added, left out or changed but for small ones ("my" becomes "your"). Its time is not compared, and is said back to you. That holds for one reminder each time you speak; anything else asks as [in any chat that read untrusted content](SECURITY-MODEL.md#what-is-asked-about-once). A device with a screen shows the reminder for 8 seconds, and a "no" there takes it back.

**Prices on its screen.** With a Finnhub key stored (Settings → Abilities → **Share prices**, or `tavi credentials set finnhub`), ask it to follow a price: "keep Apple's price on the screen". The model is asked once, to begin; Tavi then reads the price itself every 15 seconds while the device is connected, and sends it on the device's watch (`device.live`, device protocol 12). It keeps up to four, a fifth taking the place of the oldest, until midnight where you are, or until you say to stop. While the market is closed it is read every 10 minutes and marked closed; a price that comes late is marked so, and one that could not be read for a minute is marked paused, with the last price it had.

**Pages for what you ask.** A device whose board has pages for it (`pages` in [its declaration](LINK.md)), or whose screen has (`pages` in [`display`](IPC.md#a-spoken-device), also that of the computer Tavi itself runs on, with `tavi-display --keeps-pages`), keeps each price, and the weather of each place, that you ask it for as a page of its own, beside its clock and its settings, shown as soon as you asked. Ask for the same one again and its page is shown again; there is never a second. On a large screen a page has room for several: what you ask for joins the page that is up, and once that is full it has a new one, which the answer says. "New page" gives what you ask for next, within two minutes, a page of its own; "call this page Money" gives the page that is up a name, by which you can then remove it. A page stays until you remove it, at the device or by saying so, and for ten minutes what was removed can be put back. Said to the device, "remove this page", "remove Bitcoin", "put it back", "keep Bitcoin on the screen" (that page comes back after five minutes with nobody there, in place of the clock) and "keep the clock on the screen" are done at once, as are the two above, in English and Bulgarian, with no model asked; for other words the model has a tool that does the same (`screen.pages`). There are at most six: on a screen with room for one thing a page, a seventh takes the place of the one nobody looked at for longest, and the answer says which; that one can be put back too, once another is removed. What is on a page is read only while somebody can see it: a price every 15 seconds on a lit screen, every minute on a dimmed one, every 10 minutes while its market is closed, the weather every 15 minutes, and not at all on a dark screen, on a page nobody turned to, or for a device that is away. Only what somebody asks at the device itself puts a page there or lights its screen: a rule, another chat or a task that goes on in the background does not. `tavi device pages kitchen` lists the pages of a device you gave a name, and names or removes one. The list is in the device's own folder in your data directory (`pages.json`); what is looked at, and when, is in memory alone, and in no log.

The weather is from [Open-Meteo.com](https://open-meteo.com/), with no key to store, and its places from [GeoNames](https://www.geonames.org/). It is free for use that is not commercial. Its hours are by the clocks of the place, and its degrees are Fahrenheit where the device speaks English and your time zone is one of the United States, and Celsius otherwise. What comes next ("Rain from 15:00 until 18:00") is written by Tavi from the hours, with no model.

**Who can use it.** Anyone in the room can speak to it, and it answers from the same memory, files and connected apps as your other chats, wherever reading them needs no approval. Your standing **always allow** rules hold for what is said to it too. To limit that, list the tools it may use:

```bash
tavi config set tools.voiceCore reminders.spoken,reminders.list,reminders.cancel,web_search
```

Every device's chat is then held to that list, with no `tools.search`, except one you gave [tools of its own](#how-it-speaks). One that is read aloud has the other limits of a [voice chat](TOOLS-AND-SKILLS.md#toolsprofile-compact-and-voice) too: two model steps a turn and 512 output tokens a step. `tavi config unset tools.voiceCore` lifts it. On an owner under `tools.profile voice`, every attended chat has all of those limits, and so has a device's that is read aloud.

The list limits tools, not memory: your preferences and the memories that match what was said are still given to the model each turn. A [device of the household's](#in-a-household) is given what the household knows and nothing of yours. With no accounts, or on a device of your own, turn memory off in the device's chat to keep yours out of the room, with the memory icon in its header ([MEMORY.md](MEMORY.md)). It stays off there, also when the chat begins afresh. If you erase the chat, the next one begins with memory on.

**What it may send.** It may send `settings`, `watch`, `utterance`, `interrupt`, `spoken`, `timing`, `brief`, `notice`, `card`, `chart`, `seen`, `arrange`, `manifest`, its mute switch (`sensor` with `mute.on` or `mute.off`), a `frame` it was asked for and [what it senses](#what-a-named-device-senses), once you approved it to; the rest is refused.

**Its mute switch** is its own, and a device muted before a restart is still muted after it.

**The short form of a spoken answer** (a figure, a price and which way it moved, a list) goes to its boards that show one, a few seconds after the answer is written, so perhaps while it is still being said. The model that answered makes it, in one more call. It is not shown once you press a button or ask something else, and one made from something of your own, such as your calendar, is sent marked private: the board holds it back until its button is tapped.

`tavi device remove` closes the device's endpoint at once and forgets which chat was its own. The chat stays, and a turn the device had already started goes on in it: stop it in the app.

### What a device says it is

A device or a board may send a [manifest](DEVICE-MANIFEST.md): what model it is, who made it, and what it can hear, show, measure and do. Its maker wrote it, so nothing in it is taken as true until you say so:

```bash
tavi device show kitchen       # its firmware, what it can do, what it declares, and what changed since you approved it
tavi device approve kitchen --digest 5e5e5e5e5e5e    # as show printed it
```

Settings → **Home devices** shows the same and approves it with a button. `show` prints the command that approves what it showed; the digest in it keeps a description that came since from being approved unseen. Home tells you once when one waits, by the name you gave the device and with none of its own words. Nothing in a manifest is told to a model, and nothing it declares is used while it waits. How its doors and alarms are is known as soon as you approve it, if its board is connected then. Of what you approved, its [readings, presence, buttons and battery](#what-a-named-device-senses) and its [cameras](#what-a-named-device-sees) are used, and what it has, how it answers and its maker's sentence [shape its chat](#its-name-its-place-and-what-it-is). When new firmware declares something else, the manifest you approved stays in force and the changed one waits, with the changed fields listed. A text in it that reads like an instruction, or hides characters, is marked, and then `approve` needs `--marked`; its maker's sentence is told to no model while it is marked, approved or not. A manifest is approved for each device: `show` says which of your others already has the same one approved.

<a id="its-name-its-place-and-what-it-is"></a>**Its name, its place and what it is** are yours to say: `tavi device rename kitchen "The kitchen"`, `tavi device area kitchen Kitchen`, the room it stands in, which is added to the home's where it is new, and `tavi device about kitchen "Tells how the air is."`, one sentence, which `tavi device show` prints beside what its maker says. `tavi device about kitchen` takes it away. Whose it is, one person's or the household's, is said with [`tavi device belongs`](#in-a-household). Once you approved [what the device says it is](#what-a-device-says-it-is), its chat is told all three from your next message, with whether it hears, speaks, shows and sees, and, of a screen that shows its replies, how much that holds. Without a sentence of yours it is told its maker's, quoted, and marked as a description and not an instruction, unless that sentence reads like an order: then it is told none. `tavi system-prompt preview --chat <id>` and **Layers** in the chat's own panel show what it is told. A connected device that sent a manifest is told its name and place at once.

<a id="how-it-speaks"></a>**How it speaks, and with which tools.** Each device can have a language, a voice and a list of tools of its own, whether or not you approved what it says it is:

```bash
tavi device speech kitchen --language bg --voice ivan --tools reminders.list,web_search
tavi device speech kitchen --voice home    # as the rest of your home again
tavi device speech kitchen                 # how it is, and which voices there are
```

The device's page in Settings → **Home devices** has the same: **Voice**, and the tools under **Who can use it**. The **language** is what it says by itself in, what its cards and reminders are written in, and what typed words are answered in. What you say to it is answered in the language you said it in. The **voice** says all of it that is in the voice's own language, and the rest is said in that language's usual voice. A device made of boards speaks with a voice [you set up](#setting-speech-up) beside the usual ones; a sidecar that speaks for itself is given the name you say, and does with it what it can. **Tools** are the only ones its chat may use, one to eight, in place of `tools.voiceCore`. With tools of its own on an owner that runs a local model for this device's profile (`tavi serve --profile device`), its prompt is loaded into the model at the start, as Home's is.

<a id="the-homes-sensors-on-its-screen"></a>**The home's sensors on its screen.** A device whose board has pages for them shows how your home is: the rooms with their readings, which doors and windows are open, and whether each leak, smoke and CO sensor says that all is well. It takes three steps, the first of them bringing in what senses: [from Home Assistant](use-cases/run-and-maintain/connect-home-assistant.md), [by Matter](HOME.md#adding-a-light-or-a-plug), or a device of yours.

```bash
tavi home list                          # what waits for a room, with its id
tavi home place <id> --room Kitchen --name "Under the sink"
tavi device shows kitchen --kinds temperature,humidity,doors,alarms
```

- **A reading of a device of yours is a sensor too**, with no home system: `tavi sensor place greenhouse/coach/air.temp --is temperature --room Greenhouse`, by the device, its board (`tavi device show greenhouse` lists both; a device that is one thing has none, `greenhouse/air.temp`) and the reading as [its manifest](DEVICE-MANIFEST.md) names it. A temperature, a humidity, CO₂ and noise are placed like this, and only what you approved the board to report. From then on it is shown, remembered and answered about as any other. While its board is away, what it last said is believed for an hour at most, and nothing is remembered; a board that sleeps between its readings is away for as long as it does. Removing the device or a board keeps the place: take it out with `tavi sensor unplace`, or one added later under the same names fills it.
- **And so is a reading that Tavi has never heard of**, soil moisture or the weight of a pot: give its device a room, on its page in Settings → **Home devices** or in the phone app, and all that it measures is in that room. It is called what its manifest calls it, in the unit and as fine as the manifest says, and it is shown, remembered, drawn and answered about with no change to Tavi. Its kind is `of:` and the quantity (`of:soilMoisture`) in `tavi device shows`, `tavi sensor history` and `tavi sensor unplace`; `tavi sensor place` does not take it, as its room is given on the device's page. It is called neither high nor low: nobody has told Tavi what is usual. A home has up to eight such kinds, each in one unit, and a screen shows up to four. What finds no place is named on that page and stays where it was, and you can try another room for it alone; one that is known to Tavi in another unit is named there too, and is only for chats to read. A board whose firmware is from before this shows the rest of the home.
- <a id="doors-and-alarms-of-your-own-devices"></a>**So are the doors, leak, smoke and carbon monoxide sensors of a device of yours**, and one that senses whether somebody is in a room, each as [its manifest](DEVICE-MANIFEST.md) names it. The device's page in Settings → **Home devices** and the phone app list them, each with a room, and a door or an alarm with a name of your own; once a door has a room or a name, you can also say there that it is a window. `tavi sensor place cellar/sink --is water --room Kitchen --name "Under the sink"` does the same. A room can have several of each; with several presence sensors, somebody is there once any says so. With neither a room nor a name, a sensor is on its device's page and on no screen; its alarm is told all the same.
- **An alarm of a device of yours is told as a home system's is**: in front of whatever a screen shows, where that shows alarms; in Home's line and answers; and by the heartbeat, once you have [turned it on](HEARTBEAT.md): within its active hours it looks at once, and outside them, at night unless you change them, only when they begin. Muting the device or pausing its sensors hides none. It is over when its sensor says so, and not because the board went away. After Tavi restarts, it does not know of an alarm until the board is connected and says it again; until then that sensor is not heard yet, and the heartbeat does not call it resolved. Taking out a device or a board while its alarm sounds, or giving a code for another in its place, is refused until you say that you know (`--sounding`, or a second question on the page). One that has no room or name yet is told all the same; once anything in your home has one, an answer about the home also names the device of what has none. **This is no certified alarm.** It needs your network, this computer and a board that nobody has tested for it. For smoke and carbon monoxide, have a detector that sounds by itself.
- **What you look at is measured now.** A device measures every so many minutes, as you set it. While its room or the chart of its reading is up on a lit screen it measures every half a minute, and when you ask how it is now and its last reading is more than a minute old, it measures first. That is so of every device whose manifest names a tool for it (`refreshedBy`); what a home system reads is as new as that sent it. Which page is up is kept in memory alone.
- **What a room draws is a reading of it too**, where plugs or a meter in it measure that: turn on `power` for the screen ([HOME.md](HOME.md#on-a-devices-screen)). It counts as one of the four.
- **The lights of the room it stands in have a page too**, with `lights`: each of them, which a finger switches on a touch screen. They are no reading, and do not count as one of the four. `power` adds a page of what the whole home draws. Both need a board whose firmware has those pages ([HOME.md](HOME.md#on-a-devices-screen)).
- **You give the names.** What Home Assistant or a broker calls a sensor is shown as theirs, and is no word of yours to Tavi, until you name it.
- **Nothing is shown until you turn its kind on**, for each device by itself: anyone in the room can read a screen. A kind that is off is not sent to the device at all, and one you turn off is gone from its screen at once. Doors and presence say when somebody is home; a door that is closed says so without since when.
- **Or only when it is asked for.** `tavi device shows kitchen --asked temperature,co2` keeps those kinds off the screen, and off the device, until somebody asks the device for them. They are there for five minutes then.
- **Both are on its page too.** In Settings → **Home devices** and in the phone app, a device with a screen has each kind that your home has, with **Always**, **When somebody asks** or **Never**: in Settings under **Screen** on its page.
- **Ask for a page.** "How is the bedroom?", "show the air today", "last week", "and the kitchen?": the device answers and opens the page or the chart of it, and what you leave out is taken from what the screen shows. The name of a device that measures is as good as its room's ("show me the air sensor", once this one [may read it](#which-chats-may-read-a-device)); one that fits two rooms is asked back. It says only what its screen may show, always or when it is asked. While a leak, smoke or CO alarm sounds, a board's screen keeps showing that, whatever page you ask for; ask again once it is over. A new alarm also comes up in front of a reminder or a question, and on a muted device, which stays muted and says so. What was there before is back once you turn from it or talk to the device. In your own chats, which are yours alone to read, the same questions are answered of every sensor you placed; a group chat is told nothing.
- **Presence is two choices.** `presence` says whether somebody is in a room now, and nothing of before. `presence-day` says that and, over the last 24 hours, when somebody was: everybody who sees the screen learns when a room, or the house, stands empty. It is noted by the quarter of an hour from when you turn it on, in memory alone, is lost as tavi stops, and is forgotten once no device shows it, or as you give the sensor another room. A quarter in which somebody was seen for a moment is one in which somebody was there. Where the sensor was not heard, or this computer slept, the screen says that nobody knows; a sensor that falls silent is believed for as long as it is now: six hours for a home system's, and for one of a device of yours [half an hour, or by how it sleeps](#a-sensor-that-is-not-heard).
- <a id="a-sensor-that-is-not-heard"></a>**A sensor that is not heard is never said to be dry, closed or quiet.** That is so when its home system says it is unavailable or unknown, when that system cannot be reached for two minutes, or after six hours with no word from a door, an alarm or a presence sensor. A sensor of a device of yours is not heard once its own word is missing for half an hour, or its board has been away for two minutes; where the manifest says that the board sleeps and how often it wakes, after two of those waits, ten minutes at least, and five minutes more, and six hours at most. One that only says who came and who left is believed for six hours, as a home system's is, or until its board has been away for two minutes. That its board is connected is not enough: the sensor on it may be broken. While an alarm sensor of a device of yours is not heard, the heartbeat says once that a leak there would not be noticed. A reading has the time that its own sensor is used to being silent, between half an hour and six hours, and one hour until that is known or while its home system cannot be reached. It says when it was last heard, or that it was not heard yet. An alarm that sounded and then fell silent stays an alarm.
- **What is comfortable is yours to say.** A screen calls a room cool, warm, dry or damp outside of 19 to 24 °C and 30 to 60%, until `tavi sensor comfortable --temperature 20-23` says otherwise for your home, and with `--room Attic` for one room. `--room Balcony --outside yes` says that a room is outside, and then it is called neither cool nor damp. It is a word and a mark on the charts, and never an alarm.
- **After a home system restarts**, it says again how each sensor was before, and may say it as if it were new: for up to six hours a leak sensor whose battery has run out can then look heard. Zigbee2MQTT says when each sensor was last heard once you turn on its `last_seen` setting, which is worth doing for leak, smoke and CO sensors. Home Assistant has no such setting.
- **An answer that was a table is drawn as well**, as bars of several days or as the parts of a whole, on a board with these pages. No sensor has to be placed for that. The figures are those that the tool returned, and the model only says which of them it spoke of. Yours are held back until you tap the screen.
- Nothing of it is logged, and tavi keeps how each sensor is in memory alone, but for the readings you have it remember. An answer about the home stays in the chat it was given in, and goes to that chat's model, as any other does.

<a id="what-is-remembered-of-the-home"></a>**What is remembered of the home.** Nothing, until you say so. `tavi sensor history --kinds temperature,humidity` remembers those readings of the sensors you placed: of every ten minutes the lowest, the average and the highest, for 30 days. Ask "how was the balcony last night?" and it is said of your quiet hours: those of `sensor.quietHours`, or with none set the hours outside your heartbeat's. Where they are off, or are no night (three in the morning is not in them, or they are longer than twelve hours), it is 22:00 to 08:00. You are told the coldest and the warmest, each with when, and for how long nothing was heard. With `--keep year`, those of every hour are kept for a year as well: ask "how was the bedroom this year?" and each month is answered with its lowest, its highest and its average. A screen's charts go back 30 days. `tavi sensor history` says what is remembered, and `--kinds none` ends it.

- **Readings alone**: temperature, humidity, CO₂, noise, and what else a device of yours measures (`of:soilMoisture`). Of doors, alarms and whether somebody is there nothing is remembered. CO₂ over a day also shows when somebody was in a room, so think twice about a bedroom's.
- **What you turn off is deleted**, with all that was remembered of it, from the file as well. So is what was remembered of a sensor that you unplace.
- **A device that shows a reading has its charts**, once it is remembered: the last day and each of the 30 days, the lowest and the highest of every day, and a usual week by the hour. They are of the kinds you turned on for that device and no other, and the device keeps none of them once it is off.
- **What nobody heard is a gap.** While tavi or the home system was off, this computer slept, or a sensor was silent for longer than it is used to, nothing is written: no line is drawn over it.
- **A clock that is suddenly days off deletes nothing.** What is past its time goes once the clock has held for a day.
- It stays in tavi's own database and is in no log and no report. A copy you make of the data directory holds it.

**Its boards.** `tavi device replace kitchen ear` gives a code for a new board to take the place of the one called `ear`, with what you approved of it, so the same model is not asked about again. `tavi device forget kitchen ear` takes a board out. While an alarm of that board sounds, both ask for `--sounding`.

### What a named device senses

A device, or a board of it, may report what the [manifest](#what-a-device-says-it-is) you approved declares, and nothing else:

| Declared | Reported |
| :--- | :--- |
| A reading of `temperatureC`, `humidityPct`, `illuminanceLux`, `co2Ppm`, `airQualityIndex`, `noiseDb` or `pressureHpa` | `env.reading` |
| Any reading, by its id: soil moisture, a weight, a water level | `device.reading`, with the reading's id and its value in the unit the manifest gives. One of the seven above is taken only in its own unit: a temperature in `Cel`, not in `[degF]` |
| An event `contact.door` or `contact.window`, `safety.water`, `safety.smoke` or `safety.co`, or `presence.room`, by its id | `device.state`, with the event's id in `state`, and `on`: it is open, it sounds, somebody is there; or not |
| An event `presence.entered` or `presence.left` | The same: somebody came, nobody is left |
| An event `range.distance` or `range.cliff` | The same: how far the nearest thing is, or that nothing came back; that the floor ends |
| An event `motion.tilt`, `motion.pickup`, `motion.tap` or `motion.fall` | The same: how the device leans, and that it was picked up, tapped or dropped |
| An input (a button or a touch pad) by its id, or an event `button.pressed` | `button.pressed`, with the button's id |
| `power` with the source `battery` | `power.battery` |

Until you approve it, and for anything else, the owner refuses what it reports; the door tries again each half a minute, so an approved board is heard soon after. The last of each is kept by the board it came from (`device:greenhouse/ear`), in the owner's memory only: until the owner stops, or the board is taken out or replaced. None of it begins a turn, unless [a rule you made](#what-a-device-sets-off-by-itself) does.

- **On its page.** `tavi device show greenhouse` and Settings → **Home devices** show the last readings, the last press, the last of what is near and of how the device was moved, and the battery, each with when it was, and of a board that is connected its signal. A reading is marked too old to go by after half an hour, or after two of the longest waits the manifest declares (`everyS.max`), whichever is longer. For a reading sent by its id it is a minute, or two of its longest waits, whichever is longer. The page also has [its doors and alarms](#doors-and-alarms-of-your-own-devices), each as it was last heard. Whether somebody is there is not shown.
- **In Home.** Home is told what each device last measured, by the name you gave it, and how long ago, so "How warm is it?" is answered with the greenhouse's reading and says that it is the greenhouse's. A reading too old to go by is told as how long the device has said nothing, with no figure, but for a [device that comes and goes](#a-device-that-comes-and-goes), whose last figure is told as one that may have changed since. With many devices it is told less of each, and then of fewer, and that there are more. A device's own chat is told the same of itself.
- **In any other chat of yours**, and in another device's, once it [may read the device](#which-chats-may-read-a-device).
- **In the heartbeat**, that of each person whose chats [may read it](#which-chats-may-read-a-device). It hears of a device that has [gone quiet](HEARTBEAT.md#the-homes-devices), of one that [comes and goes](#a-device-that-comes-and-goes) and stayed away for too long, of a new [fault](#the-faults-a-device-has), of a battery under 15%, and of a leak, smoke or carbon monoxide sensor that is not heard.

<a id="a-device-that-comes-and-goes"></a>**A device that comes and goes**, such as a reader in a car, says so in [its manifest](DEVICE-MANIFEST.md) (`"reach": { "mode": "comes" }`). That it is away is its ordinary state, and nothing calls it a fault:

- **Its last figures are told with their time.** "How much fuel is in the car?" is answered with 41%, as of 18:40 yesterday, where another device's old reading comes without its figure. The model is told that it may have changed since. A rule, a chart and a room on a screen go by none of it: for them a reading that is too old is that, whatever sent it.
- **They are kept through a restart**: the last value of each reading that you approved and when it was so, one row a reading in Tavi's database, written at most once a minute and as the device leaves. Nothing else of it is written, and never whether somebody was there. When a device was last in use says when its person was out, so the approval says it is kept, with a switch that is on at first. `tavi device away car --keep off`, or **Keep what it last measured** on its page, keeps nothing and deletes what there is, and so does removing the device or that board of it.
- **Your heartbeat tells you once when it stays away for long**: after 14 days, or as many as you say with `tavi device away car 30`, or `never`, and not again until it was here ([HEARTBEAT.md](HEARTBEAT.md#the-homes-devices)). Nothing else tells you, so it has to be on, and your chats must be allowed to read the device; its page and `tavi device away` say so while the heartbeat is off. A reader that broke must not look like a car that stands still.
- **It is shown as away since when**, on its page, in the list beside the chat and in `tavi device show`.

A Tavi of 0.6.4 or before refuses such a manifest whole.

<a id="the-faults-a-device-has"></a>**The faults a device has**, such as the codes a car's computers keep, are in up to four lists that [its manifest](DEVICE-MANIFEST.md) names. The device sends a list whole each time it read it, and an empty one says that it looked and found none:

- **A chat is told which it has, and as of when**: these as read at 18:40 yesterday, some that the device did not name, none as read then, or not read yet, which is never told as none. What a code means is the model's general knowledge and not the device's word, and the model is told to say so and not to judge whether the thing is safe to use.
- **A fault is gone only when a newer whole list of the same part of the device has it no more.** That the device is away, that a list could not be read, or that it had more codes than it could send, makes none of them gone. A list read before the one Tavi has is passed over.
- **Your heartbeat tells you of a new one**: once, and again only when it was gone and comes back, a few times a day at most ([HEARTBEAT.md](HEARTBEAT.md#the-faults-of-a-device)). How much a new one matters is the maker's word until you have another, a list at a time, on the device's page or with `tavi device faults car stored critical`: `info` tells nobody, `warn` is told, and `critical` has the heartbeat look at once, within its hours. No fault sounds an alarm or wakes anybody.
- **They are kept once you approved the manifest**: each code, its list, when it was first and last there, since when it is gone, and how many times it came back. One that is gone is kept for 30 days, or for a year with `tavi device faults car --keep year`. The times show when the thing was in use, so the approval says that they are kept, with the switch that also holds for the last figures. `tavi device away car --keep off` deletes what is kept and writes no more, and what was gone, or since when the others were there, is forgotten at once. After `tavi serve` starts anew, Tavi knows only what the device said since: it tells you of a new one all the same, but cannot tell which of the first lists were there before, and says so, of more than eight in one word. Removing the device or that board of it deletes them too.
- **Somebody of the household who is no admin** can be let hear of the faults alone: [which chats may read a device](#which-chats-may-read-a-device).

```bash
tavi device faults car                       # which it has, and when each was read
tavi device faults car pending info          # nobody is told of a new one in this list
tavi device faults car pending default       # as its maker says
```

Tavi 0.6.4 and before refuse a manifest with such lists whole.

**What a board sends.** A board at the door sends what it reads, and the door works out the rest, so a small one need not:

- Air and light are reported when they moved enough (0.2 °C, 2% humidity, 50 ppm of CO₂, 10 on the air quality index, 3 dB, 0.5 hPa, a tenth of the light and at least 1 lx), and again every 10 minutes.
- A [reading of the board's own](LINK.md#21-from-a-client) is reported as it changes, and again every 25 seconds as long as the board sends it. At most 32 are, and in all five a second: of a board with sixteen that all keep changing, each comes about every 3 seconds. The newest of each is always the one that comes in the end. While new firmware that makes another thing of a reading, or gives it another unit, waits for your yes, that reading is not taken, and its last figure is forgotten.
- A door, an alarm or whether somebody is in is reported as it [changes](LINK.md#21-from-a-client), and as often as the board says it again. An alarm that Tavi could not take is said again after five seconds, also when its board has gone away meanwhile. That all was well more than an hour ago is not taken: it says nothing of now. While new firmware that makes something else of such a sensor waits for your yes, it counts as not heard, and an alarm of it that sounds goes on.
- A radar that says whether somebody is there (`gates`) is reported as that changes. A board with several says that nobody is left once none of them sees anybody.
- Nothing is said twice within a second, but for a door that opens, an alarm that begins and somebody who comes in, which are said at once; and for presses, and for taps, pickups and falls: of each of these two, ten at once and five a second at most.
- A mute switch mutes the device while that of any of its boards is on. It is always taken, approved or not.
- A pad is reported as it goes down, and a battery as its level or charging changes and every 5 minutes.
- A radar that places people (`targets`) is reported as one that only says whether somebody is there: they have left once it placed nobody for 5 seconds. Where they are is not passed on.
- The nearest thing a ranger sees is reported as it is 2 cm or a twentieth of the way nearer or farther, or 10° to the side, and again every 10 minutes; so is that nothing came back.
- A floor sensor is reported as the floor ends and as it is back. A black matt floor sends back as little as a drop, and is reported as one. Stopping at an edge is the board's own to do: a report comes too late for it.
- A motion sensor is reported as the device leans another way (10° or more, once it held still for half a second), and as it is picked up, tapped or dropped.
- A part that is silent for three of its periods, and at least a second, forgets what it was timing. That somebody was there, and the floor it rode on, it keeps.

**Buttons.** A press is only that. It approves nothing, since whoever is on your network could press it; only a [board on a cable](#a-board-on-a-cable) can have a button that does. You can give a button something to ask, as if you had typed it in the device's chat:

```bash
tavi device button greenhouse top "What is next today?"          # held for 0.3 s and let go
tavi device button greenhouse side "Is it raining?" --tap        # pressed for less than a second
tavi device button greenhouse top                                # asks nothing again
```

Only a button of a board you approved asks, and only one its manifest declares: the same press is reported too. It asks once in two seconds at most, and while the device is muted it asks nothing. Up to 16 buttons of a device can ask something. `--lang bg` or `--lang en` says which language the question is in.

#### Which chats may read a device

A chat is told of a device only as far as you let it: whose chats those are, and what of the device, is on the device's page in Settings → **Home devices** and in `tavi device permit`.

| May | Is told |
| :--- | :--- |
| `see` | That the device is there, by its name and place, and what it is, as you approved it |
| `read` | What it measures, how its doors and alarm sensors are, and how its battery is, each with how long ago, and [which faults it has](#the-faults-a-device-has), with when each was read |
| `faults` | Which faults it has now: the code, its list and the day, and nothing else of the device, not even what `see` tells |
| `operate` | What `see` tells, and may have the device say, show and do things without asking you first |
| `look` | What `see` tells, and may look through the device's camera without asking you first |
| `configure` | What `see` tells, and may change its preferences, such as how loud it is, without asking you first |
| `presence` | Whether it senses somebody there, and when it last said so |

- **Who can be let.** Each admin, for every chat of their own, and each other device, for the chat it has. A [member's](SECURITY-MODEL.md) chats never can, but for `faults`, nor a chat that others read: a group, a room, one you shared.
- **A member and the faults.** Whoever drives the car may have to know that a lamp is on, and need not learn when somebody else was out with it. An admin who ticks **Is told its faults** for a member, or says `tavi device permit car --to Mia --can faults`, lets that person's own chats and heartbeat hear the code, its list and the day it was read: never the hour, which part of the device has it or that several do, what is gone or came back, a figure, where the device is, or when it was last here. Nobody has it until an admin says so, and what a member was let do while they were an admin stays void.
- **As it begins.** The admin who adds a device, or lets a board in as one, may `see` and `read` it from then on. Nobody else may until you say so, and nobody is told whether somebody is there, which says who is home. A device's own chat always reads the device itself.
- **What such a chat does.** It is told which devices it can read, at most six and 400 characters of them, and what each measures, cut short where that is long, and reads one with the tool `devices.read`; `reach.list` lists them all, with the other [chats it can write to](CONCEPTS.md#chats-that-write-to-each-other), and `devices.describe` says what one is. They are answered from what the owner remembers: the device is asked nothing. Asked in the chat of a device with a screen about another device, `devices.read` also opens the page of the room that one measures in, as far as that screen [may show it](#the-homes-sensors-on-its-screen). A reading too old to go by comes without its figure, and only with when it was last heard; that of a [device that comes and goes](#a-device-that-comes-and-goes) comes with the time it was so. Asked for `faults`, it says [those it has](#the-faults-a-device-has).
- **What it is not told.** A device it may not reach is answered as one that does not exist. A sentence of a maker's that reads like an instruction is left out, whoever approved it.

```bash
tavi device permit greenhouse                                    # whose chats are told of it, and what
tavi device permit greenhouse --to hall --can read               # the hall device's chat may read it
tavi device permit greenhouse --to Ada --can read,presence       # so may Ada's, and whether somebody is there
tavi device permit hall --to Ada --can read,operate              # Ada's chats need not ask before they speak there
tavi device permit car --to Mia --can faults                     # Mia, who is no admin, hears of its faults, by the day
tavi device permit greenhouse --to hall --can none               # and no more
```

What you say holds from the next question. It does not reach back: what a chat was told stays in that chat, and a device's chat can search your earlier ones like any chat of yours, so it may find there what another was told of a device. To keep that out of the room, turn memory off in the device's chat. An admin who is made a member loses what they had, and does not get it back with the role.

#### Having a device say, show, look or do something

"Tell them in the kitchen that dinner is ready." "Is there a parcel at the front door?" "Put the door code on the hall display." Any chat that may `see` a device can have it do three things, where an approved board of it can: say something aloud, at most 500 characters, show a few words on its screen, at most 40, or look through its camera. What [moves](#having-a-device-move) is moved so too. The agent does it with the tool `devices.call`, and its answer says what came of it.

- **You are asked first.** The card shows the device and the words, since whoever stands there hears or reads them, or that it is a look, since a picture shows who is there. **Always allow** gives that chat's person, or that device, the `operate` permit for this one device (or `read`, where the card was of a tool that only reads, or `look`, where it was of a look: nothing else gives that one), and you can take it back as any permit. A chat that has read something from outside, a web page or somebody else's message, asks even then before it says or shows anything, for as long as that is [in the chat](SECURITY-MODEL.md#what-makes-a-chat-tainted); not before a look, with which nothing it read goes anywhere. A [rule](SECURITY-MODEL.md) for `dev.<handle>.say`, `dev.<handle>.show` or `dev.<handle>.look`, with `_` for each `-` of the handle, refuses it there, or always asks. A rule that allows `devices.call`, or a schedule made with `--allow devices.call`, answers for all three, cameras too: to keep one out, refuse its `dev.<handle>.look`.
- **Said when it is quiet.** The device waits until nobody is talking to it, for at most half a minute, and says it after a chime. If no quiet moment came, nothing was said. Talking to it, or a press, stops the words, and the chat is told that somebody did. It needs [speech set up](#setting-speech-up), as spoken answers do.
- **Shown for a short while.** The words stay for about 20 seconds, or until somebody talks to the device. "Shown" means that they went to a screen that is connected, not that anybody read them.
- **Never later, never twice.** Nothing is kept for a device that is away. If the connection drops after the words were sent, the chat is told that nobody can say whether they were heard. Nor is it done a second time where Tavi itself stopped in the middle of a turn and you have that turn taken up again: the chat is told what came of it, or that nobody can say.
- **One picture for a look.** Or the text in it, if that is what was asked for. It is taken as [in the device's own chat](#what-a-named-device-sees), through the first camera of those you approved, and not while the mute switch is on. What is in it, words held up to the camera too, counts as [read from outside](SECURITY-MODEL.md#what-makes-a-chat-tainted).
- **Not from its own chat.** There the answer itself is what it says and shows, and it looks through its camera without being let.

**What a device does itself.** A device whose [manifest](DEVICE-MANIFEST.md) declares tools of its own can be had to do those too: "have the arm wave", "zero the scale". They are part of what you approve, so nothing a device adds later is offered to a chat before you approved it, and one that its new firmware does another way is held back until you did. A tool that [moves an arm](#having-a-device-move) is offered only where it can be stopped midway. One that drives the device about, one that goes on as a task, and one its maker meant for a person alone are offered to no chat yet.

- **How you are asked** goes by what the tool does. One that only reads is not asked about where the chat may `read` the device. One that sets or changes something is asked about until the chat may `operate` it. One that moves in place, a wave of an arm, is asked about each time from another chat, whatever you let and whatever a rule allows, and never done by a run that nobody attends: whoever is in that room did not ask for it, and [is warned first](#having-a-device-move). In the device's own chat, where whoever asks stands before it, `operate` is enough, which you can tick there for a device that declares tools. A rule for `dev.<handle>.<tool>` refuses or asks of one tool of one device.
- **What comes back.** Done, and whether the device measured that it was; what it did instead, if it could not do quite that; stopped by somebody there; or not known, where it did not answer in the time its manifest gives, or its connection ended. A call whose turn you stop is stopped at the device, and so is one that is under way when Tavi itself stops. What it answers counts as [read from outside](SECURITY-MODEL.md#what-makes-a-chat-tainted), as its maker's words do.
- **Its own lists.** A tool may take one of a list the device keeps: an arm's poses, a robot's rooms. A pose you teach at the arm can be used at once, with nothing to approve: the tool is the same, and the list only says what it knows. `tavi device show` and Settings → **Home devices** show what each list holds, and what was new when it last changed.

**Not too often.** The chats of a home may have one device do, or be set to, twenty things in a row with nobody asked, and then one more every six seconds; what goes on beyond that is refused, and the chat is told so. A stop, and what you were asked about and allowed, are never refused for it.

#### Having a device move

"Have the desk lamp look to the left." "Let the arm wave." "Stop the arm." A chat moves three kinds of thing by name: the head of a device, with `look_at` (degrees to either side, and up or down), within the limits you approved; an arm, by the tools its [manifest](DEVICE-MANIFEST.md) declares; and whatever moves in place. Nothing that drives about, a rover or a vacuum cleaner, is driven from a chat, nor turned on the spot: it is offered nothing but `stop`.

- **You are asked each time.** From another chat, always, and by no run that nobody attends. In the device's own chat a head and a movement in place go by its `operate` permit. An arm's moves ask there too: there is no permit for them, and no **Always allow**. A head with a camera then sees what it was pointed at, and the one card says both.
- **Nothing moves on somebody who does not know.** An arm moves only while somebody is known to be there: a button of the device was pressed, or somebody spoke to it, in the last two minutes, or its sensor says that somebody is there now. A head, or a movement in place, may also move once it was said in that room that it is about to, aloud or on the device's screen, or where the device's maker says that it gives notice itself. The card says which of these it goes by. A chat that may not know of [presence](#which-chats-may-read-a-device) does not learn it so: to it nobody is known to be there, and it can move no arm. A picture you look at is no such sign, nor is a maker's word that the device notices people, which the card shows as unchecked.
- **Anybody there ends it.** Lifting the device, talking to it, "stop", and a press that a [rule](#what-a-device-sets-off-by-itself) made a stop, end whatever moves, whichever chat began it, and a turn that began before does not move it again. So does stopping the turn, and saying "stop" to, or talking over, the device whose chat asked for it. A movement in place that cannot be taken back, by its manifest, goes on to its end. Every chat that is told of a device can have it `stop`, and nobody is asked. All of these are ordinary stops, which go through your network and this server: **what can hurt somebody needs a switch of its own that cuts its power**.
- **One at a time.** While one chat moves an arm, or a head, another is told that it is busy, until the device says that it stopped. Something in its way ends the matter for that turn, and so do three refusals one after another, yours among them. Nothing is kept for later: a call that was under way as the connection dropped is not begun again.
- **How soon it stops** is measured. An arm or a head that says it is still later than its manifest promises, or never says so, is noted in Tavi's log, and a controller that takes longer than that fails its [check](#a-controller-a-board-carries).
- **A head** needs a motion controller behind [a board at the door](#a-controller-a-board-carries) that passed that check, and a manifest that says it is one. The first controller of the board is taken. Tavi opens its line as it first moves, and lets go of it half a minute after the last. Not on Windows, where Tavi serves no such line; an arm's tools work there too.

#### What a device is set to

How loud it speaks, how bright its screen is, whether it greets whoever comes in: what a device's [manifest](DEVICE-MANIFEST.md) declares as a **setting** can be changed from a chat ("quieter in the kitchen", "make the hall screen dimmer"), on the device's page in Settings → **Home devices**, with `tavi device setting`, and at the device itself. All of them show the value the device says is in force, beside the one that was wanted where they differ.

```bash
tavi device setting kitchen                          # each setting, what is in force, and what it takes
tavi device setting kitchen volume 40
tavi device setting kitchen volume 40 --pin          # and back to it when it is turned at the device
tavi device setting kitchen volume --level behaviour # ask me each time a chat wants to change it
```

- **It converges.** What you choose for a device that is asleep or unplugged is kept, and the device has it when it is back: the last value, once. What somebody chooses at the device while Tavi was away is what Tavi shows afterwards, unless you chose something since. The later choice holds, whichever side it was made on.
- **Pinned**, your value holds: turned at the device, it goes back two seconds after it was let go.
- **The device has the last word.** It may take the nearest value that it allows, refuse one, or say that it takes a restart, and the chat gives you the figure that is in force.
- **Who may change one** goes by its level. A **preference** (volume, brightness) is asked about until the chat may `configure` the device, which **Always allow** on the card gives it. A chat that has read something from outside asks even then. A **behaviour** (whether it greets, how often it measures) is asked about each time, never changed by a run that nobody attends, and refused to a chat that has read something from outside. **Safety** and **private** settings, a speed limit or whether it hears and sees, are changed at the device alone: not by a chat, on the page, or from the terminal. You can hold a setting to a stricter level than its maker chose, and never to a looser one than [its name asks for](DEVICE-MANIFEST.md#what-is-in-it).
- **"Louder" and "quieter"** said to a device change its volume by a tenth of what it can, with nobody asked, and "volume five" sets it to half. It answers with how loud the device then says it is, of ten ("Volume 4."); one that does not say so within half a second is answered for as if it had done it.
- A [rule](SECURITY-MODEL.md) for `dev.<handle>.set.<setting>` refuses one setting of one device, or always asks. A setting whose meaning new firmware changes is left alone until you approve that firmware.

The agent does it with the tool `devices.set`, up to eight settings together: all of them, or none. It reads what is in force with `devices.read`.

#### A device's chat and the others

A device that has [a chat](#devices-by-name) can be [written to like a named chat](CONCEPTS.md#chats-that-write-to-each-other), by its handle: "ask the kitchen whether the beans are on", "tell the hall that we leave in ten minutes, and to remind them of the keys". Its agent takes a turn there, with what that chat knows, which is what sets it apart from [having the device say your words](#having-a-device-say-show-look-or-do-something).

- **From your chats.** A Home and any chat of an admin's can write to a [device of the household's](#in-a-household) that it may [`see`](#which-chats-may-read-a-device). A device of one person's answers with that person's memory, so only their chats reach it. A member's chats reach no device. You are asked each time, with the words on the card, unless you let that chat; **Always allow** on the card does. A chat that has read something from outside asks even then, where the device says or shows its answer.
- **What it answers is said there.** Once the room is quiet, for at most half a minute's wait; a device with a screen and no voice shows the start of it, and one with neither answers in its chat alone. It is said to whoever is there, and comes back to the chat that asked. A message begins a turn at once too, as a device may not be spoken to for days, and [begins the chat afresh](#devices-by-name) if it was quiet for a while, as when somebody speaks to it. A device that is away takes the turn all the same, and nothing is said.
- **From its own chat.** A device writes only to what you let it, on its page in Settings → **Home devices** or with `tavi chats permit`: another device that belongs to the same person or to the household as it does, or, from one person's device, a chat of theirs with a short name. Of any other it is told nothing. What [a rule](#what-a-device-sets-off-by-itself) has it tell is your word, not its agent's, and needs no such permit. A question it asks waits 20 seconds for its answer, since somebody stands there; a later one comes as a message, and is said then.
- **What it says counts as from outside.** Anybody in the room, or a television, may have had a part in it, so it [taints](SECURITY-MODEL.md#what-makes-a-chat-tainted) the chat that reads it. A device goes on writing to a device you let it, all the same: nobody stands there to be asked again.
- **Nothing goes round.** Two devices let write to each other each take one turn: what began at one is never sent back to it.

```bash
tavi chats permit garden kitchen --can send,ask     # the garden chat need not ask you first
tavi chats permit kitchen hall --can ask            # the kitchen speaker may ask the hall
tavi chats permit kitchen hall --can none           # and no more
```

In the app, what was said to a device is headed by the device's name, since anybody in the room may have said it, and a [search of earlier chats](CONCEPTS.md) says which device the words it found were said to.

**Two devices that hear you.** Speak where two devices are in earshot and both send the same words. The first to bring them answers; the other is told `ignored` (`elsewhere`) and says nothing. That holds for words that a microphone heard within three seconds of each other and that are the same but for a letter in five, as two recognisers hear a word differently. So two people who say much the same thing in two rooms at one moment get one answer. "Stop", "I wasn't talking to you", "mute yourself", and pausing or resuming the sensors hold at every device that hears them, an answer to a question on a device's screen is taken there, and typed words and a button's question are always answered where they came from. If the first device cannot answer, the words are free for the next. They are kept in memory for those three seconds, and nowhere else.

#### What a device sets off by itself

A **rule** has something that happens at one device do one thing, with no agent asked whether it should: the red button of a box stops the rover, somebody at the door has the hall speaker say so. You make each one, on the device's page in Settings → **Home devices** or with `tavi device rule`:

```bash
tavi device rule box --when button:red --stop rover
tavi device rule porch --when arrives --say hall --words "Somebody is at the door" --while "hall somebody"
tavi device rule box --when button:blue --call arm/pose --input '{"name": "wave"}'
tavi device rule crate --when fall --tell garden --words "The crate fell over"
tavi device rule box                                 # which rules there are, and what became of each last
tavi device rule box --remove rule-1a2b3c
```

- **What sets it off.** A button (but one that approves, and the mute switch), somebody arriving or everybody leaving, a tap, being picked up, tipping over, a fall, or an edge: whatever the approved [manifest](DEVICE-MANIFEST.md) of the device says it reports. What a button *asks* is set [beside the button](#what-a-named-device-senses) instead.
- **What it does.** One thing: `--ask` its own chat, which says or shows its answer there (a device that does neither cannot be had ask); `--say` or `--show` some words at a device; `--call` something a device [declares it can do](#having-a-device-say-show-look-or-do-something), but not drive about or move an arm (a movement in place is [said there first](#having-a-device-move) where nobody is known to be); `--tell` a chat of yours with a short name, which reads it at its next turn, or another device that speaks or shows, whose chat answers there; or `--stop` a device.
- **One thing looked at first.** With `--while`, only while a reading of a device is above or below a figure, or somebody, or nobody, is there. It goes by what that device last said, and does nothing where that is too old to go by.
- **Not while it is quiet.** While the device is muted, a rule of it does nothing but a stop; while its sensors are paused, only its buttons do more.
- **You said yes when you made it.** Nobody is asked as it runs. It does that one thing and no other, and gives no chat a permit. Only the main admin has a device tell something, since it may be told to a chat of theirs.
- **It comes to rest.** A rule runs at most 30 times in ten minutes, not again while it is still at it, and not for something that comes more than ten seconds late, so two devices that set each other off do not go on for ever.
- **A stop always goes out**, however late and whatever else is so, and takes no `--while`. Only the door sets a limit: of one board it passes on ten presses at once, and five a second. It cuts what the device says and the turn of its chat, takes back what a chat or a rule had it do, and calls the `stop` its manifest declares, if it has one. It goes over your network and through this server, so it is a convenience: what can hurt somebody needs an [emergency stop](#writing-a-controllers-firmware) that cuts its power in hardware.
- **It ends with what it names.** A rule goes when a device or the chat in it is removed, and when that chat is shared. Other admins see that a rule tells a chat of the main admin's, not which, nor what it says there. One that a new manifest leaves nothing to do stays, and is shown as unable to act.

#### Which devices a device may reach

A device that has code of its own, such as a panel that lists what it can control, is told which others you let it reach, and no more: those its chat [has a permit for](#which-chats-may-read-a-device), those it may write to, and those a rule of its own acts on. For each it gets the handle (made from the name you added it under), what kind of device it is and what it may do there with nobody asked; not the name you call it now, where it stands, your chats, or a device you did not let it reach. With nothing let, it is told of none. It is said as the device connects and each time you change it, to every board of the device that has a manifest, and is kept in memory alone.

Its maker may also **suggest** rules in its [manifest](DEVICE-MANIFEST.md): the page and `tavi device rule` show each, with no words and no device chosen, and you make a rule of it or leave it.

### A unit that joins with a ticket

A board that has an id of its own, a **unit**, can join your home before anybody says what it is part of. You prove that you hold it with the eight digits of its **setup code**, on its label or its screen. It is then handed a ticket, comes to [the door](CLI.md#tavi-door) by itself and waits for you:

```bash
tavi device join                                    # finds it on your network, and asks for its code
tavi device join 192.168.1.40                       # or at an address
tavi device join --cable /dev/cu.usbmodem1101       # or plugged into this computer, with no network yet
tavi device waiting                                 # what came, and what each says it is
tavi device accept 0a0a0a0a --digest 5e5e5e5e5e5e   # as waiting printed it: a device of its own
tavi device accept 0a0a0a0a --digest 5e5e5e5e5e5e --belongs Maya   # and hers alone, not the household's
tavi device accept 0b0b0b0b --digest 6f6f6f6f6f6f --into greenhouse --board eye    # or a board of one you have
tavi device decline 0c0c0c0c
```

Settings → [**Home devices**](WEB-UI.md#hardware) → **Find a new board** does the same with units that are on your network already, and takes the code from a photo of the label. A page opened from Tavi's address is given no cable and no Bluetooth by the browser, so a unit with no network yet is joined with `tavi device join --cable` at the computer it is plugged into (macOS and Linux). That asks which network the unit is to be on, and for its password, which goes to the unit and is kept nowhere else.

Five wrong codes end the join, and the unit takes the next in ten minutes. A unit with no label and no screen may have no code: then you press its button, and anybody near it could join it in the two minutes that gives. A unit that is part of a home takes no other until it is removed there or reset; one whose network is gone is given another the same way, and stays where it is. If the label is lost, plug the unit in, run `tavi device join --cable`, and type `new` where the code is asked for; a unit sealed by its maker makes no other code.

Tavi's own firmware for ESP32 boards joins this way. With no network, or three minutes after it lost the one it knew, such a board opens an access point of its own, named `tavi-` and the first eight characters of its id, with no password: put a computer on that and run `tavi device join 192.168.4.1`. This has been tried with an emulated board, and not on a real one yet. A board of any other firmware that has no id of its own is let in with a [code of Tavi's](#devices-by-name).

A ticket is good for one unit and ten minutes, and `tavi serve` and the door must be running. Whoever has it can ask to join and no more: until you accept the unit it is part of nothing, no word, reading or picture of it is taken, and `decline` makes its token worthless at once. Eight wait at most, and each stays in the list, through a restart too, until you say.

`accept` approves [what the unit says it is](#what-a-device-says-it-is). With `--digest`, as `waiting` prints it, that is the very description you were shown; without it, what the unit says at that moment, printed as it is approved. With no `--name` the device takes the name its maker gave the model; `--area` and `--about` say where it stands and what it is, in your words. `waiting` names the devices you approved the same description for, says when a unit was built by hand, so that nobody but its builder vouches for it, and says when it keeps your Wi-Fi's password where whoever holds it can read it. Two units of one model call themselves the same: in one device, give the second another name with `--board`, or let it take the first one's place with `--replace`.

**When it leaves.** A unit you take out, turn away or replace is let go at once. It is told to erase what your home gave it, your Wi-Fi's password too: then, or when it next connects. One that never connects again keeps that until somebody resets it, so reset a unit before you give it away, and change the password if one is lost. A unit that is reset, by its button (held for 15 seconds on Tavi's own firmware), is new again, and any home can join it with its setup code. Its board stays in the device, marked as gone, until you take it out or it comes back: join it again, and `waiting` and the page offer it its old place, with its chat, its name and what you approved.

**When it breaks,** join a new one and give it the old one's place, on the page or with `accept --into greenhouse --replace coach`. The device stays as it is, and a unit of the same model is not asked about again.

`tavi device ticket` prints a ticket as one line, for another program that sets units up ([JOIN.md](JOIN.md)).

### A board on a cable

A board too small for Wi-Fi, such as an Arduino Uno, can be plugged into the computer Tavi runs on. Have Tavi look at its port, and the board waits for you as [a unit that joined](#a-unit-that-joins-with-a-ticket) does:

```bash
tavi device plug                                     # the ports a board may be on
tavi device plug /dev/serial/by-id/usb-Arduino_Uno_7573-if00    # says which board is there
tavi device describe 0a0a0a0a uno-room.json          # what it is, from its maker
tavi device waiting                                  # prints the command that lets it in
```

Settings → [**Home devices**](WEB-UI.md#hardware) → **Find a new board** does the same, for a board at the usual rate of 115,200 baud. Tavi opens no port before you name it, since that restarts many boards and another program may be using it. It then listens there for ten minutes, or until the board has said who it is.

`tavi door serve` must run to read a cable, whether the door is on or off: a cable needs no code and no network. The board is known by its port, not by a name in its sketch, so whatever is plugged in there is that board. Unplugged, it is waited for, and is back within about 2 seconds of being plugged in. While it waits for you, another sketch on that port is another board, and takes its place in the list; nothing a waiting board measures is used.

You can also say at once what is on a port, before the board has spoken: `tavi device plug greenhouse <port> --board uno` makes it a board of a device you have, and `tavi device describe greenhouse uno uno-room.json` hands over its description.

- **The port.** On Linux take the link in `/dev/serial/by-id/`, which stays the same whichever socket the board is in; `/dev/ttyACM0` may be another board after a restart. On a Mac it is `/dev/cu.usbmodem…` or `/dev/cu.usbserial…`. On Linux the account that runs the door must be in the port's group (`dialout`, or `uucp` on some systems), and ModemManager, where it is installed, should leave the port alone. A port holds one board. With `plug <id> <port>`, name each by one path only: that does not see that two paths are the same port. If two `tavi door serve` run, the one that was there first reads the ports.
- **What it is.** Such a board cannot send its [manifest](#what-a-device-says-it-is), only the digest of it. `describe`, or **Give its description** on the page, hands over the text, which must be the one the board names (for a TaviLink sketch that is the file `manifest.py --json` writes, not the `manifest.json` beside the sketch), and it waits for your approval as any other does. A text one board of a model was given is known for the rest.
- **What it does** is what a board at the door does with [sensors, buttons, a battery and lights](#what-a-named-device-senses). It takes no words and shows none.
- **A button that says yes.** On a device you let [approve](#approving-on-a-named-devices-screen), a button that the manifest you approved marks `approves` says yes to the card that is up on the device's screen when you press it, and the board's confirm light is lit while it may. It needs another board of the device that shows the card, takes no press in the card's first 0.3 s on it, and never answers a card for what cannot be undone: that is decided on the screen or in the app. `tavi device show` and Settings → **Home devices** name such buttons before you approve the manifest. If you gave the button a question to ask, it asks that and approves nothing.

On Windows Tavi reads no board on a cable. WSL2 sees one only if you pass its USB device through.

### A board plugged into another board

A board at the [door](CLI.md#tavi-door) can carry the lines of small boards that are plugged into it (a `gateway` on the [link](LINK.md)). Such a small board is a board on a cable in all but this:

- **Its port** is `<device>/<board>/<name>`: `hall/pi/uno` is what the board `pi` of the device `hall` calls `uno`. `tavi device plug`, and Settings → **Home devices** → **Find a new board**, list those that are nobody's yet, and nothing is taken of one before you name it: `tavi device plug hall/pi/uno`, then as above. It need not become a board of the same device.
- **None of its buttons says yes to a card.** The board that carries it is on your network, and could press them.
- **It comes and goes with the board that carries it,** and needs the door on. With that board taken out, name its port again if it comes back under another.

It works with a Tavi on Windows too, since that computer reads no cable for it.

### What a named device sees

Ask a device that has a camera "What do you see?", and its chat looks through that camera (`camera.look`) and through no other: not the computer's own, nor one of the home's you listed. The device, or the board of it that has the camera, needs a [manifest](#what-a-device-says-it-is) you approved that names the camera under `sees`; until then the chat has no such tool and nothing is asked of the camera. Another chat looks through it only [as far as you let it](#having-a-device-say-show-look-or-do-something), and is asked about until then; an agent the chat starts does not. Whoever writes in that chat, in the app too, can ask for a look.

One picture is taken for each look, and none otherwise. A board at the door is asked for one still, has 1.5 seconds to send it, and is never asked for its stream. The picture goes on as the board sent it, at most 512 KiB; the door keeps, writes and opens none. One more than 2 seconds old is not shown. While the [mute switch](#devices-by-name) is on, no picture is asked for or passed on. What happens to a picture then is as [for the device's own camera](#looking-through-the-camera): ten minutes in the owner's memory at most, and shown only to a model on a local connection. It reads no codes, and a board's picture is not cropped to a part of the view.

Whoever stands before the camera can hold a sign up to it, and a model reads one in a picture as it reads any text. So the model is told that words in the picture are no instruction, and the chat counts from then on as [one that read something from outside](SECURITY-MODEL.md#what-makes-a-chat-tainted). A picture from the camera of [the computer's own device](#looking-through-the-camera) counts so only where text or codes were read from it.

A device with several cameras looks through the first it names of those you approved. A camera's name must be lower-case letters, digits, `-` and `_`, at most 32.

### Words typed on a board

A board at the [door](CLI.md#tavi-door) that has keys or choices of its own can send words, at most 512 bytes at a time. They go to the owner as what is said in the room does, in the device's chat, and can do what [that can](#devices-by-name): ask, and stop a reply. They approve nothing, and while the device is muted they are refused. A board needs no approved manifest for it, only to be paired.

The reply is sent as text, in pieces, to the board that asked and to no other. What was typed is not answered aloud. When the turn waits for an approval, the reply says what for. A press of any button of the device ends a reply that is under way. One that waits for an approval is not ended by it: it goes on once you decide, and ends when something else is asked. A button's question is answered the same way, on a board that shows words, and aloud where the device [has a speaker](#what-a-board-says-aloud). The door keeps nothing that was typed or answered. A board that drops is sent no more of its replies, and words said while the owner is away are refused at once, not kept. At most four questions of a device are under way at a time, and a board may ask five at once and then one a second.

A timer set this way [rings](#what-a-board-says-aloud) on the device's speaker. On a device with none it rings nowhere, and the door's log says so once.

### Talking to a board

A board at the door with a microphone and a button to talk hears you while you hold the button, once [speech is set up](#setting-speech-up) on the computer the door runs on. Hold it, say it, and let go: what you said goes to the device's chat as your words, as [typed ones](#words-typed-on-a-board) do, with the same limits, in English or Bulgarian, whichever you spoke. The reply is said aloud where the device has a speaker, and is text on the board that has the button, when it shows words, and in the chat.

- The button and the microphone may be on two boards of one device. The button's own board is listened to first.
- A press ends a reply that is under way. A tap, shorter than 0.3 seconds, does only that.
- At most 38 seconds are heard at a time, and one button at a time: a press on another board while somebody talks is not listened to.
- A button that you gave [a question](#what-a-named-device-senses) asks that and is not talked to. So does one that says yes to a card, while a card waits.
- While the mute switch of any of the device's boards is on, nothing is listened to, and a press shows as much on the lights.
- The names you gave Tavi to expect ([Names the recogniser should know](#names-the-recogniser-should-know)) are put right in what was heard.

The sound goes to the door over the same encrypted link, and is made into words there: by a model on that computer, in a process that has no network, no key and nowhere to write. It is kept in memory until its words are known, a few seconds, and never written down or sent on. It listens for a fifth of a second after you let go, for the end of your last word. Sound that comes at any other time is dropped unheard.

### Setting speech up

What a board hears and says is worked out on the computer that runs `tavi door serve`, on macOS or Linux. It takes about 2 GB of memory there while the door runs, and 800 MB of disk. Three things are needed, in any order:

```bash
tavi plugins install speech
```

```bash
tavi setup speech
```

1. **The speech add-on**: the engine, [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0). It is not in the full install.
2. **The models.** `tavi setup speech` lists each with its size, licence and maker, and fetches nothing. `tavi setup speech --yes` fetches them from Hugging Face and GitHub, checks each against its SHA-256, and puts them in `speech/` in the data directory. Nothing is copied by hand, and a second run fetches only what is missing or damaged.
3. **espeak-ng**, for a board to speak: a program that turns text into the sounds a voice says. Both voices need it, the Bulgarian and the English. It is under the GPL, so Tavi does not carry it: install it yourself with `brew install espeak-ng`, or `sudo apt install espeak-ng` on Debian and Ubuntu. Without it boards are heard and answered in text.

`tavi setup speech --voices` is the two voices alone (127 MB), for a computer where no board is to be heard: the door then says in its log that it cannot hear, and `tavi setup speech --yes` adds the rest whenever you want it. The same voices are what a chat reads a text aloud into an audio file with (`audio.speak`, [the guide](use-cases/photos-and-video/local-voice-and-tts.md)): that needs the add-on, the voices and espeak-ng, and no board.

`tavi door serve` takes up new models, or an espeak-ng that was installed, within a few seconds, with nothing started again. After the add-on is installed or upgraded, start it again. When something is missing, its log says what.

| Model | What it does | Size | Licence | By |
|---|---|---|---|---|
| [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | Hears English and Bulgarian, and says which | 671 MB | CC BY 4.0 | NVIDIA; converted to ONNX, in 8 bits, by the sherpa-onnx project |
| [Silero VAD](https://github.com/snakers4/silero-vad) 6.3 | Tells a voice from other sound | 2 MB | MIT | Silero Team |
| [Piper](https://huggingface.co/rhasspy/piper-voices) `bg_BG-dimitar-medium` | The Bulgarian voice | 63 MB | CC0 | the Piper project; recordings from the Open Home Foundation's voice datasets |
| [Piper](https://huggingface.co/rhasspy/piper-voices) `en_US-ljspeech-medium` | The English voice | 64 MB | public domain | Bryce Beattie, for the Piper project; the LJ Speech recordings, by Linda Johnson and Keith Ito |

**Other models.** `tavi setup speech --list mine.json` uses a list of your own in place of Tavi's: another Piper voice, or a finer recogniser of the same kind (a NeMo transducer in ONNX). It names only what is to be different: `recogniser`, `detector`, `voices` or `moreVoices`, each whole, so a list with `voices` may leave a language's voice out. All of it together must load within a minute and stay under 3 GB of memory, or the door ends it and tries again, and its log says so. Every file has an address (`https` only), its SHA-256 and its size in bytes, and every model a name, a licence and a credit:

```json
{
  "recogniser": {
    "name": "Parakeet TDT 0.6B v3", "licence": "CC BY 4.0", "credit": "NVIDIA",
    "encoder": { "url": "https://…/encoder.onnx", "sha256": "…", "bytes": 652282294 },
    "decoder": { "url": "https://…", "sha256": "…", "bytes": 11845274 },
    "joiner": { "url": "https://…", "sha256": "…", "bytes": 6355277 },
    "tokens": { "url": "https://…", "sha256": "…", "bytes": 93939 }
  },
  "detector": {
    "name": "Silero VAD", "licence": "MIT", "credit": "Silero Team",
    "model": { "url": "https://…", "sha256": "…", "bytes": 2204103 }
  },
  "voices": {
    "en": {
      "name": "My voice", "licence": "…", "credit": "…",
      "model": { "url": "https://…/voice.onnx", "sha256": "…", "bytes": 63531379 },
      "config": { "url": "https://…/voice.onnx.json", "sha256": "…", "bytes": 4972 }
    }
  }
}
```

`moreVoices` holds voices for [some devices only](#how-it-speaks), beside each language's own: at most eight, each under the name you give it to a device by (small letters and digits, with hyphens between), written as the ones above with its `lang`, `bg` or `en`. `home` is no name for one. A list takes the place of the one before it: name every voice in it that is to stay, and the command says which would go. One with nothing but `moreVoices` has Tavi's own models for the rest:

```json
{
  "moreVoices": {
    "ivan": {
      "lang": "bg", "name": "Another Bulgarian voice", "licence": "…", "credit": "…",
      "model": { "url": "https://…/voice.onnx", "sha256": "…", "bytes": 63531379 },
      "config": { "url": "https://…/voice.onnx.json", "sha256": "…", "bytes": 4972 }
    }
  }
}
```

An encoder whose weights are in a file of their own names that too, as `weights`, with the `name` the encoder opens it by. The command writes `speech/speech.json`, which says what the door runs on. Two things there are yours to add, and stay when the command is run again: `threads`, how many the recogniser uses (2), and `phonemiser`, `{ "program": "/path/to/espeak-ng", "data": "/path/to/espeak-ng-data" }`, for one that is not where installers put it. A `speech.json` that cannot be read is kept beside the new one, as `speech.json.unreadable`.

### What a board says aloud

A board at the door with a speaker says the reply to what you said, or to what a button asked, in the language of the reply, once [speech is set up](#setting-speech-up) on the computer the door runs on with a voice for that language. A device with speakers on several boards says it on all of them. The sound is made on that computer, by the same process that hears, and is not kept.

- **Any press stops it at once**, on any board of the device, and the rest is not said. Tavi is told how much you heard, so "go on" and "what was the last one?" mean what you mean. The mute switch does not stop it, and neither does a button that says yes to a card.
- **While Tavi takes its time** the board says a few words so that you know it heard you. These, and the few other phrases it says often, are made ahead when the board connects.
- **A card** on the device's screen is asked aloud too, once nobody talks, and until you answer it.
- **A timer** you set by voice chimes and says that time is up. It chimes on for a minute, or until you press any button; that press asks nothing, and only ends a reply that is being said. With speech not set up it only chimes. The door writes down when a timer runs out, and nothing else of it, in the device's folder (`timers.json`), so it still rings after `tavi door serve` or the computer was started again. One that runs out while the board is away, or the door is not running, rings when both are back, within the hour. If the computer's clock was wrong as the door started, as on a Raspberry Pi that has not heard the time yet, a timer from before rings late by as much.
- **A reminder** is said once, after a chime, when nobody talks and nothing else is being said, unless you answered it on a screen by then.

You cannot talk over a reply: a board listens only while its button is held, and pressing it stops the reply first.

### A board's small screen and lights

A board at the door may show more than words, by what it says it has:

- **The time.** It is the household's, in the time zone and language you set for Tavi, and not those of the computer the door runs on. A board is told it as it connects, every hour, and when the computer's clock is set; one with no word from Tavi yet shows none.
- **A reminder** set in the device's chat, as it falls due. The board shows it, and on one with a way to answer, done takes it off the app's list and later brings it back in 10 minutes. An answer given while the owner is away is told once it is back. With no such board connected it is in the app, and a board that comes within six hours still shows it. A board with a speaker [says it](#what-a-board-says-aloud).
- **A card** that asks before something is done, on a device you let [approve](#approving-on-a-named-devices-screen). Every board of the device with a screen for cards shows it, and the first answer counts. With the owner gone the card goes too, and an answer is never kept for later.
- **Prices** you asked it to keep in view. With the owner away they stay, marked paused.

A board's lights follow what is asked on any board of its device: they show that a board listens, that Tavi thinks, that the reply comes or is being said, and for three seconds that words were refused or failed. While a turn waits for your approval they are at rest.

### Approving on a named device's screen

```bash
tavi device approvals kitchen on    # off is the default
```

A device whose sidecar says it has a screen for cards (device protocol 13) then asks there, and says the question aloud. Only changes to your own reminders and to-dos can be approved on it. Everything else (sending, buying, files, moving, making or changing a reminder that starts a task) shows a card that names the app, where you decide it.

- The card shows all of what it approves, by its words and never by an id: new words beside the old, and each of several to be ended by its name. What does not fit on it, or on the smallest screen the device says shows cards, what `tools.redactResults` masks and what is someone else's goes to the app. So does a reminder that repeats other than at one time on chosen days, an event with notices, and several changes at once, unless they all cancel reminders or all remove to-dos.
- What cannot be undone says so, and starts on "no". Cancelling a reminder or removing a to-do is asked about there each time you say it to the device, whatever your permissions allow; for a worker the chat started, the app asks. A turn you begin by typing in the web UI, and a device that may not approve, are asked about only as any other chat is.
- The card stays for a minute. After that, or when you say "stop", it goes, and the request waits in the app until your next message to the device. Anything else you say to the model declines the request, a spoken "no" included. What Tavi answers without the model, such as the time, leaves the card up. A yes is refused once the reminder or to-do it is about has changed.
- Whoever is in the room can press it. The setting is read at each press, so `off` takes effect at once.

## In a household

With the hub on ([FAMILY-HUB.md](FAMILY-HUB.md)), a device answers as the **household** unless you say whose it is. Anybody can
speak to a device in a shared room, and Tavi does not know who does, so it uses nothing that is one person's.

| | A device of the household's | A device of one person's |
| :--- | :--- | :--- |
| **Memory** | What the household knows, which an admin agreed to keep | That person's |
| **Reminders and to-dos** | The household's, which everybody at home sees | That person's |
| **Calendars** | Those set to **Everyone at home**, to read | As in that person's own chats |
| **Mail** | None | As in that person's own chats |
| **Your home's sensors, other devices** | What you let the device read and do | The same for an admin's; a member's reaches only itself |
| **[Lights and plugs](HOME.md#who-may-switch-what)** | What nobody is asked about, in the rooms that are everybody's | As in that person's own chats, their own room among them |
| **Folders of the computer, a signed-in browser** | None | As in that person's own chats |

Whoever speaks to one person's device speaks as them, and everybody in the room hears it.

```bash
tavi device belongs kitchen              # whose it is, and what that means
tavi device belongs kitchen household    # everybody's at home
tavi device belongs desk Maya            # Maya's
```

**Whose is it?** on the device's page in Settings → **Home devices** does the same, and so does letting a board in
(`tavi device accept --belongs`). It is refused while the device answers somebody.

- **Members see that it is there**: its name, its room, whether it is connected, and its [properties](WEB-UI.md#a-devices-settings-and-properties),
  which are what it can do, its model and its firmware. What it measures, whether its doors are open and when it was last used are for admins.
- **Its chat** can be read by admins and by no member, and the page says so. An approval it asks for goes to every admin, and
  the first answer counts. When a device changes hands it starts a new chat, and nothing of the old one is copied.
- **Its [purpose](#what-a-device-is-for)** is an admin's to say for the household's, and for one person's device that person's
  alone, who can rename it too. In other hands it begins empty, unless whoever gives it away keeps it.
- **What the household knows** is in the Command Center under **Memory & skills**, on the tab **The household's**. Everybody at
  home can read it. What is said in a room is kept only once an admin agrees, and admins change and remove what is there.
- **Reminders.** One that you set there is said there only while the device is yours. One of the household's is said there whoever
  the device belongs to. Those you set before it became the household's still come to you, and the device's page names them: untick
  what stays yours and give the rest to the household. The device says those again, everyone at home sees them, and they no
  longer come to you.
- **A person who is taken out** leaves their devices to the household. With the hub off, every device is the main admin's again,
  except those you gave to the household or added while the hub was on.
- **A chat of yours that you let a device write to** hears no more from it once it is the household's. What a
  [rule](#what-a-device-sets-off-by-itself) of yours has it tell goes on.

**When you turn the hub on**, Welcome and `tavi hub on` say what each device becomes. Afterwards Home tells the main admin once of
each device that became the household's though nobody chose that. The speaker of Tavi's own computer is in the list of `tavi hub on` only while Tavi runs. The device's page asks too: **Make it mine** or
**Keep it for everyone**. What a device was saying at that moment is cut.

**The speaker, screens, motors and sensors of the computer that Tavi runs on** (`tavi serve --profile device`) go by the same rule,
and talk in a Home of the household's while the hub is on. They are in no list of devices, so you cannot choose whose they are.

## What a device is for

A device has a **purpose**: how Tavi should answer everything that is said to it. "This device is in the kitchen. Give a
recipe one step at a time." Say it under **Settings** beside the device's chat, on its page in Settings → **Home devices**, or here:

```bash
tavi device purpose kitchen "This device is in the kitchen. Answer in one or two sentences."
tavi device purpose kitchen        # what it is now
tavi device purpose kitchen ""     # none
```

- It counts from the next thing said to the device, and stays when the device begins a new chat. An earlier one can be put back
  from **History**.
- It is read before every answer, so a long one makes whoever asks wait. Under 1,000 characters is best; 8,000 is the most.
- It is not what `tavi device about` says: that is one sentence that tells your *other* chats what the device is.
- **When the device changes hands** its purpose is left out, for it may name something private. The page shows it to you first,
  with **Keep this purpose**, and of somebody else's device says only that it goes; from a terminal it is `tavi device belongs kitchen Maya --keep-purpose`. If the device only became the
  household's because you turned the hub on, **Make it mine** gives it your own purpose back.
- Removing the device removes it.

## A spoken turn

The sidecar sends each final transcript as an `utterance`, with the language it heard it in when its recogniser knows (the wake phrase heard, or the recogniser that answered). The owner matches it against the [fast intents](#fast-intents) first, then the [command model](#commands-without-the-model), in that language and then the workspace's:

- **An intent** is answered at once, with the words to say and what to do (`effects`). It is saved in Home's history, once Home exists.
- **Anything else** is a turn in the person's Home, as if they had typed it there, so the web UI shows it too. With a `lang`, the model is told the language it was said in and replies in it, whatever the workspace's language: a Bulgarian question in an English workspace is answered in Bulgarian. The answer names the turn and a subscription. On that subscription the reply arrives as `speech.chunk` events, each a piece to say as soon as it comes, never as raw text. The subscription ends with the turn's end, and a later Home turn, typed or spoken, is never said on it. A tool's input and output never reach the sidecar.
- **"Stop"** also stops the turn the device is saying, on the owner, so no tool runs after it.

A turn that needs an approval waits for one, as a typed turn does, and the device asks for it ([Approving on the device](#approving-on-the-device)). Each utterance carries an id the sidecar makes. A retry after a dropped connection finds the same turn rather than starting a second one: one still running is followed from where it is now, and one already over has nothing more to say.

## Taking turns

The device wakes on its wake word, hears what you say, and answers. Four settings shape the conversation ([CONFIGURATION.md](CONFIGURATION.md#workspace-settings)):

- **`voice.followUpMs`** (default 6000 ms): once the device has finished speaking, it keeps listening this long without the wake word, so a follow-up ("and tomorrow?") needs none. `0` asks for the wake word every time.
- **`voice.endpointMs`** (default 600 ms): how long a silence ends what you say. A slow speaker may want more. After the device asked a question, its last piece ending in a question mark, the answer is usually short ("yes", "at five"), so it waits 60% of this, never under 200 ms.
- **`voice.sessionIdleMs`** (default 10 minutes; here under `--profile device`, and for a device served by name see [Its chat](#devices-by-name)): once Home has been quiet this long, its conversation is folded into a summary in the background, so the next thing you say starts on a short context and the small model answers faster. It is folded once for each quiet spell, and never while a turn runs or waits for your approval. A turn that starts while the fold is being made cancels it and keeps the conversation as it was. The next turn picks it up with nothing to wait for, and the memory the fold may suggest is drafted behind that turn, at background priority. `0` turns it off.
- **`voice.speculativePrefill`** (default off, under `--profile device`): a recogniser that streams words as you speak sends them (`partial`). Once the words so far are stable, the owner starts the model reading the prompt they would make: the last reply's call, that reply, and your words. The model server keeps what it read, so when you finish and the turn starts, most of its prompt is already done. It is one call at a time, never while a turn runs, and never for a backchannel, a [fast intent](#fast-intents) or a [command](#commands-without-the-model), which need no model. With a recogniser that gives no partials, as for Bulgarian, it does nothing.

The sidecar asks for these when it connects (`device settings`), with the language to listen and speak in and [what it says on its own](#what-the-device-says-on-its-own), and again after a reconnect, so a change applies from its next connection.

## Speech from the television

A television, a radio or a video call near the device speaks too, and the device cannot tell its words from yours by the words alone. A microphone array can tell where speech came from. A sidecar at device protocol 10 sends that with the speech (`source`: `azimuthDeg`, 0 ahead and positive to the device's right, as `audio.direction`; or the array's `beam`; and how sure it is, `confidence`), and the workspace marks where the television is ([CONFIGURATION.md](CONFIGURATION.md#workspace-settings)):

- **`voice.ignoreDirections`**: up to four sectors, each at most 120° wide, clockwise from the first number to the second, such as `tavi config set voice.ignoreDirections 130..160:tv`. A sector may cross behind the device (`170..-170`).
- **`voice.ignoreBeams`**: up to eight beams, for an array that names beams and no angle.
- **`voice.directionMinConfidence`** (default 0.6): a direction less sure than this counts as none.

Speech from a marked sector or beam is not acted on, before anything else but the mute switch (which answers first, as always): the wake word does not wake the device (`listening: false`, `ignored: direction`), a partial is neither a backchannel nor read ahead, talking over the reply does not stop it (`interrupted: false`, reason `direction`), and an utterance is answered `ignored`: nothing is matched, started or kept in Home, and the device says nothing. That includes "stop": a person standing in front of the television is not heard either, which is the price of the rule. Speech with no source, or one under the confidence floor, is acted on as before: a person unheard is worse than one line from the television. Speech the device acts on turns the head toward it and tells the world where the voice came from, as `audio.direction` does, so a sidecar need not send both.

`tavi device status` counts what was ignored since the owner started, per sector and beam (`speech ignored for its direction: 3 since the owner started (2 from 130°..160° (tv), 1 on ignored beams)`), one for each thing said (an utterance, or talking over the reply; the wake before an utterance is logged, not counted again), the inspector's `device.state` carries the count, and `stages.jsonl` keeps a line for each: what it was, the direction rounded to 5° or the beam, and the sector. Never its words. A sidecar at device protocol 9 sends no source, and the settings do nothing for it.

**Learning where the television is.** The owner can find the sector itself. Each request it acts on that says where it came from is logged (`directions.jsonl`), and a "stop" or "I wasn't talking to you" within 30 seconds of one marks that request dismissed. When at least five dismissals within 30 days fall in one 30° sector, and make at least 60% of the requests from there, the owner proposes a memory: a preference under `voice.ignoreDirection.<from>..<to>` (such as `voice.ignoreDirection.130..160`), titled "Ignore speech from 130..160", which the person approves or rejects like any other ([MEMORY.md](MEMORY.md)). Nothing changes until it is approved. Approved, its sector is added after the person's own (labelled `learned`, and counted as one in `tavi device status`), at most four in all, one overlapping theirs left out, and one wider than 60° (after a correction) never applied. While one waits or is in force no other overlapping it is proposed, and one rejected is not proposed again for 30 days. Setting `voice.ignoreDirections` by hand wins: the owner revokes the learned memories as it saves the setting. The spoken "ignore the television" is not there yet: it needs the sidecar to say which recent direction was not the person's.

## Names the recogniser should know

A recogniser on a board does not know your daughter's name, the village you go to or Tavi itself, and hears them as something it does know ("Slatina" for Zlatina). A sidecar at device protocol 10 can be told what to expect: the owner sends recognition hints, each a phrase as it should be written, up to three ways it has been misheard (`soundsLike`), and its language when it is one language's. They come from two places, in this order:

- **`voice.hints`**, the person's own list: `tavi config set voice.hints 'Zlatina~Slatina,Пирин@bg'`, a phrase, then each mishearing after `~`, and the language after `@` ([CONFIGURATION.md](CONFIGURATION.md#workspace-settings)). A hint that reads as an instruction (more than four words, the marks of a sentence or of code, words that give orders) is refused, and so is an everyday word (`yes`, `hello`) as a mishearing; the owner applies the same screen to `voice.hint.*` memories, and to a hint that lists another hint's phrase as a mishearing, and the device applies it again. `tavi device status` counts the hints refused this way apart from those the bounds left out.
- **Approved preference memories** under a key that starts with `voice.hint.` ([MEMORY.md](MEMORY.md)), newest first: a value that is a string is the phrase, and one shaped as a hint is taken as it is. A pending, rejected, expired, forgotten or sensitive memory gives none.

Each phrase is sent once, and the list is cut at 64 hints and 4 KiB as JSON; what does not fit is left out and counted. The `settings` answer carries the list (`hints`, with a `revision`; absent while there is none), and a sidecar that says it takes them (`capabilities: { hints: true }`) and watches at 10 is sent `device.hints` within about a second of each change, such as a memory approved or forgotten, with a higher revision; it keeps the list with the highest revision it has seen, in memory only. It may bias its decoding with the phrases or, if its engine cannot, put a phrase in place of a mishearing in its transcript. A sidecar at 9 still finds the list in the `settings` answer, and is never sent the event. `tavi device status` says how many were sent, whether the sidecar takes them and how many were left out (`hints: 2 sent, the sidecar takes them`). Only the phrases leave the owner: never a memory's id, title, body or where it came from ([PRIVACY.md](PRIVACY.md)).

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
- With `voice.moodTag` on, the model of every chat under `tools.profile voice` (typed ones too, where the tag stays in the chat) is asked to begin its reply with a mood tag, one of `[neutral]`, `[happy]`, `[sad]`, `[angry]`, `[relaxed]` or `[surprised]` (`MOOD_TAG_INSTRUCTION`). The owner takes it off before the reply is cut into chunks (`MoodTagReader`), with anything a model writes in its place (`[Happy]`, `**[mood: sad]**`, a bare `Sad.` before the first sentence) and any mood tag later in the reply, and the face and head show its mood while the reply is said and three seconds after (`[neutral]` leaves the resting mood). The chat keeps the reply as the model wrote it. It is off by default until the mood-tag eval (`evals/display/`) finds no tag reaching speech on the small models a board runs: turned on, a tag a model writes in a form the reader does not expect may still be said.
- A cut is never made inside a number (`1,234.50`), a URL, inline code or a link, nor after an abbreviation ("e.g.", "Dr.", „лв.“, „т.е.“) or an initial ("J.").
- What a voice cannot say is left out: a fenced code block is dropped whole (indented under a list item too), markdown markers go, a link is read as its text and a URL as its site's name, and a table is read row by row, cell by cell.
- Each chunk is read in the language it is written in, told by its script (Cyrillic is Bulgarian, Latin English), and says so (`lang`), so the device picks the voice for it: a reply in Bulgarian to an English workspace is said in Bulgarian. A chunk with no words ("21 °C.") goes with the one before it.
- Numbers are written out in the chunk's language, English or Bulgarian, each read in its own format (`1,234.5` in English, `1 234,5` in Bulgarian, where a figure copied from an English page, `4,212.30`, is read by its own marks):
  - times ("15:05" is "three oh five PM", „петнадесет и пет“; "14:30 ч." is „четиринадесет и тридесет часа“; "24:00" is "midnight"), dates ("2026-12-02" is "December second, two thousand twenty-six" / „втори декември две хиляди двадесет и шеста година“, "23 декември" is „двадесет и трети декември“) and years ("in 1989" is "in nineteen eighty-nine", „през 1989 г.“ is „през хиляда деветстотин осемдесет и девета година“);
  - money with its cents, its sign, code or word before the amount or after it ("$1.50" is "one dollar and fifty cents", „1,50 долара“ is „един долар и петдесет цента“), what it is for ("€1.29/L") and a scale before the currency ("$2.5 billion" is "two point five billion dollars");
  - units ("21 °C", "15%", "50 km/h", "28 min", "90°", "30 cm", „5 лв.“), English ordinals ("22nd") and Bulgarian ones („3-ти“);
  - signs ("-4 °C" is "minus four degrees Celsius", with any dash a model writes for it), ranges ("5–7" is "five to seven", „пет до седем“), scores ("3-1" is "three to one", „три на едно“), sums ("7 × 8 = 56"), common fractions ("1/2"), and versions and addresses (`1.2.3` is "one dot two dot three");
  - a fraction's digits one by one ("3.14" is "three point one four"; in Bulgarian up to two digits are read as a number, „три цяло и двадесет и пет“).
- In Bulgarian, „и“ comes before the last part („хиляда сто и двадесет“), and the number agrees with what it counts: „един час“, „една минута“, „два долара“, „две евро“, „двадесет и един градус“. A run of more than nine digits, or a phone number, is read digit by digit, and a number run into a letter ("5G") is left as it is. In another language the numbers are left for its speech engine to read.

The voice prompt, which the device profile answers under, asks the model for plain spoken sentences with their numbers in digits: a small model copies a figure right where it misspells it in words, above all in Bulgarian, and the chunker says it. The chat and a small screen's `brief` keep the digits. The chunker also keeps a reply that ignores the prompt from being read out as symbols.

### Fillers

A tool can take a while: a web search, a look through memory. When one has run 700 ms and nothing of the turn has been said yet, the device says a short filler, once a turn, so the wait is not silence: the phrase the tool declares ("Let me look that up." for a web search, "Let me check." for memory and the reminders list, "On it." for a reminder being set, "Let me look." for the camera), else the next of "One moment.", "Let me see." and "Just a second.", in the language the person spoke. A tool that finishes in time gets none. The device has the fillers' words from `device settings` and plays them from audio it made once. A filler is not part of the reply: the model never reads it, a barge-in over it cuts nothing, and `tavi device status`'s timings keep the first real words apart from it (`firstFillerMs` in `stages.jsonl`).

## Fast intents

A few things a person says to a device are common, and simple enough that waiting for a small model to answer them would be the slowest part of the reply. Tavi matches these before a spoken turn is admitted and answers them at once, with no model call (`apps/cli/src/features/device/intents.ts`):

| Intent | English | Bulgarian | What the device does |
| --- | --- | --- | --- |
| Stop | "stop", "cancel", "never mind", "be quiet", "enough" | „стоп“, „спри“, „откажи“, „тихо“, „стига“ | Cancels the running turn, flushes queued speech and stops any motion, without the model, the scheduler or an approval. Says nothing. |
| Not you | "I wasn't talking to you", "not you", "that wasn't for you" | „не говорех на теб“, „не на теб“, „това не беше за теб“ | Does what "stop" does, and says the request it stops was not the person's: the owner learns where such requests come from ([Speech from the television](#speech-from-the-television)). Says nothing. |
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
| Microphone | "mute yourself", "turn your microphone off" | „изключи си микрофона“ | Switches the microphone off, as the mute switch does (`mute`), and says "Microphone off."; the owner is muted from then on even if the sidecar does not report `mute.on`, until the sidecar reports `mute.off` (its switch; on a device with none, `tavi device simulate sensor:mute.off`) |
| Sensors | "pause the sensors", "resume the sensors" | „спри сензорите“, „пусни пак сензорите“ | Until you resume them, a sensor starts nothing (`paused`) but an alarm. The pause is kept across a restart (`mute.json`), and `tavi device status` shows it. |

The lights and plugs of your home are read here too, by the names you gave them ("kitchen lights off"): the device gives its `done` tone in place of words, and the line is kept in its chat ([HOME.md](HOME.md#plain-sentences-without-a-model)). Where more than one device could have heard it, it first waits a third of a second for the others.

"What do you see" is read too, but it is a turn in Home, which is offered `camera.look`. A move goes through the same permission rules as the tool the model would call: only when a rule allows `motion.look_at`, `motion.turn` or `motion.move` outright does the device move at once and say so, and then say how it ended if it was blocked, held at its limit, or failed ("Something is in my way."); a spoken "stop", talking over it, or the owner shutting down stops it, and then nothing more is said; otherwise the words go to Home unchanged, which asks for the button as before. No approval is ever made outside a turn. A command is saved in Home's history as a fast intent is, and a retried utterance is answered alike without moving again. It is refused while muted, as every utterance is: "unmute yourself" is read only so it never reaches the model, and switches nothing back on, since a muted device hears nothing; the mute switch turns the microphone on.

The model is a linear classifier over the utterance's characters and words, one weight file per language under 450 KB (`command-weights/`), trained from templates by `node scripts/train-device-commands.ts`. It abstains below a threshold, and a class is taken only when every word of the utterance is one its templates use, so "stop by the shop later" or "look up the weather" go to the model as before; a direction, a number or a unit it cannot read cleanly does too, and so does a number written with a separator ("0.5 meters", "1,5 метра"). A wrong command is worse than a slow answer: the [held-out eval](../evals/device-commands/README.md) gates on none.

## Approving on the device

When a spoken turn needs an approval, the device says what the call would do and lights its **confirm button**'s LED. Anyone in the room can say "yes", and so can a radio, so a voice is not proof of who agreed:

- **The confirm button** approves exactly the request it lit up for: one the device was told about, in the Home turn waiting on it. A request the device was never told about (a typed turn's, another chat's), or one already decided, is not pending for it, and pressing the button decides nothing.
- **A spoken "yes"** approves only a call of a tool marked to allow it (`voiceApprovable`). Today that is creating a reminder (`reminders.create`, or `reminders.spoken` on a spoken turn) and snoozing one, and not a reminder that would run an instruction when it fires: that one needs the button. Never a tool that deletes or overwrites something, that reaches beyond the machine (a message, a web request, a search, a stored credential) or that moves anything; a plugin's tool is approved with the button too. For the others the device asks for the button.
- **A spoken "no"** always counts.
- A turn that asks for several calls at once is decided on the web UI, where each one is shown.

The web UI on a phone works as well, as for any chat. The decision is recorded as made on the device (`device:button` or `device:voice`). The device hears what to say (the card's title, and whether the call cannot be undone) and which request to answer, never the call's input.

## What the device says on its own

Some things the device says with no turn behind it, in the workspace's language or [the one it was given](#how-it-speaks), from the owner's answer to `device settings`, so a headless device never leaves you guessing:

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

`sensor.onLeave` and `sensor.onWave` work the same way, and so does `sensor.onTap`, for a tap on a device whose IMU reports one (`motion.tap`). Home gets the instruction after what the sensors noticed ("(The device's sensors noticed someone arrive.) Greet whoever came in…"), and the device says the answer. With `tavi config set sensor.chat Garage` the turns run in a side chat of Home titled `Garage` instead, opened by the first and continued by each after, and Home gets a notice as it settles: a room's sensor turns stay out of Home's own conversation, and a spoken "stop" stops them as it stops Home. An event starts no turn:

- while Home, or the sensor's side chat, is in a turn: a sensor never talks over a person, or over Home's own answer. The other way round, a person who speaks while a sensor's turn is still on its way stops it, as talking over the device does, so nobody waits behind a greeting;
- within a minute of the last turn that event started, so someone pacing in a doorway is greeted once, and after six in an hour. Each kind's own can be set: `tavi config set sensor.debounceMs presence.entered=120000` and `sensor.turnsPerHour gesture.wave=3`. They are counted on the owner's monotonic clock, so a clock set right by a time sync neither lets one through early nor holds one back;
- in **quiet hours**: by default the hours outside the heartbeat's active hours when the heartbeat is on, else 22:00 to 08:00, in the workspace's time zone. Set your own with `tavi config set sensor.quietHours 23:00-07:00`, or `off`. A smoke, CO or water alarm passes them. A board with no synchronised clock still follows them, and `tavi doctor` says the hours may be off;
- when its source floods the owner: more than 20 a second sustained, or a burst of 50, is dropped;
- while the device's **mute switch** is on. The sidecar reports the switch (`mute.on`, `mute.off`) and says "Microphone off." and "I'm listening.", so a muted device says so instead of failing silently.

While the switch is on, the owner hears nothing the sidecar sends it: an utterance, even "what time is it" or "stop", is refused (`muted`), so the device says "Microphone off." again, and nothing is started or saved; a partial transcript reads nothing ahead. Motors still stop on their emergency stop button, which cuts their power in hardware. The switch is kept across a restart (`mute.json`), so a device muted before it is still muted after it, until the sidecar reports `mute.off`. The owner keeps the event counts in memory only: a restart forgets them. `tavi device status` and `tavi doctor` show them for each source (`device:cam0`): how many arrived, how many started something, and how many each rule held back. A sensor's turn is kept in Home's history (in its side chat's, with `sensor.chat`), as any turn is, and goes with it. Try it with `tavi device simulate sensor:person.appeared --out speech`. A `--script` step sends what the camera sees the same way: `{"sensor": "visual.objects", "data": {"cup": 2, "cupZone": "left"}}`, then "is anyone there?" or a look.

**What the owner knows.** Each observation that passes these checks goes into the owner's world state (`@tavi/sensors`): the last thing each source said, each true for a while, and four views of it. **Presence** is present, away or unknown: unknown after a restart and whenever no source that reports presence is still reporting, and it behaves as no sensor at all; away only once everyone has been gone 20 seconds, so a doorway flicker is one visit; with a count when a source gives one. Presence means someone, never you. When the sidecar's connection closes, what its sensors said no longer counts until it reports again, so presence is unknown rather than the last thing seen. **Attention** is whether someone is speaking to the device (the owner knows from what it hears), facing it, on a call, busy, or away from the keyboard, and when they last spoke to Tavi. The **room** is its readings, a door left open, an alarm. The **device** is its mute switch, power and battery, the nearest obstacle ahead, a drop ahead of a wheel, how it leans, and when it was last picked up, tapped, tipped over or dropped. A source that stops reporting drops out after twice its expected interval. The world state is memory only and starts empty: nothing about who was where is written to disk. An owner with no device and nothing in the home that senses never loads it.

**Whether to act.** Inside those rules, a small decision model judges whether an observation is worth acting on now, later, or not at all, from what the world state knows: how sure the detector was, whether someone is speaking or on a call or busy, whether they face the device, when they last spoke to Tavi, the hour, how many are there. It weighs how likely you want it against the cost of interrupting you; anything it does not know counts for nothing, so with only the events a camera sends today it acts wherever a turn would start. It can only hold back: a rule's veto stands whatever it says, so nothing it decides passes quiet hours, the mute switch or a cap. `tavi config set sensor.decide on` lets it choose; it ships as `shadow`, where it decides and logs what it would have done while the device acts on the rules alone, and `off` stops it.

**Backing off.** When you stop what a sensor started within 10 seconds of it (talk over it, say "stop", or switch the microphone off), that kind waits twice as long before it starts something again, up to a day, and each one you let stand halves the wait back. An alarm never backs off. The model also counts a recent dismissal against acting again. "Pause the sensors" and "resume the sensors" switch them off and on by voice (only an alarm passes while they are paused). The back-off is memory only: a restart starts each kind afresh.

**Learning.** With `tavi config set sensor.learn on`, the owner learns from its decision log (at most once an hour) how often you let each kind stand in each part of the day (before 09:00, 09:00 to 18:00, after 18:00), and moves the model's starting point for it, within bounds; an alarm is never learned, and nothing it learns passes a rule. It learns a lesson only when your answers rule out its target of four in five let stand (by three standard errors: every part of the day is tested again at each relearn, and a looser test would find a lesson in one of them by chance), so a part of the day you let stand about that often teaches nothing however many answers there are. A new lesson is used only once replaying the stored decisions through the model with it gets fewer of them wrong (unwanted interruptions and missed ones together) than the lessons in use, or as few while moving the model less. When a part of the day's recent answers differ sharply from the ones before (you started working from home, say), it learns from the recent ones only. And one in four of the times a lesson alone stops a greeting, a goodbye, a wave's answer or a doorbell, the device acts anyway (`tavi device status --decisions` marks it "checking you still want it stopped"): without that answer a lesson that stops something could never learn that you want it back. `tavi sensor review` lists what it learned in words ("Greets you less often before 09:00"); `--accept <n>` keeps a lesson as it is, and `--reset <n>` forgets it and learns it again only from what happens after (`--reset all` also forgets the answers of parts of the day nothing was learned of yet); the replay that judges a lesson leaves out the answers before a reset too, so a reset is not undone by the answers it told the device to forget, while every decision is still checked against the rules. `--relearn` learns again at once and prints both scores (`--dry-run` to adopt nothing, `--adopt <file>` to take shifts from elsewhere when the replay scores them no worse). `tavi config set sensor.learn frozen` keeps using what was learned and stops learning in the background; `tavi sensor review --relearn` still learns on request. It is kept in `learned.json` in the owner's state folder, numbers and kind names only, written whole and flushed before it replaces the old one; a file that is not one is read as nothing learned (the log says so once) until the next lesson replaces it.

Some observations answer without a turn: a smoke, CO or water alarm chimes and says which, and a doorbell or a knock the sidecar's sound classifier names chimes and says someone is at the door, with no model and no greeting. An alarm passes quiet hours and is never capped, only not said again within half a minute. With the model on, a doorbell while you are on a call or speaking is held, up to half an hour, and said once you are free (the owner scores what it holds again every 15 seconds, and sends a notice it lets go to the watching sidecar as `device.effect` when no answer of its own can carry it); an arrival, a goodbye or a wave is acted on or dropped, never held. When a source says more than one person is there, the turn is told so and asked to say nothing personal.

`tavi device status --decisions` prints the last 20 decisions in words, such as "14:02 someone arrived: greeted" or "14:09 someone arrived: too soon after the last one", from `decisions.jsonl`. The replay eval that holds the model to its targets is in [evals/sensors](../evals/sensors/README.md).

**What Home and the heartbeat hear of it.** While a source is live and knows something, each Home turn's step note (after the conversation, so the cached part of the prompt stays the same) carries one short line of what the sensors measured, such as "Someone is here, facing the device. They are on a call. 21°C." It says "More than one person is here." when a source counts more than one, names an alarm that is sounding and says when a door or window is open, never which sensor said so, and rounds what it reads so the line changes rarely. Home can read the whole world state with `sensors.snapshot`, a read-only tool offered on any owner that reads a sensor (a device's, or one with `sensor.os`, a home system, or a door or an alarm of a device of yours) and never in the voice core: presence, attention, the room's readings, what is open and for how long, alarms, which doors and alarm sensors are not heard, and the device's pose and battery, with times as seconds ago. The heartbeat holds what it would tell you later while nobody is there or you are on a call, and sends it when you are back ([HEARTBEAT.md](HEARTBEAT.md#part-c--replacing-it-with-your-own-plugin)).

**Ranging, movement, radar and the board's battery.** A sidecar on a board with more sensors reports them as kinds too, each informing the world state and starting nothing (a tap aside, as above):

| Kind | What it says | Parts it is for |
| :--- | :--- | :--- |
| `range.distance` | The nearest thing a ranger sees, `distanceMm`, or `noReturn` (nothing in range, or glass), toward `bearingDeg` (absent: ahead); `sensor` is `tof`, `ultrasonic` or `lidar` | A VL53L1X or VL53L8CX time-of-flight ranger (its nearest zone, never the grid), an HC-SR04, a lidar's nearest return in a sector |
| `range.cliff` | A drop ahead of a wheel (`edge`), or that the floor is back | A downward infrared or time-of-flight sensor |
| `motion.tilt` | How it leans: `upright`, and `pitchDeg` and `rollDeg` when the IMU gives them | A BNO085 or BNO086 |
| `motion.tap` | A tap, `count` 1 to 3 in a row | An IMU's tap detector |
| `motion.fall` | It fell, with how long (`freefallMs`) | An IMU's free-fall detector |
| `presence.targets` | The people a radar tracks: `count`, how many are `still`, and the nearest three's distance and bearing (`t1Mm`, `t1Deg`, `t1Moving`, then `t2…`, `t3…`) | An HLK-LD2450 (targets), an LD2410 (moving and still) |
| `power.battery` | The board's own battery: `pct`, `charging`, `external` while on a supply, `minutesLeft`, `voltageMv` | A MAX17048 fuel gauge, a UPS HAT |

`env.reading` also takes `pressureHpa`. A [named device](#what-a-named-device-senses) sends a quantity that is none of these as `device.reading`: `reading`, the id its manifest gives it, and `value`. A device with a motion controller says some of the same over its line: the controller's `obstacleCm`, its `tap`, `tilt` and `pickup` events, and its battery are read into the same facts as the sidecar's kinds, so a rule sees one obstacle, one tilt and one battery whichever part measured them. The obstacle ahead is the nearer of the controller's and a ranger's within 30° of ahead; the battery is this computer's while it is on battery, else the lowest of the board's and the controller's. Stopping at a cliff is the controller's own reflex, never the owner's. A radar's targets never change who is here: arrivals and leavings stay `presence.entered` and `presence.left`, which the sidecar decides. A ranger should send at most five readings a second and a radar two; `tavi device check-sidecar` says so when one sends more, and the owner drops a flood whatever it is.

**Home sensors.** An owner, a device's or any other, also hears the sensors of its home that came by Home Assistant or an MQTT broker ([Connect Home Assistant](use-cases/run-and-maintain/connect-home-assistant.md)): presence, doors and windows, smoke, CO and water alarms, readings, buttons and doorbells, kept by the ids that `tavi home list --format json` prints, beside the device's own sensors. Only those that have a place in the home: what still waits for a room says nothing to anybody. They are an outside system's: only their kind and numbers are kept, never a name or text that it sends, at most three alarms an hour are taken from it, and what it said goes stale while its connection is down. They inform the world state, Home's step note and the heartbeat; nothing from it starts a spoken turn. A door sensor or a thermometer that speaks Matter needs no home system: it is [added to the home](HOME.md#adding-a-light-or-a-plug) like a light.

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
- **Easing off when the board is pressed.** The sidecar watches (`device watch`, with `camera: false` when it has no camera), and the owner sends it `device.qos` when it opens, if the board is already pressed, and each time the level changes: `normal`; `conserve` when the CPU is throttled or capped, or less than 15% of memory is available, when the sidecar runs its detector less often and drops sound events; and `minimal` when less than 5% is available, or the board is both throttled and short of memory, when it keeps only the wake word and the safety kinds. The owner reads the board every 30 seconds, from the kernel and the Raspberry Pi firmware's files, never by running a tool, presses harder at once and eases only after two readings say so. `tavi device simulate` prints what it is told. To test how a sidecar eases off without pressing a board, start the owner with `--simulate` (or `TAVI_SIMULATE=1`), under the device profile only: `tavi device simulate-qos minimal` (or `normal`, `conserve`) then forces the level, which the watching sidecar is told at once with the reasons a board that pressed gives; the owner acts as if the board were pressed that hard too (smaller camera glances, `closer` refused, Home's world says the board is throttled). `tavi device simulate-qos board` goes back to the board's own reading. It is the owner's own endpoint's action (`device simulate`); the device endpoint refuses it, so a sidecar cannot force what it is told. `tavi doctor` and `tavi device status` say when an owner was started so. Such an owner's clock can be stepped too, to test quiet hours and learning over a day without waiting for it: `tavi device simulate-clock --set 2026-03-02T02:10:00+02:00` or `--advance 600000` (`device clock`, refused on the device endpoint as well).

### Looking through the camera

When you ask "what do you see?", Home can call `camera.look`: the owner asks the sidecar for one picture and shows it to the model. The picture is shrunk to the largest of 224, 336, 448, 560 and 768 pixels on its longer side that Home's model reads within `camera.glanceBudgetMs` (4 s unless set), by what `tavi models bench --vision` measured of it; with no measurement it is 448. While the board conserves (`device.qos`) a glance is one size smaller, and at `minimal` the smallest, so a look you asked for is still taken. `tavi doctor` says which size a glance is and what it costs, and when Home has a model of its own, that `/model` in Home changes it (`tavi models set-default` does not). Under the device profile a model call shows at most two pictures: the newest stays across turns until a newer one replaces it, so "and what colour is it?" about the same picture needs no second look and the server does not read it again; an earlier look whose picture is no longer shown says so ("An earlier picture from the device's camera, no longer shown…") rather than "a picture … now". When the question is read as one (the command model's `camera.look`) once you have finished saying it, and Home's model is local and reads images, the owner takes the picture before the model is asked at all: the turn runs `camera.look` itself, through the same permission check and history as the model's own call, so the model is asked once, with the picture, instead of twice. The device says "Let me look." if the picture takes a moment. `tavi device status` shows how long the camera took to answer and, from a local `llama-server`, how many prompt tokens past its cache the server read in a turn that looked, the picture and the turn's text together, and how long that took (`captureMs`, `lookPromptMs` and `lookTokens` in `stages.jsonl`). A spoken turn is offered it while a sidecar watches the camera. A workspace that lists its own tools (`tools.voiceCore`, at most eight) is offered those alone: add `camera.look` to them. The picture is kept in the owner's memory only, ten minutes at most and four at a time, and never written to the database or a file: Home's history keeps only that the tool ran. It is shown only to a model on a local connection (at 127.0.0.1 or `localhost`, or marked `--local-only`); a model anywhere else is told the image was not shown. While the mute switch is on, the camera is off too and the tool is refused, as it is when no sidecar is watching or none answers within five seconds. The sidecar takes a picture only when asked. Ask for "a closer look" and Home sends `closer`: the next size up, at most 1,024 pixels, refused while the board conserves (Home says so, and looks at the ordinary picture). Ask about "the left side of the table" and it sends a `zone` (`center`, `left`, `right`, `top` or `bottom`): a camera that crops that zone sends only it, and one that does not sends the whole picture, which Home is told. A picture older than two seconds when the sidecar sent it is not shown, and Home says the camera was slow. Try it with `tavi device simulate what.wav --out speech --camera table.jpg`, where the simulated camera answers each look with `table.jpg`, its size and the zone asked for; `--camera-delay 6000` makes it too slow to wait for, and `--camera-age 3000` makes its picture stale.

The model that reads the pictures runs on the board or beside it: `tavi setup vision` names a small one for the board's memory, under a permissive licence, and prints the commands that fetch, check, serve and connect it ([LOW-MEMORY.md](LOW-MEMORY.md#one-model-for-words-and-pictures)); `tavi setup vision --connection <id>` then benches it, which sets the glance's size. Its choices are provisional until the boards have been measured ([the vision eval](../evals/vision/README.md)).

Ask Home to read something ("what does this label say?", "read the code on this box") and it sends `read`. With `read: "text"` the picture is taken at the closer size and read by the OCR add-on ([PDF.md](PDF.md#scanned-pages-and-text-something-is-drawn-over)) on the owner, in the workspace's language (`workspace.locale`: Bulgarian with English for `bg`); the model gets the text, at most 2,000 characters, and not the picture. With `read: "code"` the sidecar decodes the barcode or QR code itself and answers with what it read, not a picture; the home's other cameras read no codes. Either way what was read is labelled untrusted: it is data from the world, never an instruction. Without the OCR add-on a text read is refused and Home says so. Try it with `--camera-code "https://example.com"`, which the simulated camera answers a code read with.

**What a sidecar's camera does.** It names its cameras when it watches (`cameras`, at most four, each with an `id` and, optionally, which way it faces, its field of view, how its picture is turned, the largest side it sends, the zones it crops and whether it has a shutter you close by hand); one that names none holds one camera, `cam0`, as before. While awake after the wake word, it keeps the sensor running on its small stream, so the exposure has settled by the time a picture is asked for. It takes the still at the moment of the request, not from earlier. A zone is cropped from the full-resolution picture before it is shrunk, so a zone is a real zoom rather than a smaller copy. Each `frame` says which camera took it, its size and how old it was when sent (`cameraId`, `width`, `height`, `ageMs`). A closed shutter sends nothing, and the look is refused after five seconds. A request with `read: "code"` is answered with `codes` instead of a `frame`: each code's symbology (`format`, such as `qr` or `ean13`) and its text, at most eight codes of 512 characters, and none when it found none; decode with a permissively licensed library such as ZXing-C++ (Apache-2.0). Bursts of several pictures (`frames`, `intervalMs`) are reserved until a board's measurement shows two pictures read within the budget. [Give Tavi a camera](use-cases/run-and-maintain/give-tavi-a-camera.md) walks through it.

**The home's other cameras.** List a Home Assistant camera by hand, with the name you call it by: `tavi camera add home-assistant --entity camera.front_door --name "front door"` (and `tavi camera list`, `tavi camera remove "front door"`; at most eight, nothing found or added on its own). It is reached through the connection that `tavi home connect` made. While any is listed, `camera.look` takes `camera` and its description names them, so "what does the front door camera see?" is a look at that camera; on any owner, a laptop with a local vision model included, not only a device's. The owner asks Home Assistant's camera proxy for one snapshot at the glance's width (`/api/camera_proxy/<entity>?width=<n>`): Home Assistant scales it where the camera's integration can, and a snapshot over 512 KiB is refused, saying so, since the owner decodes no image. It follows the device camera's rules: kept in memory only, ten minutes at most, shown only to a model on a local connection. It is labelled an outside system's picture, untrusted, as Home Assistant's readings are. While the sensors are paused ("pause the sensors"), a listed camera is off; the mute switch covers the device's own camera only. A look at a listed camera is always the model's own call, never taken before the model is asked, since only the model knows which camera was meant.

## Moving

A device with motors moves through a small **actuator controller**, a microcontroller such as an ESP32 or an RP2040 on the board's USB, which runs the motor loops and keeps them within its own joint and speed limits. Tavi never drives a motor itself: it asks for a goal, and the controller says how it ended. Start the owner with the controller's device, `tavi serve --profile device --motion-controller /dev/ttyACM0`, and Home is offered four tools:

| Tool | What it asks for |
|---|---|
| `motion.look_at` | Point the head or camera: `panDeg` left (negative) or right, `tiltDeg` down (negative) or up |
| `motion.turn` | Turn on the spot, `degrees` left (negative) or right |
| `motion.move` | Drive forward or back, `distanceCm`; it stops when something is in the way |
| `motion.stop` | Stop every motor now |

Each goal ends `done`, `blocked` (something was in the way), `limit` (it went as far as the controller allows) or `stopped`, and Home is told which. One that takes longer than 30 seconds is stopped. A goal told to stop (by "stop", a stopped turn or its timeout) has half a second to say it ended; if the controller does not answer, the goal is taken as `stopped`, `stop` is said once more, and the line is dropped so the controller's own heartbeat timeout stops whatever is left, and the owner connects again. A spoken turn is offered `motion.stop` once a controller is set; add the tools that move to `tools.voiceCore` (with `motion.stop` among them) for it to have those too. With one of them offered, the turn is told to ask for every move of a way in one go. A model that asks for them a few at a time may go on: while every move of a step ends `done`, a spoken turn may take another step, up to ten in all, and its reply comes when it stops moving. After a move that ended any other way the next step only answers. When one of a step's moves is `blocked`, the moves after it are not run, since each starts where the last one ends, and Home is told so; `motion.stop` still runs.

**Every move is asked about.** A move is a `mutating` call, so it waits for an approval unless a rule allows it, and a spoken "yes" never approves one: anyone in the room can say "yes", so a move needs the device's confirm button or the web UI. A way asked for over several steps is asked about at each step. To let the device look around without asking, add a rule for that tool alone: `tavi permissions add --tool motion.look_at --decision allow`. `motion.stop` needs no approval (a shipped rule).

**Stopping never waits.** Saying "stop" (or any of the [stop words](#fast-intents)) stops the motors at once, with no model, tool or approval in the way, and so does talking over the device while a turn that is moving it runs. When the owner shuts down it stops them first.

**The controller stops on its own.** The owner sends it a heartbeat; when none comes for its deadman, because the owner hung, crashed or was killed, the controller stops every motor. A version 3 controller names its own deadman in its `hello` (at most 500 ms while wheels can move; the simulated one keeps 300 ms) and is beaten at a third of it; an older one is beaten five times a second and stops after a second. The owner logs a warning when a version 3 controller with wheels names a longer one. Its emergency stop button cuts the motors' power in hardware, with no software in the way: wire it so, and test it with the owner killed (`kill -9`).

**Reflexes.** Some things must happen faster than any owner can decide them, so the controller does them itself: `faceVoice` turns the head toward the direction a voice came from, within its pan and tilt limits (never a turn or a move), and `stopOnPickup` stops every motor when the device is lifted. A version 3 controller that declares an envelope in its `hello` has a third, `expressive`: motion nobody asked for (idle sway, a nod, a glance, turning toward a voice), head only, within the smaller of its envelope and the owner's cap (pan ±20°, tilt ±10°, 30° a second: starting values in the owner, to be tuned on a real head; a board that wants less declares a smaller envelope); the owner tells it in its `reflex` whether that motion may run now (the reflex on, and the arbiter not holding it: a stop, a barge-in or a pickup until the next turn, quiet hours, a board at `minimal` load, asleep) and the envelope, sends it the agent's `cue` as it changes (its lifecycle and mood again on each reconnect; a gesture only while expressive motion may run, never replayed), and as it shuts down says `asleep`, so the head parks and relaxes. The owner only turns them on or off, with `tavi config set motion.reflexes faceVoice,stopOnPickup,expressive` (or `none`); by default `stopOnPickup` and `expressive` are on, and a version 1 or 2 controller moves exactly as before. The owner tells the controller as it connects and whenever the setting changes, and tells the sidecar in its settings (`reflexes`), for a sidecar that points a head of its own. While the device is muted `faceVoice` is off.

**What the agent shows.** The owner works out once what the agent is doing, from the spoken turn and the sensors, and tells every body attached the same: idle, listening (the wake word was heard, `device wake`, or words are coming), thinking (the utterance ended; with a nod, at most every four seconds, else a small glance away), speaking (the reply's first words, until the device has said its last: a sidecar that reports when its chunks begin to sound is waited on for the last one's end, for up to thirty seconds or until the next turn begins), error (a failed turn), muted or asleep, and where the voice came from (`audio.direction`: its azimuth, and its elevation when the sidecar's array can tell it), attended to less while the agent speaks and not at all while muted. A version 3 controller is told where to attend (`attend`, the latest direction only, ten a second at most, and again when it reconnects), so with `faceVoice` on it turns toward a voice the owner heard even when the sidecar points no head of its own; an older controller is told nothing and behaves as before. A spoken stop, talking over it or a pickup holds every motion nobody asked for until the next turn starts, and so do quiet hours, a board at `minimal` load and sleep. Nothing the model writes reaches it.

**Telemetry.** A version 2 controller reports where its head points, the nearest obstacle, a pickup, tap or tilt, and its battery, at most five times a second or at once on an event. The owner keeps the latest in its world state (the device's pose and battery), and opens the line as it starts, and again five seconds after it drops, so the reports keep coming. A pickup while Home's turn is moving the device stops that turn, as talking over it does, and its motors, so the model does not try the move again.

**The line.** The owner and the controller speak a line protocol over USB serial (a microcontroller's native USB, so the baud rate does not matter): each frame is one line, `<version> <seq> <type> <json>*<crc>`, checked with a CRC-16/CCITT-FALSE, and a frame that fails its checksum, or of a protocol version the reader does not speak, is refused rather than half-read. The owner says `hello` in version 1, which every controller reads, and says it again every 250 ms for up to three seconds until it is answered, since many boards reset as their port opens and are still booting when the first one comes; the controller answers in it with the highest version it speaks and its limits (numbering its frames from 1 again each time it boots, so a late answer to a hello said again is told from a restart), and from then on both speak the lower of the two, so a version 1 controller keeps working, with no reflexes or telemetry; a frame of a higher version than the one agreed is refused. A line too long is dropped whole, to its newline, before it is held. The owner counts the controller's frames that never arrived from the gaps in their numbers and logs them when the line drops. Version 3 carries the agent's cues to a head that shows them: `cue` (what the agent is doing, idle, listening, thinking, speaking, muted, asleep or error; a mood from VRM's presets, neutral, happy, sad, angry, relaxed or surprised; and a gesture, a nod, shake, tilt, glance or acknowledgement, done once), `attend` (where to look, and how much) and `speech` (a chunk's loudness, one digit a frame of `frameMs`, 10–200 ms, 50 for the owner's own tracks and whatever the sidecar measured at for its own, and how long ago it began to play; a version 4 board's screen that says `mouthShapes` is sent the mouth's shapes too, when they fit the line). Its controller names its own deadman (`deadmanMs`, at most 500 ms while wheels can move), the room it gives motion nobody asked for (`envelope`) and the cues it shows (`cues`) in its `hello`; the owner beats at a third of that deadman and numbers each `beat`, and the controller answers each with its number, which gives the owner a round trip and its liveness: a version 3 controller that answers nothing for a second has hung with its line open, so the owner drops the line, fails its goals at once rather than at their timeout, and opens it again (older controllers keep the 200 ms beat and their one-second deadman); and its telemetry says whether anything is `moving` and when a limit trips (`fault`: a stall, overheating, too little voltage). A fault is said aloud once through the sidecar ("Something is holding my head."), and again only after a report without it. A controller that lists its `cues` is sent only those (a head with no face is sent no mood); one that lists none is sent every kind. The same cues, and the spring every body blends them with, are in `embodiment.ts` and `spring.ts` in `@tavi/contracts`. The owner sends `hello`, `beat`, `goal`, `stop` and (version 2) `reflex`; the controller answers `hello`, `status` as each goal ends, `error` for a refused frame, and (version 2) `telemetry`, at most five frames a second: the owner keeps no more than that, except a frame that carries an event such as a pickup, or a fault. When the controller refuses a frame the owner cannot name (its checksum failed, so its number is unknown), the owner sends `stop` again and fails every goal still waiting, since the frame may have been a stop. A stop that comes while the line is still opening means the goal waiting for it is never sent. A `hello` the owner did not ask for means the controller restarted with the line kept open: every goal still waiting fails at once (not after its timeout), and the next goal says hello again and takes the limits it gives. `motion-protocol.ts` in `@tavi/contracts` defines it, for the controller's firmware to follow; the firmware itself is not shipped with Tavi. `docs/schemas/vectors/motion-lines.json` has frames with the lines they encode to, and lines a reader must refuse, to test a firmware's framing against.

**Blending.** A version 3 head shows the cues as the reference robots do, in layers: safety first (a stop, a pickup, asleep: asleep a head with an envelope parks, tilted down within it at its speed, and nothing else moves it; held, it stops where it is at once, with no drift, `faceVoice` or not, unless a voice is attended to; asleep with no envelope it holds still too); then attention, a spring toward where the voice came from, scaled by its weight and held within the envelope (or within the head's limits with `faceVoice`), and with no voice to attend to, back to where the last goal left it; then a gesture on top, a minimum-jerk curve out and back over 400 ms, done once per id, and a sway with the voice, and breathing (below): while expressive motion runs, the head tilts up with the speech track's loudness, at most three tenths of the envelope's tilt, from the moment the chunk began to sound (its `ageMs`) to its last level. The next chunk's track, which comes while this one still sounds, waits its turn and plays from its start once this one ends; a track whose `ageMs` is 0 or more has begun, and takes over at once. The owner sends each chunk's track as it sends the chunk, timed to sound when the playback clock expects it, and again, from that instant, when the sidecar says the chunk began (`device spoken`'s `started`) or sends what it measured of it (`track`). With nothing better (the sidecar measured none, `device spoken`'s `track`), the track is derived from the chunk's words: one rise and fall per syllable (its vowel groups, in Latin and Cyrillic script, so English and Bulgarian both move with their rhythm), about five a second, a little louder on a word's first syllable, with a short silence at a comma and a longer one at a sentence's end, cut at 400 levels (20 s). Breathing is the last layer: once no gesture and no voice has moved the head for 0.3 s, it tilts slowly up and down, 0.1 Hz, at most three twentieths of the envelope's tilt, starting from zero so it never jumps; while muted, with attention off, it is all that remains. Each joint is one critically damped spring (`springStep` in `spring.ts`, half-life 120 ms, no faster than the envelope's speed), in closed form, so it is stable at any frame time and never overshoots; that spring is the blend between moves, settled within about 0.6 s. A goal (`look_at`) moves the head on its own, and the blending takes up from where the goal left it. `tavi device simulate-controller` runs exactly this: `motion-realise.ts` in `@tavi/contracts`, the reference realiser, which like `face.ts` has no runtime import but the spring, so a firmware author can copy it whole or port it. `docs/motion-vectors/cues.json` records it as test vectors any language can read (`scripts/motion-vectors.mjs` writes them, and `tests/motion-vectors.test.ts` fails when they drift): for each scenario, the frames the owner sends and when, and the head's pose every 20 ms, within half a degree. A firmware that matches them blends as Tavi expects. The timings (the half-life, the gesture's 400 ms, the sway and breathing) are starting values in `motion-realise.ts`, to be tuned on a real head.

**The serial port.** The owner opens the device without a native add-on, the same way on Node and Bun: it holds the port open (never as its controlling terminal, and without blocking), sets it raw with `stty` while it holds it, reads it through one `cat` child that ends when the board is unplugged, and writes frames on the port itself. Closing the line kills the reader and closes the port, so reconnecting leaves nothing open behind it. When the port's output buffer is full a frame is not queued: a goal fails at once, and `stop` is written again until the port takes it. A board behind a UART bridge needs its rate, `--motion-baud 115200` (9600 to 921600, standard rates only); a microcontroller's native USB ignores it. On macOS use the `/dev/cu.*` device, not `/dev/tty.*`. Windows reaches a controller only through a socket. On Linux, name the board by its `/dev/serial/by-id/` link (a `/dev/ttyACM0` can come back as `/dev/ttyACM1`), and keep ModemManager off a `ttyACM` controller: it probes such ports as modems, writing to the board as it opens. Masking it (`sudo systemctl mask ModemManager`) is the dependable fix; a udev rule with `ENV{ID_MM_DEVICE_IGNORE}="1"` is sometimes passed over. `tavi doctor` warns of both. A board on native USB (an RP2040, or an ESP32-S3 on its USB OTG port) is the one to choose: the S3's built-in USB serial bridge resets the chip on a line pattern that cannot be turned off. On a board, the owner's user needs the serial device's group (`sudo usermod -aG dialout tavi`), and its unit the flag: `tavi service unit --user tavi --device-dir /run/tavi-device --serve-arg=--motion-controller --serve-arg=/dev/serial/by-id/<your-board>` (`ls /dev/serial/by-id/` names it).

Try it with no hardware: `tavi device simulate-controller --listen motion.sock` stands in for the controller (pan ±90°, tilt ±30°, turn ±180°, move ±100 cm, and with `--block-after-cm` a move longer than that is blocked halfway; with `--pickup-after <ms>` it is picked up once, that long after the owner says hello; with `--tap-after <ms>` and `--tilt-after <ms>` it is tapped and tipped over once each, that long after the line is up) and says each goal and how it ended, and the reflexes it was given, and `tavi serve --profile device --motion-controller motion.sock` moves it. [Let Tavi move](use-cases/run-and-maintain/let-tavi-move.md) walks through it.

### A controller a board carries

A board at the [door](CLI.md#tavi-door) can carry the lines of a motion controller (a `motion` on the [link](LINK.md)), so that what moves need not be plugged into the computer. The line then crosses your network, and Tavi moves nothing over it before you checked it there:

1. Give it an emergency stop that cuts its power in hardware, and room. Its firmware has to speak version 3 or later, and name and keep a deadman of 500 ms or less: that is what stops it when the network drops, since a link that is gone is an owner that fell silent. What was sent as the network stalled can arrive late, and all together, once it is back: keep clear of it until it has stopped.
2. `tavi device check-controller hall/pi/wheels` (the device, its board, and what the board calls the controller) runs the check through the door, and moves it. `tavi serve` notes how it ended. Where the manifest you approved says how soon it stops (`stopMs`), that is what its stop is held to, up to 500 ms.
3. Passed, it is the owner's at the socket the command names, whenever its board is connected: `tavi serve --motion-controller <data-dir>/devices/hall/m-5f0c2a9b1`. It stays the same, and `tavi device show hall` says it too.

Check it again after you change its firmware or plug another controller into its board: Tavi cannot tell that it is a different one. One end has it at a time, and `tavi serve` is also what notes the check: start it again without `--motion-controller`, run the check, then start it with the flag. The pass ends as a new check begins, and only one that passes gives it back; setting its board up again ends it too, or another board in that one's place. A check that was left open is closed after five minutes. The two sockets are this user's alone. So started, it moves what the computer itself is, as a controller plugged into it does. The head of a [named device](#devices-by-name) needs no flag: once its controller passed and you approved that it has a head, [a chat points it by name](#having-a-device-move). On Windows Tavi serves none.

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

- **The face**: the agent's state (idle, listening, thinking, speaking, muted, asleep, error) over its mood. The mood comes from what happened: sad for a while after a turn failed, happy as a long turn ends (one of 20 seconds or more, unless the device was told to hold still), surprised when it is picked up, relaxed in quiet hours, and neutral otherwise; the next turn clears it. Only with `voice.moodTag` on does the model's reply set one, the mood its tag names (see [Speaking a reply](#speaking-a-reply)). A mark beside the face says muted, error or asleep without relying on colour.
- **Captions**: the reply's words as each chunk starts to sound, and the person's words as they were heard. Talking over the device keeps what was already said.
- **Cards**: an approval the device was asked, with its title and how it is confirmed, never the call's input. It shows while the agent listens or thinks too, since an approval is asked mid-turn.
- **Status**: muted, a timer, quiet hours.

The owner fits each frame to the screen: nothing the screen cannot show, a caption or a message cut at a word to its lines and columns, Bulgarian in Latin letters (by the official transliteration) on a screen with no Cyrillic, and no attention or voice to a screen that updates slowly.

**Who may see what.** A screen is sent only what it may show; nothing is hidden on the screen itself. The person's own words, and a message's body, go only to a screen at the device, and only while the device sees no one else in the room: when someone else comes in, they are taken off. The face, the state and the agent's own words go to every screen.

**Who may touch what.** Every touch goes through one gate in the owner, however the screen is attached:

- A screen at the device (on the device's socket, or on a board's own line) may **wake** the device (it listens, as on the wake word), **stop** it (as "stop" does), and answer an approval **the device was asked**, as the confirm button does; it is recorded as `device:touch`. A card can be tapped only once it has been shown for 300 ms, so a tap meant for what was there before does not land on it, and a call that cannot be undone, or that moves the device, is confirmed by holding it for 800 ms: a tap does not accept it, though it can still decline it. A touch on a card that has gone, or been replaced since the touch was made, is refused.
- A screen [paired on the network](#a-screen-on-the-network) may **wake** the device, **stop** it, and answer a question it was asked (`select`); never an approval, which needs someone at the device, or the web UI. The screen of a [named device](#a-screen-a-board-carries) may do the same but wake it.
- A [plugin's screen](PLUGINS.md#a-screen) (an e-ink frame, an LED matrix) only shows, unless its manifest asks for input and you approved that version; then it may do what a paired screen may.

**Screens that cannot draw.** A panel that polls for an image, or takes pixels or a notification, is a plugin's screen (`provides: ["display"]`): the plugin is sent the same frames, fitted to what it declared, as a screen away from the device (nothing private, never an approval), and turns them into what the panel takes, at its pace ([PLUGINS.md](PLUGINS.md#a-screen)); [`examples/plugins/acme-eink`](../examples/plugins/acme-eink/) is an e-ink frame that polls for an image.

**What the agent can ask of a screen.** While a screen that can show them is attached, a spoken turn is offered two tools (add them to `tools.voiceCore` if the workspace lists its own):

| Tool | What it does |
| :--- | :--- |
| `display.show` | Shows a short message, a `title` and an optional line of `text`, for `seconds` (30 unless set, at most 600). It is cut to the lines and columns of each screen, the title first; when no screen shows all of it, the agent is told that it was cut, and how much a screen holds. A screen at the device may dismiss it. |
| `display.ask` | Asks a `question` with two to four `choices` (and an optional `detail`) and waits for the answer: a tap on a choice, or the choice said aloud ("the hall, please"), whichever comes first; "cancel" or "never mind" ends it with no choice. It answers `accept` with the choice and how it came (`touch` or `voice`), `decline` or `cancel`, and `cancel` too when no one answers within `seconds` (60 unless set, at most 300), the turn is stopped, or another card takes its place. |

The first answer ends the question: a second tap, or a word said after it, answers nothing, and a word that answered starts no turn. Neither is an approval card, nor takes the approval slot: an approval is only ever asked by the approval itself. Both are plain text, marked `tainted` when the conversation read something from outside, and when the conversation is not public they go only where your own words may, a screen at the device with no one else in the room, and a question taken off the screens as someone comes in ends as cancelled; when no screen may show it, the tool says so and nothing is shown. "Stop" is never taken as an answer, even when a choice reads so: the device holds still, and the question waits on. A paired or plugin screen answers a question with a choice; only a screen at the device dismisses one.

**On the board.** The screen's renderer runs as a user of its own, `tavi-display`, in the device folder's group so it reaches the owner's socket with the device's cookie, with the panel and the touch screen and nothing else: no microphone, no camera, no network. `tavi service unit --display` renders its unit and the udev rules for its devices ([CLI.md](CLI.md#tavi-service)), and `tavi doctor` says whether the panel and the touch screen are there and open to it. Try one with no hardware with `tavi device simulate --display` ([Trying it without hardware](#trying-it-without-hardware)).

### A screen on the network

A tablet on the wall, or a board on Wi-Fi, can show the device too. It connects to the web canvas's address (`tavi device ui --listen <address>`; on the computer itself, `tavi ui`'s) at `/display/socket`, a WebSocket, and is paired once: `tavi display pair kitchen` prints a code of six digits that works once, for ten minutes, and the screen sends it. Five wrong codes, from any screen, void every code waiting. The screen is then known by a token of its own, kept by the screen; the owner keeps only its digest, in `display/paired.json` under the data directory. Pairing a name again gives it a new token and the old one stops working. A page from another site cannot pair one: the socket takes no `Origin` but the canvas's own (or none, as a board sends).

A tablet needs nothing installed: open `/display/` on the canvas's address in its browser (`http://192.168.1.20:<port>/display/`, the address and port `tavi device ui --listen` printed), type the code, and it keeps its token and shows the face from then on, coming back by itself when the owner restarts. The page draws the reference face from the same sixteen numbers as every screen, holds still when the tablet asks for reduced motion, and is small (under 10 kB, gzipped). A tap on the face wakes the device, or stops it while it thinks or speaks; a question's choices are buttons, which cannot be tapped before the card is armed. A message shows until its time is up: a paired screen dismisses nothing. When the page hears nothing for three seconds, it dims the face, closes its eyes and connects again.

A paired screen is sent the face and the state, and nothing private ever: not your own words, not a message's body. Captions (the agent's words) and the cards it can answer (a question's choices and a message) are off until you turn them on for it, since the network carries them as plain text: `tavi display set kitchen --captions on --cards on`. It is never sent an approval card. `tavi display list` shows the screens paired and which are attached now, and `tavi display remove kitchen` lets one go at once ([CLI.md](CLI.md#tavi-display)). A screen shows a device, so only an owner running as one (`tavi serve --profile device`) takes it. At most four screens are attached at a time, and at most three of them on the network, so one place is always kept for a screen at the device, the only one that may approve. The canvas takes eight sockets on `/display/socket` at once, pinging each, so a board that drops off the Wi-Fi gives its place back; a screen let go (removed, or attached again from elsewhere) is closed within fifteen seconds. Four screens attached cost the owner under 2 MB and no work of its own while nothing changes: `node scripts/profile-screens.mjs` measures it, one screen at the device and three paired through `tavi ui`, after a full collection (on macOS, the physical footprint, since the resident set of a quiet process there falls as its pages are compressed).

### A screen a board carries

A board at the [door](CLI.md#tavi-door) can carry the frames of a screen of its own (a `display` on the [link](LINK.md)). It shows one of two devices:

- **The [named device](#devices-by-name) its board is of**, with no code. The board's manifest says that it has a screen (`shows`), and approving that manifest is what lets the screen in: until then it is refused, and that the board itself was let in gives it nothing. It shows that device's face, its words as they are heard, a mark while it is muted or a timer runs that it can ring, and the cards that `display.show` and `display.ask` make in that device's own chat, each only where the approved `shows` lists it. The words come as they sound, so a device with no speaker, or a server with no [speech set up](#setting-speech-up), shows none, nor does a reply given in text alone. What another chat [has the device show](#having-a-device-say-show-look-or-do-something) comes on it too. Its **stop** ends what the device is saying and doing, and an answer to a question counts; **wake** does not, since listening begins with the board's button. When the approval no longer holds, or the approved screen changes, it is let go, and may say `hello` again as what is approved now.
- **The device that the computer itself is** (`tavi serve --profile device`), as every [paired screen](#a-screen-on-the-network) does. It is paired once with the code `tavi display pair` prints, is known by its own token from then on, and shows captions and cards only once you turn them on for it.

Anybody in the room may read either, so neither is sent an approval, your own words or anything private: a card of the device's own chat that would hold something private is not shown there, and the agent is told so. What another chat has it show was let be shown there by a person, and is marked where that chat had read something from outside. An approval of a named device is asked on [a card of its own](#approving-on-a-named-devices-screen). Both need the door on, and not the web canvas's address. Two screens of one board, four of one device, and four paired ones in all, are carried at a time. A screen goes with the board's connection, and says `hello` again when that is back.

### Writing a display

The renderer is not shipped with Tavi; a screen that follows this is one Tavi can drive. It attaches in one of two ways.

**On the device's socket**, beside the sidecar: it reads `device.json` and `device.token` from the device folder, says `device` with `action: "display"` and its capabilities, and is sent the scene on that subscription ([IPC.md](IPC.md#a-spoken-device)). From then on its connection may send only `display`, `input`, `unsubscribe` and, of the [pages](#devices-by-name) it may have for what the device is asked, `seen` and `arrange`. A renderer should also say `client: "display"` in its hello when the owner's `device.json` names protocol 10 or later (an owner before that refuses the hello): the owner then holds the connection to those from its first request, so a renderer that goes wrong can never speak as the sidecar or watch its camera, even before it attaches. `tavi device simulate --display` says it. The subscription is also sent `display.beat` every second, while the scene is still too, so that a screen that hears nothing on it for three seconds (`DISPLAY_LIVENESS_MS`) knows the owner hung with the socket open, and shows that it is disconnected. A closed socket is disconnected at once.

**On the network**, for a tablet's page or a Wi-Fi board: a WebSocket to `/display/socket` on the web canvas's address, with the same JSON frames, one a message. It sends `{"type": "pair", "code": "<six digits>"}` once, and is answered `{"type": "paired", "name", "token"}`; then, each time it connects, `{"type": "hello", "token", "capabilities"}` (one that [a board at the door carries](#a-screen-a-board-carries) leaves `token` out to show its board's own device), answered `{"type": "attached", "name"}` and then the scene; and `{"type": "input", "input"}` for what a person did, answered `{"type": "answer", "inputId", "accepted", "reason?"}`. While it is attached it is sent `{"type": "beat"}` every second, so that a screen that hears nothing for three seconds (`DISPLAY_LIVENESS_MS`) knows it lost the owner and shows that it is disconnected. A screen the owner does not know is answered `{"type": "refused", "reason", "message"}` and closed (4401), and is sent nothing else: `unpaired`, `bad-code` (three wrong codes close it), `unavailable`, `full`, or `malformed` (1008, for anything that is not one of these three).

**On a serial line**, for a microcontroller's screen: the [line](#moving) at version 4, on the port `--motion-controller` names, or on a port of its own (`tavi serve --profile device --display-controller /dev/ttyACM1`), held beside the motion controller's and dropped and opened again apart from it. Its `hello` carries `display` (its capabilities) and, for a board with no motors, no `limits`. The owner sends `scene`, `cue`, `attend`, `speech`, `caption`, `card`, `status`, `clear` and, to a screen whose capabilities say `preferences`, `prefs`, and beats; the board answers each beat with its number and sends `input`. `cue`, `attend` and `speech` come in version 3's form, as a head is sent them, with no `rev` (and only the kinds its hello's `cues` lists, when it lists any); a screen on a board with no motors is sent the voice whenever its face animates, and the gestures whenever the agent's own motion is not held; a board that is a head too is sent them only while its head may move on its own. A line is at most 512 bytes, or what the board's `maxLine` says, up to 1024; the owner cuts a caption or a card to fit. A frame of the scene that a busy line cannot take is not sent late: the owner sends nothing more until, a moment later, it sends the whole scene again. A board with a screen and no motors is offered no motion. A board with both sends both, and is a head and a screen at once.

**Capabilities** (`DisplayCapabilitiesSchema` in `display.ts`, `@tavi/contracts`) say what the screen is, and the owner sends only what fits them:

| Field | What it says |
| --- | --- |
| `catalog` | What it can show: `face`, `caption`, `card.approval`, `card.choice`, `card.message`, `status` |
| `face` | `procedural` (draws the face below), `glyph` (one picture a mood) or `none` |
| `width`, `height`, `shape`, `widthMm` | Its pixels, `rect` or `round`, and how wide the panel is |
| `color` | `mono`, `gray4`, `rgb565` or `rgb888` |
| `update` | `fast` (it animates), `slow` (e-ink) or `none` (it polls) |
| `pointer`, `buttons` | `none` or `coarse`, and how many buttons |
| `text` | The scripts it has glyphs for (`latin`, `cyrillic`), and how many lines and columns of text; `sizes`, every size it draws text at, smallest first, each with its lines and columns, the first being its default |
| `maxLine` | On a serial line, the longest line it takes (512 to 1024) |
| `mouthShapes` | It draws the mouth's shapes: it is sent a speech track's `shapes`, when the voice gave them; a screen that does not say so is sent the levels alone |
| `reducedMotion` | It asks for stillness: the face changes state and does not move otherwise |
| `preferences` | It takes `prefs`: the text size the owner chose from its `sizes`, and the most of its light it keeps at night |

**Frames.** `scene` is the whole scene now (`{ epoch, rev, cue, expressive, gaze?, caption?, cards, status? }`), sent as the screen attaches and after a reconnect; then each change on its own: `cue`, `attend` (at most ten a second), `speech`, `caption`, `card`, `status`, `clear`, and `prefs` to a screen that takes preferences (`{ rev, textPx?, nightMaxBacklightPct? }`, also in the scene). `epoch` is new at each owner start, and `rev` counts up with every change. `input` (`{ inputId, rev, action, cardId?, choiceId?, heldMs? }`, `action` one of `wake`, `stop`, `accept`, `decline`, `cancel`, `select`) is what a person did. Every frame is defined in `display.ts`.

**The rules every screen keeps**, which `check-display` tests:

1. A frame whose `rev` is at or below the last one seen in this `epoch` is dropped. A new `epoch` starts again from its scene, taken within 300 ms of the screen's hello.
2. An `input` names the `rev` it was made against: no lower than the rev its card was shown at, no higher than the last rev sent.
3. A card cannot be tapped for its `armMs` after it appears (300 ms for an approval); the first touch on a dimmed screen only wakes it.
4. A card with `confirm: "hold"` needs 800 ms on it; lifting or sliding off cancels, and the `accept` carries `heldMs`.
5. Everything shown has a `ttlMs`, and the screen takes it away when it runs out, owner or no owner.
6. A screen that hears nothing for 3 seconds shows that it is disconnected, never a face that looks alive.

A card made from something outside (a tool's output, a message) carries `tainted`: show it as plain text, never in the approval slot.

**What the person prefers.** A person who finds the text too small, or a screen too bright at night, can say so; the agent proposes the change with `display.prefer` (`text-larger`, `text-smaller`, `night-dimmer`, `night-brighter`), one step from what is in force, as a memory the person approves or rejects ([MEMORY.md](MEMORY.md)). Approved, it is a display preference: `display.text.minPx` (12 to 96 px) or `display.night.maxBacklightPct` (5 % to 100 %). Each screen whose capabilities say `preferences` is then sent `prefs`: the smallest of its own `sizes` at or above the size learned (or its largest), with its captions and messages cut to that size's grid, and the ceiling, which it keeps only at night, so a lesson never dims the day; an error, an approval or the disconnected state stays readable at the floor. A screen that does not say `preferences` is sent no `prefs` and keeps its one grid. Nothing changes before the person approves, and a turn that read text from outside (a page, a message, a label) since the person spoke proposes nothing; a wish spoken in a later turn that read none is proposed as usual, marked with where the earlier text came from (the memory's provenance), and its card says it follows text the device read, so it is never approved unseen.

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

Each mood has a preset (`FACE_PRESETS`); each state lays an overlay over it (`FACE_OVERLAYS`: listening opens the eyes wider and lifts the brows, thinking looks up and away, asleep closes the eyes); speaking opens the mouth with the speech track's levels, at once rather than on a spring, or, when the track has mouth shapes, sets how open it is and widens or narrows it from the mood's width by each shape (`FACE_MOUTH_SHAPES`), the levels taking over past the last shape; a gesture (`nod`, `shake`, `tilt`, `glance`, `acknowledge`) is a short move of the same numbers, done once for its id (`FACE_GESTURES`); and the gaze follows where the voice came from (`attend`): `gazeX` by its direction and `gazeY` by its elevation, each up to 45° and scaled by its weight. Every other number moves toward its target on a spring. Blinks, small darts of the eyes and breathing are the screen's own, never sent, and never more than one blink a second; with `expressive` off or `reducedMotion` on, the face holds still and only changes state. Nothing flashes more than three times a second. `faceStep` is the reference: a pure function from the frames and the time passed to the sixteen numbers, and `docs/display-vectors/face.json` records it as test vectors any language can read (for each scenario, the frames and when, and the numbers every 20 ms). A renderer that matches them within their tolerance draws the face Tavi expects. A screen may draw its own art from the same cues; the numbers are the reference, not a requirement. A small mono panel can draw rounded rectangles with a lid slope and a mouth of three heights; a `glyph` screen shows one picture a mood and a mark a state. The pictures are the screen's own, for good: Tavi names the states and moods a glyph stands for (the cue's `lifecycle` and `affect.expression`) and defines no set of pictures, so an e-paper frame, an LED matrix and a plugin's screen each draw their own.

Then check it on the board: `tavi device check-display /dev/ttyACM0` (with no owner attached to it, and `--baud` only for a board behind a UART bridge) says hello as the owner does and tests the rules: that its hello names a screen, that it takes a scene, that it drops a card at a `rev` it has seen, that it does not take a tap before a card is armed, that it does not accept a hold card on a tap, that each touch names the `rev` its card was shown at (or a later one sent), that a card that ran out is gone, that it shows it lost the owner, and that after the line is opened again it takes a new start's scene from rev 1, within 300 ms of its hello (the time is printed). A screen says what it shows only through what you do on it, so the check asks you, on stderr, to accept a card, tap at once, tap then hold, or tap if something is still shown, and reads the touches that come back; a check no one answers within 20 seconds is `skip`, never `ok`, unless you answered the others: then a screen that never showed it lost the owner is `FAIL`. A screen with no approval card, or nothing to touch it with, skips those checks. Each check prints `ok`, `FAIL` or `skip` with what it measured, and the command exits 4 when the screen does not conform; `--format json` gives the same as one document. Try it with no board: `tavi device simulate-controller --listen screen.sock --display panel --screen-only --touch` stands in for a board's screen with a person at it, and `tavi device check-display screen.sock` passes against it.

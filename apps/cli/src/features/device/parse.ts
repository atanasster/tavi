import { isIP } from "node:net";

import {
  BoardCableSchema,
  CAMERA_CODE_TEXT_MAX,
  DEVICE_CLOCK_ADVANCE_MAX_MS,
  DEVICE_QOS_LEVELS,
  DeviceClockTimeSchema,
  type DeviceRuleAsked,
  type HardwarePayload,
  PERMITS,
  type Permit,
  SENSOR_EVENTS,
  SETTING_LEVELS,
  type SettingLevel,
  type SettingValue,
  gatewayOf,
  HOME_POWER,
  HOME_SHOWS,
  type HomeShow,
  DEVICE_MISSED_DAYS,
  DEVICE_MISSED_DAYS_MAX,
  DEVICE_PAGE_ID_MAX,
  isPageName,
  FAULT_KEEPS,
  FAULT_LEVELS,
  type FaultKeep,
  type FaultLevel,
} from "@tavi/contracts";
import { isLocale, SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";

import { DATA_DIR_DEFAULT_HELP } from "../../shared/data-directory.js";
import { UsageError, choicesFlag, dataDirectoryFlag, integerFlag, parseFlags } from "../../cli/argv.js";
import type { ParsedCommand } from "../../cli/parse.js";
import { OTHER_KINDS } from "../sensor/parse.js";
import { DEVICE_UI_IDLE_EXIT_MINUTES } from "../ui/parse.js";
import { SIMULATED_SCREEN_CAPABILITIES, SIMULATED_SCREENS, type SimulatedScreenName, touchOf } from "./display-sim.js";
import { RULE_EVENT_WORDS, RULE_FLAGS, ruleSaid } from "./rule-words.js";
import { sensorOf } from "./sensors.js";
import { SERIAL_BAUD_RATES } from "./serial-line.js";

/** `tavi device setup|test-mic|test-speaker|status|simulate|simulate-controller|simulate-qos|simulate-clock|check-controller|check-display|check-sidecar|check-manifest|ui`: a spoken device's own checks, run on the device. `add` to `remove`: the devices an ordinary owner serves by name. */
const DEVICE_ACTIONS = [
  "setup",
  "test-mic",
  "test-speaker",
  "status",
  "simulate",
  "simulate-controller",
  "simulate-qos",
  "simulate-clock",
  "check-controller",
  "check-display",
  "check-sidecar",
  "check-manifest",
  "check-link",
  "add",
  "pair",
  "list",
  "show",
  "approve",
  "rename",
  "area",
  "about",
  "purpose",
  "belongs",
  "speech",
  "shows",
  "pages",
  "button",
  "permit",
  "rule",
  "setting",
  "approvals",
  "away",
  "faults",
  "plug",
  "describe",
  "replace",
  "forget",
  "remove",
  "join",
  "ticket",
  "waiting",
  "accept",
  "decline",
  "ui",
] as const;
type DeviceActionName = (typeof DEVICE_ACTIONS)[number];
/** What `tavi device simulate-qos` takes: a level, or `board` for the board's own reading. */
const SIMULATED_QOS_CHOICES = [...DEVICE_QOS_LEVELS, "board"] as const;
/** The actions `tavi device` runs itself: `ui` is `tavi ui`'s. */
type DeviceAction = Exclude<DeviceActionName, "ui">;

/** The checks that take one path: a board's line, or a manifest's file. */
const ONE_PATH_ACTIONS: ReadonlySet<string> = new Set<DeviceActionName>(["check-controller", "check-display", "check-manifest"]);

/** What each command on the devices served by name takes, in order. */
const NAMED_DEVICE_ARGUMENTS: Readonly<Record<string, readonly string[] | undefined>> = {
  add: ["the device's id"],
  pair: ["the device's id"],
  rename: ["the device's id", "its new name"],
  approvals: ["the device's id", "on or off"],
  away: ["the device's id"],
  faults: ["the device's id"],
  show: ["the device's id"],
  approve: ["the device's id"],
  area: ["the device's id"],
  about: ["the device's id"],
  purpose: ["the device's id"],
  belongs: ["the device's id"],
  speech: ["the device's id"],
  shows: ["the device's id"],
  pages: ["the device's id"],
  permit: ["the device's id"],
  rule: ["the device's id"],
  setting: ["the device's id"],
  button: ["the device's id", "the button"],
  plug: ["the device's id", "the port its board is on"],
  describe: ["the device's id", "the board", "its description's file"],
  replace: ["the device's id", "the board to replace"],
  forget: ["the device's id", "the board to forget"],
  remove: ["the device's id"],
};
/** Those that take a unit, by the start of its id. */
const UNIT_ACTIONS: ReadonlySet<string> = new Set<DeviceActionName>(["accept", "decline"]);
/** Those whose second word is one of the device's boards. */
const BOARD_SECOND: ReadonlySet<string> = new Set<DeviceActionName>(["approve", "describe", "replace", "forget"]);
/** What more some of them take. */
const NAMED_DEVICE_OPTIONAL: Readonly<Record<string, readonly string[] | undefined>> = {
  approve: ["one of its boards"],
  area: ["the place"],
  about: ["what it is, in your words"],
  purpose: ["what it is for"],
  belongs: ["household, or a person"],
  button: ["what it asks"],
  setting: ["the setting", "its value"],
  away: ["after how many days"],
  faults: ["one of its lists", "how much it matters"],
};

/** How long `test-mic` listens by default, and at most, in seconds. */
export const DEFAULT_MIC_TEST_SECONDS = 3;
/** What the kind of what the rooms draw is called in a terminal. */
export const POWER_SAID = "power";
const MAX_MIC_TEST_SECONDS = 30;
/** The most WAV files one `simulate` takes. */
const MAX_SIMULATED_UTTERANCES = 50;
const APPROVALS = ["button", "voice", "no", "tap", "hold", "stale-tap"] as const;
/** The approvals answered on the simulated screen: they need one. */
const SCREEN_APPROVALS: readonly string[] = ["tap", "hold", "stale-tap"];

/** @public Read through the module namespace by test/cli/usage-text.test.ts, which checks every command's usage. */
export const DEVICE_USAGE = `tavi device <action> [options]

A spoken device: a small board running tavi serve --profile device, with a
sidecar (tavi-device) that hears and speaks. Run these on the device. The
rest, from add to decline, are for any tavi: devices it serves by name, each
in its own chat.

Actions:
  setup                      Make the device folder the owner and the sidecar
                             share (0750, its group the sidecar's), and fetch
                             the speech models a manifest lists, each checked
                             against its SHA-256 before it is kept
  test-mic                   Listen for a few seconds and say how loud it was.
                             Nothing is written to disk
  test-speaker               Play a short tone
  status                     The device folder, its endpoint, whether the owner
                             answers on it and how it takes turns, and which
                             models are in place
  simulate <wav>...          Talk to the owner as the sidecar would, with no
                             microphone, speaker or models: each WAV is heard
                             by the transcript beside it (hello.wav: hello.txt)
                             and the device's replies are written as WAVs. A
                             sensor:<event> among them (sensor:person.appeared,
                             sensor:person.left, sensor:gesture.wave,
                             sensor:mute.on, sensor:mute.off, or any sensor
                             kind, such as sensor:audio.direction) is what the
                             device's sensors report, in its place; touch:wake
                             or touch:stop is a tap on the simulated screen
                             (--display)
  simulate-controller        Stand in for the device's actuator controller on a
                             socket, until stopped (Ctrl-C): tavi serve
                             --motion-controller <socket> moves it, and it says
                             each goal and how it ended. It speaks motion
                             protocol 3 (--protocol): it reports its pose,
                             takes the owner's reflexes and shows its cues;
                             with --display it is a version 4 board with a
                             screen, which keeps the rules a screen keeps
  check-controller <path>    Check a motion controller's firmware on the board
                             (a serial device, a simulated controller's
                             socket, or <device>/<board>/<controller> for one
                             that a board at the door carries, which is moved
                             only once it passed) against the protocol: the
                             handshake, a
                             beat's round trip, a stop's, garbage on the line,
                             a new goal mid-move and the deadman, with the
                             numbers measured. It moves the head slowly within
                             the limits the controller declares (a board with
                             no head is turned, or driven a little: give it
                             room); run it with no owner attached
  check-display <path>       Check a screen on its line (a serial device, or a
                             simulated board's socket) against the rules every
                             screen keeps: the hello, a scene, a stale frame,
                             arming, a hold, expiry, silence and a reconnect.
                             It asks you to touch the screen as it goes; a
                             check no one answers is skipped. Run it with no
                             owner attached
  check-sidecar              Check a sidecar against the device endpoint, as
                             the owner's side of it: it opens the endpoint in
                             the device folder (stop the owner first) and
                             answers from a script, with no data or model: the
                             handshake, settings first, a refused call, a turn
                             and its spoken reports, the board's load, a cue, a
                             capture, a reconnect and an approval. It asks you
                             to speak to the device as it goes
  check-link [<address>]     Hold a board's firmware to the link that boards speak
                             to this computer by: it stands in for the door,
                             says what to set the board up with, and then uses
                             each thing the board has. With --join, a unit is
                             joined for the check, at that address or found on
                             your network; with --cable, a board on that serial
                             port is checked. Stop tavi door serve first
  check-manifest <file>      Check a device's manifest (what it declares of
                             itself, which its maker builds into it) as a
                             server reads it: its size, its canonical form,
                             its schema, and that it holds nothing a household
                             gives a device. It prints what the device
                             declares and the manifest's digest
  simulate-qos <level>       Force the board's load the sidecar is told:
                             normal, conserve or minimal, or board to go back
                             to the board's own reading. Only an owner started
                             with --simulate (or TAVI_SIMULATE=1) takes it
  simulate-clock --set <time> | --advance <ms> | --reset
                             Step the owner's clock: set it to an ISO time
                             with its offset, or move it forward. Quiet hours,
                             the prompt's local time, debounce and caps
                             follow; timers keep real time. --reset goes
                             back to real time and forgets the step. Only an
                             owner started with --simulate takes it
  add <id> [--name <name>]   Serve a device by name, on any tavi serve: it
                             speaks in an ordinary chat of its own, titled
                             with its name, can do what a typed chat can
                             (tools.voiceCore, once set, limits it), and
                             approves nothing until you let it (approvals). It
                             gets a device folder of its
                             own, <data-dir>/devices/<id>, for its sidecar,
                             open at once while tavi serve runs
  pair <id>                  A code for one of your home's boards to join the
                             device with, over the network. It is good for ten
                             minutes and one board; five wrong ones in a row
                             void it. tavi serve must be running and the door
                             on (tavi door on)
  list                       The devices served by name, their folders,
                             whether the owner answers there, and what each
                             says it is
  show <id>                  One of them: its boards, and what each says it is,
                             declares and offers, with what changed since you
                             approved it
  approve <id> [<board>]     Approve what a device, or that board of it, says
                             it is. Until you do, nothing it declares is used;
                             what you approved stays in force while a change
                             waits
  rename <id> <name>         Call a device something else. Its id, folder and
                             chat stay; the chat takes the name when the
                             device next speaks, unless you retitled it
  area <id> [<place>]        Say which room a device stands in, by any of its
                             names; one that is new is added to the home's. With
                             no place, that it stands nowhere in particular
  about <id> [<sentence>]    Say what a device is in your own words, kept beside
                             its maker's sentence; with none, it is taken away.
                             Other chats read it to know what the device is; how
                             it answers is its purpose, below
  purpose <id> [<text>]      What a device is for and how it answers, which is
                             read with everything said to it from the next thing
                             on. With none, says it; with "", clears it
  belongs <id> [household|<person>]
                             Whose a device is, and with that whose memory,
                             reminders and accounts it answers from: household for
                             a shared room, or a person by name. With neither,
                             says whose it is. Its purpose then begins empty,
                             unless --keep-purpose hands it on
  speech <id> [--language en|bg|home] [--voice <name>|home] [--tools <a,b>|home]
                             The language a device says things in by itself and
                             has typed words answered in (what you say to it is
                             answered in the language you said it in), the voice
                             it speaks with, and the only tools its chat may use,
                             each home for as the rest of your home. With none of
                             them, says how they are and which voices there are
  shows <id> [--kinds <a,b>|none] [--asked <a,b>|none]
                             What of your home its screen shows, each
                             kind by itself: temperature, humidity, co2, noise,
                             doors, alarms, presence (who is in now) and
                             presence-day (and when somebody was, over the last
                             day), lights (those of its room, which a touch
                             screen switches), power (what the home and each room
                             draw by their meters), and what else a device of
                             yours measures, as of:soilMoisture. --kinds are there always, and
                             --asked for five minutes once somebody asks the
                             device about them. Nothing until you say so, since
                             anyone in the room can read it, and a kind in
                             neither is never sent to it. With no flag, says
                             which they are
  pages <id> [--page <number> --name <name>|none | --remove <number>]
                             The pages on its screen of what somebody asked it
                             for, each with its number and what is on it. With
                             --name, call one something, or nothing again; with
                             --remove, take it off: "put it back", said to the
                             device within ten minutes, brings it back
  button <id> <button> [<question>]
                             Give a button of its boards something to ask in
                             the device's chat, as if you had typed it, once
                             it is held for 0.3 s and let go; with no question
                             it asks nothing. Such a press approves nothing
  away <id> [<days>|never] [--keep on|off]
                             For a device that comes and goes, such as one in a
                             car: after how many days away your heartbeat tells
                             you, 1 to ${String(DEVICE_MISSED_DAYS_MAX)}, once until it was here again, or never.
                             It is ${String(DEVICE_MISSED_DAYS)} until you say. The heartbeat has to be on
                             (tavi heartbeat on). --keep off keeps nothing of
                             what it said once tavi serve stops, and deletes
                             what is kept, and so it does for a device that says
                             which faults it has. With neither, says how they are
  faults <id> [<list> <info|warn|critical|default>] [--board <board>]
       [--keep month|year]
                             The faults a device says it has, by the lists its
                             description names, each with when it was read.
                             With a list, say how much a new one in it matters:
                             info tells nobody, warn is told by your heartbeat,
                             critical has it look at once within its hours, and
                             default is as its maker says. --keep: how long a
                             fault is kept once it is gone (default: month)
  permit <id> [--to <who> --can see,read,faults,operate,look,presence,configure|none]
                             Say what the chats of an admin (their name), or the
                             chat of another device (its name or id), may be told
                             of it: that it is there, what it measures, and
                             whether it senses somebody there. An admin who adds a
                             device may read it; the rest is yours to say. Somebody
                             of the household who is no admin can be let hear of
                             its faults alone, each by its day. With no --to, says
                             how it is
  rule <id> [--when <event> <what it does> [--while <test>] | --remove <rule>]
                             Have something that happens at a device set
                             something off with no model asked. The event:
                             ${RULE_EVENT_WORDS.slice(0, 5).join(", ")},
                             ${RULE_EVENT_WORDS.slice(5).join(", ")}. What it does, one of
                             --ask <words> (its own chat, not for a button: that
                             is device button), --tell <chat or device> --words <words>,
                             --say or --show <device> --words <words>,
                             --call <device>/<tool> [--input <json>], and
                             --stop <device>, which ends what that one says and
                             does. The test: "<device>/<reading> above <n>" (or
                             below), "<device> somebody" (or nobody). With no
                             flag, says which rules there are
  setting <id> [<setting> [<value>]] [--board <board>] [--pin|--unpin] [--level <level>]
                             What a device is set to, such as its volume: the value
                             it says is in force, what is wanted where that is
                             another, and what each takes. With a value, sets it; a
                             device that is away has it once it is back. --pin holds
                             it to that when it is changed at the device
  approvals <id> on|off      Whether a device with a screen may approve what
                             waits for you, with its buttons: changes to your
                             own reminders and to-dos, and nothing else. Off
                             until you turn it on, since anyone in the room
                             can press them
  plug                       The serial ports of this computer that a new board may
                             be on, and the new boards that a board of a device
                             carries, as <id>/<board>/<name>
  plug <port>                See which board is on that port. It waits for you as a
                             unit does: tavi device accept, or decline. Opening a
                             port restarts many boards
  plug <id> <port>           Say that a board of the device is plugged into this
                             computer, on that serial port, such as
                             /dev/cu.usbmodem1101 or a link in
                             /dev/serial/by-id: it needs no code, and the door
                             may be off. tavi door serve reads it. macOS and
                             Linux only. Or that another board carries it, as
                             <id>/<board>/<name>, with the door on
  describe <id> <board> <file>
                             Hand over the description of a board that cannot
                             send its own, such as an Uno: its description's file.
                             You approve it as any other
  describe <unit> <file>     The same, for a board that waits
  replace <id> <board> [--sounding]
                             A code for a new board to take the place of one,
                             with what you approved of it
  forget <id> <board> [--sounding]
                             Take one board out of a device: it is let go at
                             once, and has to be paired again to come back
  remove <id> [--sounding]   Serve a device no longer: its endpoint closes at
                             once. Its chat stays. While an alarm of its sounds,
                             replace, forget and remove ask for --sounding
  join [<address>]           Bring in a unit, a board with an id of its own that
                             is new or was reset: it is found on your network, or
                             is at that address, or on a cable (--cable). It asks
                             for the setup code on its label and, when the unit
                             has none, for a network. Then it waits for you. On a
                             cable, type new for another code when the label is
                             lost. One that lost its network is given another and
                             stays in your home
  ticket                     What one unit, a board with an id of its own, joins
                             your home with: this server's id, your home's root
                             and a token, good once and for ten minutes. For a
                             program that hands it to the unit
  waiting                    The units that joined with one and wait for you to
                             say what each is to be, with what each says it is;
                             and those whose person picked this Tavi on their
                             screen, which ask for their code to be typed
  accept <unit>              Let a unit in as a device of its own, or with
                             --into as a board of one there is, and approve what
                             it says it is. In the place of a board whose alarm
                             sounds, under another name, only with --sounding
  decline <unit>             Turn a unit away: it has to join again to come back.
                             One that only asks is not listed for ten minutes
  ui                         The web UI for setup and approvals, as tavi ui
                             --print-url --idle-exit 15: it prints the sign-in
                             link and stops once no tab has been open for 15
                             minutes. On 127.0.0.1: from a phone or laptop,
                             forward the port over SSH (ssh -L)

Options:
  --device-dir <path>        The device folder (default: TAVI_DEVICE_DIR, else
                             <data-dir>/device)
  --name <name>              (add) What to call the device, and its chat, in
                             any script (default: its id)
  --board <name>             (plug) What to call the board, or the one that is
                             on another port now (default: cable, cable-2, …);
                             (setting) which board, where several have it
  --level <level>            (setting) Who may change it: ${SETTING_LEVELS.slice(0, 2).join(" (a chat you let), ")} (you are
                             asked each time), ${SETTING_LEVELS.slice(2).join(" or ")} (at the device alone).
                             Never looser than its name or its maker asks for
  --pin, --unpin             (setting) Hold what was chosen here though it is
                             changed at the device, or do so no more
  --area <place>             (accept) The room the device stands in; added when
                             it is new
  --about <sentence>         (accept) What it is, in your words
  --belongs household|<person>
                             (accept) Whose it is: see belongs
  --cable <port>             (join, check-link) The serial port the unit or the
                             board is plugged into, such as
                             /dev/cu.usbmodem1101. macOS and Linux only
  --join                     (check-link) Join the unit for the check, by its
                             setup code, as device join does
  --network <name>           (join, check-link) The Wi-Fi network the unit is to be on; its
                             password is asked for, and kept by the unit alone
  --digest <hex>             (approve, accept) Only the one whose digest begins so, as
                             show prints it: not one that came since
  --lang <en|bg>             (button) The language of the question
  --tap                      (button) A press shorter than a second asks it,
                             and not one held
  --keep <on|off>            (approve, accept, away) Whether the last value of
                             each reading of a device that comes and goes is
                             kept, so that it is known while it is away, and
                             the faults of one that says which it has
                             (default: on)
  --marked                   (approve, accept) You have looked at the texts that read
                             like an instruction or hide characters
  --group <name>             (setup) The sidecar's group, given the folder
  --manifest <file>          (setup, status) A JSON list of models:
                             {"models":[{"name","url","sha256","file"}]}
  --decisions                (status) The owner's last sensor decisions in
                             words, such as "14:02 someone arrived: greeted",
                             from decisions.jsonl in the owner's state folder
  --models <path>            (setup, status) Where the models are kept
                             (default: /var/lib/tavi-device/models)
  --seconds <n>              (test-mic) How long to listen, 1-${String(MAX_MIC_TEST_SECONDS)} (default: ${String(DEFAULT_MIC_TEST_SECONDS)})
  --alsa-device <name>       (test-mic, test-speaker) The ALSA device, such as
                             plughw:1,0 (default: the system's default)
  --out <path>               (simulate) Where the device's speech is written
  --approve <button|voice|no|tap|hold|stale-tap>
                             (simulate) How an approval is answered: the
                             confirm button, a spoken yes (only what voice may
                             approve), or no (default: no); with --display, on
                             the screen: a tap (refused on a card held to
                             confirm, then declined), a hold of 800 ms, or a tap
                             on a card already replaced and then a hold
  --display <panel|round|mono|eink>
                             (simulate) Attach a simulated screen beside the
                             sidecar, on a connection of its own: a touch
                             panel, a round one, a 2x16 character display or
                             an e-ink frame. Each frame it is sent is written
                             in the transcript, [screen] lines.
                             (simulate-controller) The board's own screen, on
                             its line: it speaks protocol 4 and prints what
                             the screen shows
  --interrupt-after <n>      (simulate) Speak the next WAV over a reply once it
                             has said n chunks (barge-in)
  --script <file.json>       (simulate) A script in place of the WAV files: a
                             JSON array of steps. A sensor step is
                             {"say": "sensor:<event>"} or {"sensor": kind},
                             with, optionally, "data", "confidence",
                             "source", "ageMs" and "ttlMs". A speech step is
                             {"say": WAV} with, optionally, "lang" (the
                             language it was heard in), "over" ({"say": WAV,
                             "chunk": n, "chars": n, "speechMs": n}: speech
                             over the reply, mid-chunk), "spoken" (now, late or none: when the
                             device reports how far it got) and "timing" (the
                             engine's endpointMs, sttMs, firstAudioMs, flushMs)
  --camera <picture>         (simulate) A JPEG or PNG the device's camera "sees":
                             what camera.look is answered with, with its size
                             and the zone asked for
  --camera-delay <ms>        (simulate) Answer each picture this late: a slow
                             camera (over 5000 is not waited for)
  --camera-age <ms>          (simulate) Say each picture was this old when sent
                             (over 2000 is not shown)
  --camera-code <text>       (simulate) A QR code the camera reads in view, what
                             camera.look read: "code" is answered with
  --cues                     (simulate) Print each cue the owner sends the
                             device's own body (device.cue), as a light ring or
                             a head would show it
  --measured-track           (simulate) Send each reply chunk's loudness,
                             measured of the audio made for it, as it begins
                             to sound (device spoken's track)
  --partials                 (simulate) Send what the recogniser hears of each
                             utterance before it ends (device partial)
  --within <ms>              (check-sidecar) How long each step is waited for
                             (default: 30000); (simulate) how long the owner
                             may send nothing in a turn (default: 60000, or
                             the first-byte wait of a local chat model)
  --unattended               (check-sidecar, check-link) Nobody is at the device:
                             what needs a person is skipped, unless the sidecar
                             does it of itself, as tavi device simulate does
  --listen <socket>          (simulate-controller) The socket to listen on
  --listen <address>         (ui) Serve on this address of the device, for a
                             phone on the same network, instead of 127.0.0.1
  --listen <address>         (check-link) Listen on this address of the computer
                             (default: those it has on home networks)
  --port <n>                 (ui) Listen on this port (default: any free one);
                             (check-link) the same (default: 9443, the door's)
  --block-after-cm <n>       (simulate-controller) Block a move longer than n cm
                             halfway, as something in the way would
  --pickup-after <ms>        (simulate-controller) Be picked up once, this long
                             after the owner first says hello: it stops what it
                             is doing (stopOnPickup) and reports the pickup
  --tap-after <ms>           (simulate-controller) Be tapped once, this long
                             after the line is up, and report it
  --tilt-after <ms>          (simulate-controller) Be tipped over once, this
                             long after the line is up, and report it
  --baud <rate>              (check-controller, check-display, check-link, plug,
                             join) The serial line's rate, for a board behind a UART bridge
                             (native USB ignores it); for plug, 115200 unless
                             the sketch says another
  --reboot                   (check-controller) Also check a reset mid-goal:
                             press the board's reset button when asked
  --into <id>                (accept) The device the unit is to be a board of
  --replace <board>          (accept) With --into: the board whose place it
                             takes, with what you approved of that one
  --protocol <1|2|3|4>       (simulate-controller) The protocol version it
                             speaks (default 3: it shows the agent's cues on
                             its head, 4 with --display); 2 or 1 stands in for
                             an older board
  --screen-only              (simulate-controller) With --display: a screen
                             and no head or motors (its hello names no limits)
  --touch                    (simulate-controller) With --display: a person at
                             the screen, who accepts each card once it is
                             armed (holding one that asks) and taps it when it
                             shows it lost the owner
  --format <text|json>       Output format (default: text)
  --data-dir <path>          Data directory (${DATA_DIR_DEFAULT_HELP})
  -h, --help                 Show this help

test-mic and test-speaker use ALSA's arecord and aplay (alsa-utils), on Linux.
`;

export interface DeviceCliOptions {
  readonly action: DeviceAction;
  /** (add, rename, remove) The device served by name, and (add, rename) what it is called. */
  readonly deviceId?: string;
  readonly deviceName?: string;
  /** (check-link) The unit is joined for the check, and the port to listen on. */
  readonly joins?: true;
  readonly linkPort?: number;
  /** (join, check-link) Where the unit answers, and the network it is to be on. */
  readonly unitAddress?: string;
  readonly networkName?: string;
  /** (approve, plug, describe, replace, forget, ticket, accept) One of its boards. */
  readonly deviceBoard?: string;
  /** (plug, join, check-link) The serial port it is on. */
  readonly port?: string;
  /** (accept, decline) The start of a unit's id; (accept) the device it is to be a board of, and the board whose place it takes. */
  readonly unit?: string;
  readonly into?: string;
  readonly replaces?: string;
  /** (area, accept) Where it stands. */
  readonly deviceArea?: string;
  /** (speech) How it speaks, and the only tools its chat may use; null for as the rest of the home. */
  readonly speaks?: Omit<Extract<HardwarePayload, { readonly action: "speech" }>, "action" | "id">;
  /** (shows) What its screen shows of the home's sensors; absent, it is only said. */
  readonly shows?: readonly HomeShow[];
  /** (shows) What it shows of them only when it is asked. */
  readonly showsAsked?: readonly HomeShow[];
  /** (belongs, accept) Whose it is: `household`, or a person's id or name. */
  readonly deviceBelongs?: string;
  /** (about, accept) What it is, in the household's words. */
  readonly deviceAbout?: string;
  /** (purpose) What it is for; empty clears it. */
  readonly devicePurpose?: string;
  /** (belongs) Its purpose goes with it. */
  readonly keepPurpose?: true;
  /** (permit) Whose chats, and what they may be told; none with an empty list. */
  readonly permitTo?: string;
  readonly permits?: readonly Permit[];
  /** (rule) The rule to make, or the id of the one to take away. */
  readonly rule?: DeviceRuleAsked;
  readonly removesRule?: string;
  /** What changes of one of its pages, by its number. */
  readonly pageChange?: PageChange;
  /** (setting) The one to show, or to change. */
  readonly setting?: {
    readonly setting: string;
    /** It is changed, and not only shown. */
    readonly changes: boolean;
    readonly board?: string;
    readonly value?: SettingValue;
    readonly pinned?: boolean;
    readonly level?: SettingLevel;
  };
  /** (button) The button, what it asks, in which language, and that a short press asks it. */
  readonly deviceButton?: string;
  readonly question?: string;
  readonly questionLang?: Locale;
  readonly tap?: true;
  /** (approve, accept) The start of the digest of the one the person looked at. */
  readonly digest?: string;
  /** (forget, remove) Also while an alarm of its sounds. */
  readonly sounding?: true;
  /** (approve, accept) The person saw the texts that are marked. */
  readonly marked?: true;
  /** (away) After how many days away its person is told; null for never. */
  readonly missedAfterDays?: number | null;
  /** (approve, accept, away) Whether what it said last is kept. */
  readonly keepsSaid?: boolean;
  /** (faults) One of its lists and how much a new fault in it matters, null for as its maker says; and how long one that is gone is kept. */
  readonly faultList?: { readonly list: string; readonly level: FaultLevel | null };
  readonly keepsFaults?: FaultKeep;
  /** (approvals) Whether that device may approve on its screen. */
  readonly deviceApprovals?: boolean;
  readonly deviceDirectory?: string;
  readonly group?: string;
  readonly manifest?: string;
  readonly modelsDirectory?: string;
  readonly seconds?: number;
  readonly alsaDevice?: string;
  /** (simulate) The WAV files, in order. */
  readonly utterances?: readonly string[];
  /** (simulate) A script of steps (`readSimulatorScript`), in place of `utterances`. */
  readonly script?: string;
  readonly outDirectory?: string;
  readonly approve?: (typeof APPROVALS)[number];
  readonly interruptAfter?: number;
  /** (simulate) Print each cue the owner sends the device's own body. */
  readonly cues?: true;
  /** (simulate) Send each reply chunk's loudness, measured of its audio, as it begins. */
  readonly measuredTrack?: true;
  /** (simulate) The picture the simulated camera sees. */
  readonly camera?: string;
  /** (simulate) How late the simulated camera answers, and how old it says its picture was. */
  readonly cameraDelayMs?: number;
  readonly cameraAgeMs?: number;
  /** (simulate) The text of a QR code the simulated camera reads in view. */
  readonly cameraCode?: string;
  /** (simulate) A simulated screen beside the sidecar; (simulate-controller) the board's own screen, on its line. */
  readonly display?: SimulatedScreenName;
  /** (simulate-controller) The socket it listens on; (check-link) this computer's address to listen on. */
  readonly listen?: string;
  /** (simulate-controller) A move longer than this is blocked halfway. */
  readonly blockAfterCm?: number;
  /** (simulate-controller) Picked up once, this long after the owner first says hello. */
  readonly pickupAfterMs?: number;
  /** (simulate-controller) Tapped once, and tipped over once, this long after the owner first says hello. */
  readonly tapAfterMs?: number;
  readonly tiltAfterMs?: number;
  /** (simulate-controller) The protocol version it speaks (default 3, or 4 with a screen); 2 keeps the one before cues. */
  readonly protocol?: number;
  /** (simulate-controller) With `display`: a screen and no head or motors. */
  readonly screenOnly?: true;
  /** (simulate-controller) With `display`: a simulated person at the screen, who does what check-display asks. */
  readonly touch?: true;
  /** (check-controller, check-display) The board's serial device or socket, its line's rate, and (check-controller) whether to check a reset. */
  readonly controllerPath?: string;
  readonly baud?: number;
  readonly reboot?: true;
  /** (check-manifest) The file it is in. */
  readonly manifestFile?: string;
  /** (status) The owner's last sensor decisions in words, from `decisions.jsonl`. */
  readonly decisions?: true;
  /** (simulate) Send partial transcripts before each utterance. */
  readonly partials?: true;
  /** (simulate-qos) The level to force, or `board` for the board's own reading. */
  readonly qosLevel?: (typeof SIMULATED_QOS_CHOICES)[number];
  /** (simulate-clock) The time to set the owner's clock to, ISO with its offset. */
  readonly clockSet?: string;
  /** (simulate-clock) How far to move the owner's clock forward, in milliseconds. */
  readonly clockAdvanceMs?: number;
  /** `simulate-clock --reset`: back to real time, the step forgotten. */
  readonly clockReset?: true;
  /** (check-sidecar) How long each step is waited for, and whether nobody is at the device. */
  readonly withinMs?: number;
  readonly unattended?: true;
  readonly format?: "text" | "json";
  readonly dataDirectory?: string;
}

/**
 * `tavi device ui`: `tavi ui --print-url --idle-exit 15`, on 127.0.0.1 unless `--listen` names one address of
 * the device (checked against its interfaces when it starts). An unspecified address is refused: the page's one
 * origin is the address it is served on.
 */
function deviceUi(flags: ReadonlyMap<string, string>): ParsedCommand {
  const listen = listenAddressOf(flags.get("--listen"));
  const raw = flags.get("--port");
  const port = raw === undefined ? undefined : integerFlag(raw, { min: 0, max: 65_535 }, "--port must be a port number", DEVICE_USAGE);
  return {
    command: "ui",
    ui: {
      printUrl: true,
      idleExitMinutes: DEVICE_UI_IDLE_EXIT_MINUTES,
      ...(port === undefined ? {} : { port }),
      ...(listen === undefined || listen === "127.0.0.1" ? {} : { lanAddress: listen }),
      ...dataDirectoryFlag(flags),
    },
  };
}

/**
 * `--listen`'s address as the system writes it (an IPv6 one lower-case and compressed), so it is compared with the
 * device's own; an unspecified or link-local one is refused, as no phone could open it.
 */
function listenAddressOf(listen: string | undefined): string | undefined {
  if (listen === undefined) return undefined;
  const refused = new UsageError("--listen must be one IP address of this device, such as 192.168.1.20", DEVICE_USAGE);
  const family = isIP(listen);
  if (family === 0 || listen.includes("%")) throw refused;
  const address = family === 6 ? new URL(`http://[${listen}]/`).hostname.slice(1, -1) : listen;
  if (address === "0.0.0.0" || address === "::" || address.startsWith("169.254.") || /^fe[89ab][0-9a-f]:/.test(address)) throw refused;
  return address;
}

/** What `device speech` is told of each: `home` is as the rest of the home. */
function speechOf(flags: ReadonlyMap<string, string>): DeviceCliOptions["speaks"] {
  const [language, voice, tools] = ["--language", "--voice", "--tools"].map((flag) => {
    const said = flags.get(flag)?.trim();
    return said === "home" ? null : said;
  });
  if (typeof language === "string" && !isLocale(language))
    throw new UsageError(`--language must be ${SUPPORTED_LOCALES.join(" or ")}, or home`, DEVICE_USAGE);
  return definedOnly({
    language,
    voice,
    tools:
      typeof tools === "string"
        ? tools
            .split(",")
            .map((one) => one.trim())
            .filter((one) => one !== "")
        : tools,
  });
}

interface PageChange {
  readonly page: number;
  readonly to: { readonly name: string | null } | "remove";
}
/** What the rooms draw is called by a word, though it is a kind that only one home's own description has. */
const showsFlag = (flags: ReadonlyMap<string, string>, name: string): readonly HomeShow[] | undefined =>
  choicesFlag(flags, name, [...HOME_SHOWS, POWER_SAID], DEVICE_USAGE, OTHER_KINDS)?.map((kind) =>
    kind === POWER_SAID ? HOME_POWER : kind,
  );

/** What `device pages` changes: undefined where it only shows them. */
function pageChangeOf(flags: ReadonlyMap<string, string>): PageChange | undefined {
  const [page, name, remove] = [flags.get("--page"), flags.get("--name")?.trim(), flags.get("--remove")];
  if (page === undefined && name === undefined && remove === undefined) return undefined;
  if (remove === undefined ? page === undefined || name === undefined || !isPageName(name) : page !== undefined || name !== undefined)
    throw new UsageError("device pages takes --page <number> with --name <name>, or --remove <number>", DEVICE_USAGE);
  const numbered = integerFlag(
    remove ?? page ?? "",
    { min: 1, max: DEVICE_PAGE_ID_MAX },
    `${remove === undefined ? "--page" : "--remove"} takes the number that tavi device pages <id> shows`,
    DEVICE_USAGE,
  );
  return { page: numbered, to: remove === undefined ? { name: name === "none" ? null : (name ?? null) } : "remove" };
}

/** What `device setting` changes: undefined where it only shows them. */
function settingSaid(
  [setting, value]: readonly string[],
  flags: ReadonlyMap<string, string>,
  switches: ReadonlySet<string>,
): DeviceCliOptions["setting"] {
  if (switches.has("--pin") && switches.has("--unpin"))
    throw new UsageError("device setting takes --pin or --unpin, not both", DEVICE_USAGE);
  const level = flags.get("--level");
  if (level !== undefined && !(SETTING_LEVELS as readonly string[]).includes(level))
    throw new UsageError(`--level must be ${SETTING_LEVELS.join(", ")}`, DEVICE_USAGE);
  const changes = value !== undefined || level !== undefined || switches.has("--pin") || switches.has("--unpin");
  if (setting === undefined && (changes || flags.has("--board")))
    throw new UsageError("--board, --level, --pin and --unpin are of one setting: say which", DEVICE_USAGE);
  if (setting === undefined) return undefined;
  return {
    setting,
    changes,
    ...definedOnly({
      board: flags.get("--board"),
      value: value === undefined ? undefined : settingValue(value),
      pinned: switches.has("--pin") ? true : switches.has("--unpin") ? false : undefined,
      level: level as SettingLevel | undefined,
    }),
  };
}
/** A figure and a yes or no are those; anything else is one of the setting's names. */
function settingValue(text: string): SettingValue {
  if (text === "true" || text === "false") return text === "true";
  return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** What `device permit` lets the chats of `--to` be told. */
function permitsOf(flags: ReadonlyMap<string, string>): readonly Permit[] | undefined {
  if ((flags.get("--can") === undefined) !== (flags.get("--to") === undefined))
    throw new UsageError("device permit takes --to <who> and --can <what> together, or neither to say how it is", DEVICE_USAGE);
  return choicesFlag(flags, "--can", PERMITS, DEVICE_USAGE);
}

/** An account or group name, as `useradd` takes one. */
const ACCOUNT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/;
/** An ALSA device name: `default`, `plughw:1,0`, `hw:CARD=Device,DEV=0`. */
const ALSA_DEVICE = /^[A-Za-z0-9_:,.=-]{1,64}$/;

export function parseDevice(argv: readonly string[]): ParsedCommand {
  const [action, ...rest] = argv;
  if (action === "-h" || action === "--help") return { command: "help", usage: DEVICE_USAGE };
  if (action === undefined) throw new UsageError(`device needs an action; expected one of ${DEVICE_ACTIONS.join(", ")}`, DEVICE_USAGE);
  if (!(DEVICE_ACTIONS as readonly string[]).includes(action))
    throw new UsageError(`Unknown device action ${JSON.stringify(action)}; expected ${DEVICE_ACTIONS.join(", ")}`, DEVICE_USAGE);
  const valued: Record<DeviceActionName, readonly string[]> = {
    setup: ["--device-dir", "--group", "--manifest", "--models", "--format", "--data-dir"],
    status: ["--device-dir", "--manifest", "--models", "--format", "--data-dir"],
    "test-mic": ["--seconds", "--alsa-device", "--format"],
    "test-speaker": ["--alsa-device", "--format"],
    simulate: [
      "--device-dir",
      "--out",
      "--approve",
      "--interrupt-after",
      "--camera",
      "--camera-delay",
      "--camera-age",
      "--camera-code",
      "--script",
      "--display",
      "--within",
      "--format",
      "--data-dir",
    ],
    "simulate-controller": ["--listen", "--block-after-cm", "--pickup-after", "--tap-after", "--tilt-after", "--protocol", "--display"],
    "simulate-qos": ["--format", "--data-dir"],
    "simulate-clock": ["--set", "--advance", "--format", "--data-dir"],
    "check-controller": ["--baud", "--format", "--data-dir"],
    "check-display": ["--baud", "--format"],
    "check-sidecar": ["--device-dir", "--within", "--format", "--data-dir"],
    "check-manifest": ["--format"],
    "check-link": ["--cable", "--baud", "--listen", "--port", "--network", "--format"],
    add: ["--name", "--format", "--data-dir"],
    list: ["--format", "--data-dir"],
    pair: ["--format", "--data-dir"],
    rename: ["--format", "--data-dir"],
    show: ["--format", "--data-dir"],
    approve: ["--digest", "--keep", "--format", "--data-dir"],
    away: ["--keep", "--format", "--data-dir"],
    faults: ["--board", "--keep", "--format", "--data-dir"],
    area: ["--format", "--data-dir"],
    about: ["--format", "--data-dir"],
    purpose: ["--format", "--data-dir"],
    belongs: ["--format", "--data-dir"],
    speech: ["--language", "--voice", "--tools", "--format", "--data-dir"],
    shows: ["--kinds", "--asked", "--format", "--data-dir"],
    pages: ["--page", "--name", "--remove", "--format", "--data-dir"],
    permit: ["--to", "--can", "--format", "--data-dir"],
    rule: [...RULE_FLAGS, "--format", "--data-dir"],
    setting: ["--board", "--level", "--format", "--data-dir"],
    button: ["--lang", "--format", "--data-dir"],
    plug: ["--board", "--baud", "--format", "--data-dir"],
    describe: ["--format", "--data-dir"],
    replace: ["--format", "--data-dir"],
    forget: ["--format", "--data-dir"],
    approvals: ["--format", "--data-dir"],
    remove: ["--format", "--data-dir"],
    ticket: ["--board", "--format", "--data-dir"],
    join: ["--cable", "--baud", "--network", "--format", "--data-dir"],
    waiting: ["--format", "--data-dir"],
    accept: ["--name", "--area", "--about", "--belongs", "--into", "--board", "--replace", "--digest", "--keep", "--format", "--data-dir"],
    decline: ["--format", "--data-dir"],
    ui: ["--listen", "--port", "--data-dir"],
  };
  const args = parseFlags(rest, {
    usage: DEVICE_USAGE,
    valued: [...valued[action as DeviceActionName]],
    switches:
      action === "status"
        ? ["--decisions"]
        : action === "approve" || action === "accept"
          ? action === "accept"
            ? ["--marked", "--sounding"]
            : ["--marked"]
          : action === "forget" || action === "remove" || action === "replace"
            ? ["--sounding"]
            : action === "setting"
              ? ["--pin", "--unpin"]
              : action === "button"
                ? ["--tap"]
                : action === "belongs"
                  ? ["--keep-purpose"]
                  : action === "simulate"
                    ? ["--cues", "--measured-track", "--partials"]
                    : action === "check-controller"
                      ? ["--reboot"]
                      : action === "check-sidecar"
                        ? ["--unattended"]
                        : action === "check-link"
                          ? ["--unattended", "--join"]
                          : action === "simulate-controller"
                            ? ["--screen-only", "--touch"]
                            : action === "simulate-clock"
                              ? ["--reset"]
                              : [],
    unknown: (name) => `device ${action} does not accept ${name}`,
    positional: (token, taken) =>
      NAMED_DEVICE_ARGUMENTS[action] !== undefined
        ? taken.length < NAMED_DEVICE_ARGUMENTS[action].length + (NAMED_DEVICE_OPTIONAL[action]?.length ?? 0)
          ? undefined
          : `device ${action} takes ${[...NAMED_DEVICE_ARGUMENTS[action], ...(NAMED_DEVICE_OPTIONAL[action] ?? [])].join(" and ")} only`
        : UNIT_ACTIONS.has(action)
          ? taken.length === 0
            ? undefined
            : `device ${action} takes one unit`
          : action === "join" || action === "check-link"
            ? taken.length === 0
              ? undefined
              : `device ${action} takes one address`
            : ONE_PATH_ACTIONS.has(action)
              ? taken.length === 0
                ? undefined
                : `device ${action} takes one path`
              : action === "simulate-qos"
                ? taken.length === 0 && (SIMULATED_QOS_CHOICES as readonly string[]).includes(token)
                  ? undefined
                  : `device simulate-qos takes one of ${SIMULATED_QOS_CHOICES.join(", ")}`
                : action !== "simulate"
                  ? `device ${action} takes no positional arguments`
                  : taken.length >= MAX_SIMULATED_UTTERANCES
                    ? `device simulate takes at most ${String(MAX_SIMULATED_UTTERANCES)} WAV files`
                    : /\.wav$/i.test(token) || sensorOf(token) !== undefined || touchOf(token) !== undefined
                      ? undefined
                      : `device simulate takes WAV files, sensor:<event> (${SENSOR_EVENTS.join(", ")}, or a sensor kind) and touch:wake or touch:stop, received ${JSON.stringify(token)}`,
  });
  if (args === "help") return { command: "help", usage: DEVICE_USAGE };
  const { flags, positionals, switches } = args;
  if (action === "ui") return deviceUi(flags);
  // What a board on a cable is, is not said yet: its port stands alone, and one that waits is a unit.
  const waits =
    (action === "plug" &&
      (positionals.length === 0 ||
        (positionals.length === 1 && (positionals[0]?.startsWith("/") === true || gatewayOf(positionals[0] ?? "") !== undefined)))) ||
    (action === "describe" && positionals.length === 2);
  const onUnit = UNIT_ACTIONS.has(action) || (action === "describe" && waits);
  const port = action === "plug" ? positionals[waits ? 0 : 1] : flags.get("--cable");
  const missing = waits ? undefined : NAMED_DEVICE_ARGUMENTS[action]?.[positionals.length];
  if (missing !== undefined) throw new UsageError(`device ${action} needs ${missing}`, DEVICE_USAGE);
  if (onUnit && !/^[0-9a-f]{4,32}$/.test(positionals[0] ?? ""))
    throw new UsageError(
      `device ${action} needs a unit: at least the first four characters of its id, as tavi device waiting prints it`,
      DEVICE_USAGE,
    );
  if (action === "accept" && flags.has("--into") && flags.has("--name"))
    throw new UsageError("--name is for a device of its own: --into makes the unit a board of one there is", DEVICE_USAGE);
  if (action === "accept" && flags.has("--into") && (flags.has("--area") || flags.has("--about") || flags.has("--belongs")))
    throw new UsageError("--area, --about and --belongs are for a device of its own: the one named by --into has its own", DEVICE_USAGE);
  const reaches = action === "join" || action === "check-link";
  if (reaches && flags.has("--cable") && positionals.length > 0)
    throw new UsageError(`device ${action} takes an address or --cable, not both`, DEVICE_USAGE);
  if (action === "check-link" && !switches.has("--join") && (positionals.length > 0 || flags.has("--network")))
    throw new UsageError("an address and --network are a unit's that is joined for the check: say so with --join", DEVICE_USAGE);
  if (action === "check-link" && !switches.has("--join") && flags.has("--cable") && (flags.has("--listen") || flags.has("--port")))
    throw new UsageError("--listen and --port are for a board on the network: one on a cable dials nothing", DEVICE_USAGE);
  if (reaches && flags.has("--baud") && !flags.has("--cable"))
    throw new UsageError("--baud is the rate of a cable: say which with --cable", DEVICE_USAGE);
  if (action === "accept" && flags.has("--replace") && !flags.has("--into"))
    throw new UsageError("--replace names a board of a device: say which with --into", DEVICE_USAGE);
  if (action === "approvals" && positionals[1] !== "on" && positionals[1] !== "off")
    throw new UsageError("device approvals takes on or off", DEVICE_USAGE);
  const format = flags.get("--format");
  if (format !== undefined && format !== "text" && format !== "json") throw new UsageError("--format must be text or json", DEVICE_USAGE);
  const group = flags.get("--group");
  if (group !== undefined && !ACCOUNT_NAME.test(group))
    throw new UsageError("--group must be a group name ([A-Za-z0-9_.-], at most 32)", DEVICE_USAGE);
  const alsaDevice = flags.get("--alsa-device");
  if (alsaDevice !== undefined && !ALSA_DEVICE.test(alsaDevice))
    throw new UsageError("--alsa-device must be an ALSA device name, such as plughw:1,0", DEVICE_USAGE);
  const secondsFlag = flags.get("--seconds");
  const seconds = secondsFlag === undefined ? undefined : Number(secondsFlag);
  if (seconds !== undefined && (!/^\d{1,2}$/.test(secondsFlag ?? "") || seconds < 1 || seconds > MAX_MIC_TEST_SECONDS))
    throw new UsageError(`--seconds must be a whole number from 1 to ${String(MAX_MIC_TEST_SECONDS)}`, DEVICE_USAGE);
  const approve = flags.get("--approve");
  if (approve !== undefined && !(APPROVALS as readonly string[]).includes(approve))
    throw new UsageError("--approve must be button, voice, no, tap, hold or stale-tap", DEVICE_USAGE);
  const display = flags.get("--display");
  if (display !== undefined && !(SIMULATED_SCREENS as readonly string[]).includes(display))
    throw new UsageError(`--display must be ${SIMULATED_SCREENS.join(", ")}`, DEVICE_USAGE);
  if (approve !== undefined && SCREEN_APPROVALS.includes(approve) && display === undefined)
    throw new UsageError(`--approve ${approve} is answered on a screen: it needs --display`, DEVICE_USAGE);
  if (
    approve !== undefined &&
    SCREEN_APPROVALS.includes(approve) &&
    display !== undefined &&
    !SIMULATED_SCREEN_CAPABILITIES[display as SimulatedScreenName].catalog.includes("card.approval")
  )
    throw new UsageError(`--display ${display} shows no approval card: --approve ${approve} needs a screen that does`, DEVICE_USAGE);
  if (display === undefined && positionals.some((token) => touchOf(token) !== undefined))
    throw new UsageError("touch:wake and touch:stop tap a screen: they need --display", DEVICE_USAGE);
  const interruptFlag = flags.get("--interrupt-after");
  if (interruptFlag !== undefined && !/^[1-9]\d{0,2}$/.test(interruptFlag))
    throw new UsageError("--interrupt-after must be a whole number of chunks from 1 to 999", DEVICE_USAGE);
  const cameraDelay = flags.get("--camera-delay");
  const cameraAge = flags.get("--camera-age");
  for (const [flag, value] of [
    ["--camera-delay", cameraDelay],
    ["--camera-age", cameraAge],
  ] as const) {
    if (value !== undefined && !/^\d{1,5}$/.test(value))
      throw new UsageError(`${flag} must be a whole number of milliseconds`, DEVICE_USAGE);
    if (value !== undefined && flags.get("--camera") === undefined) throw new UsageError(`${flag} needs --camera`, DEVICE_USAGE);
  }
  const cameraCode = flags.get("--camera-code");
  if (cameraCode !== undefined && flags.get("--camera") === undefined) throw new UsageError("--camera-code needs --camera", DEVICE_USAGE);
  if (cameraCode !== undefined && (cameraCode === "" || cameraCode.length > CAMERA_CODE_TEXT_MAX))
    throw new UsageError(`--camera-code takes the code's text, 1 to ${String(CAMERA_CODE_TEXT_MAX)} characters`, DEVICE_USAGE);
  const listen = action === "check-link" ? listenAddressOf(flags.get("--listen")) : flags.get("--listen");
  const linkPort = action === "check-link" ? flags.get("--port") : undefined;
  if (action === "simulate-controller" && (listen === undefined || listen === ""))
    throw new UsageError("device simulate-controller needs --listen <socket>", DEVICE_USAGE);
  const blockFlag = flags.get("--block-after-cm");
  if (blockFlag !== undefined && !/^[1-9]\d{0,2}$/.test(blockFlag))
    throw new UsageError("--block-after-cm must be a whole number of centimetres from 1 to 999", DEVICE_USAGE);
  const pickupFlag = flags.get("--pickup-after");
  if (pickupFlag !== undefined && !/^[1-9]\d{0,6}$/.test(pickupFlag))
    throw new UsageError("--pickup-after must be a whole number of milliseconds from 1 to 9999999", DEVICE_USAGE);
  const tapFlag = flags.get("--tap-after");
  if (tapFlag !== undefined && !/^[1-9]\d{0,6}$/.test(tapFlag))
    throw new UsageError("--tap-after must be a whole number of milliseconds from 1 to 9999999", DEVICE_USAGE);
  const tiltFlag = flags.get("--tilt-after");
  if (tiltFlag !== undefined && !/^[1-9]\d{0,6}$/.test(tiltFlag))
    throw new UsageError("--tilt-after must be a whole number of milliseconds from 1 to 9999999", DEVICE_USAGE);
  const protocolFlag = flags.get("--protocol");
  if (protocolFlag !== undefined && !/^[1-4]$/.test(protocolFlag)) throw new UsageError("--protocol must be 1, 2, 3 or 4", DEVICE_USAGE);
  if (action === "simulate-controller" && display !== undefined && protocolFlag !== undefined && protocolFlag !== "4")
    throw new UsageError("--display needs protocol 4: a board names its screen in a version 4 hello", DEVICE_USAGE);
  if (action === "simulate-controller" && display === undefined && (switches.has("--screen-only") || switches.has("--touch")))
    throw new UsageError("--screen-only and --touch are for a board with a screen: they need --display", DEVICE_USAGE);
  if (
    action === "simulate-controller" &&
    switches.has("--touch") &&
    display !== undefined &&
    SIMULATED_SCREEN_CAPABILITIES[display as SimulatedScreenName].pointer === "none" &&
    SIMULATED_SCREEN_CAPABILITIES[display as SimulatedScreenName].buttons === 0
  )
    throw new UsageError(`--touch needs a screen a person can touch: ${display} has no pointer and no buttons`, DEVICE_USAGE);
  if (action === "simulate-controller" && protocolFlag === "4" && display === undefined)
    throw new UsageError("--protocol 4 is a board with a screen: name it with --display", DEVICE_USAGE);
  if (action === "check-controller" && positionals.length === 0)
    throw new UsageError("device check-controller needs the controller's path, such as /dev/ttyACM0", DEVICE_USAGE);
  if (action === "plug" && waits && flags.has("--board"))
    throw new UsageError("--board names a board of a device: say which device before the port", DEVICE_USAGE);
  if (action === "plug" && port === undefined && flags.has("--baud"))
    throw new UsageError("--baud is the rate of a port: say which", DEVICE_USAGE);
  if (action === "plug" && gatewayOf(port ?? "") !== undefined && flags.has("--baud"))
    throw new UsageError("--baud is the rate of a port of this computer: the board that carries another sees to its rate", DEVICE_USAGE);
  if (action === "plug" && port !== undefined && !BoardCableSchema.shape.port.safeParse(port).success)
    throw new UsageError(
      "device plug needs a serial port, such as /dev/ttyACM0, or <id>/<board>/<name> for one behind a board",
      DEVICE_USAGE,
    );
  if (action === "button" && positionals.length < 3 && (switches.has("--tap") || flags.has("--lang")))
    throw new UsageError("--tap and --lang go with a question for the button to ask", DEVICE_USAGE);
  if (action === "check-manifest" && positionals.length === 0)
    throw new UsageError("device check-manifest needs the manifest's file", DEVICE_USAGE);
  if (action === "check-display" && positionals.length === 0)
    throw new UsageError("device check-display needs the screen's path, such as /dev/ttyACM1", DEVICE_USAGE);
  const clockSet = flags.get("--set");
  const advanceFlag = flags.get("--advance");
  if (action === "simulate-clock") {
    if ([clockSet, advanceFlag, switches.has("--reset") ? true : undefined].filter((one) => one !== undefined).length !== 1)
      throw new UsageError("device simulate-clock takes one of --set <time>, --advance <ms> and --reset", DEVICE_USAGE);
    // The owner's own rule, so a time the CLI takes is one the owner takes.
    if (clockSet !== undefined && !DeviceClockTimeSchema.safeParse(clockSet).success)
      throw new UsageError("--set takes an ISO time with its offset, such as 2026-03-02T02:10:00+02:00", DEVICE_USAGE);
  }
  const clockAdvanceMs =
    advanceFlag === undefined
      ? undefined
      : integerFlag(
          advanceFlag,
          { min: 0, max: DEVICE_CLOCK_ADVANCE_MAX_MS },
          `--advance must be 0 to ${String(DEVICE_CLOCK_ADVANCE_MAX_MS)} milliseconds`,
          DEVICE_USAGE,
        );
  if (action === "simulate-qos" && positionals.length === 0)
    throw new UsageError(`device simulate-qos needs a level: ${SIMULATED_QOS_CHOICES.join(", ")}`, DEVICE_USAGE);
  const withinFlag = flags.get("--within");
  const withinMs =
    withinFlag === undefined
      ? undefined
      : integerFlag(withinFlag, { min: 1_000, max: 600_000 }, "--within must be 1000 to 600000 milliseconds", DEVICE_USAGE);
  const baudFlag = flags.get("--baud");
  if (baudFlag !== undefined && !(SERIAL_BAUD_RATES as readonly number[]).includes(Number(baudFlag)))
    throw new UsageError(`--baud must be one of ${SERIAL_BAUD_RATES.join(", ")}`, DEVICE_USAGE);
  const outDirectory = flags.get("--out");
  const script = flags.get("--script");
  if (action === "simulate" && ((positionals.length === 0) === (script === undefined) || outDirectory === undefined))
    throw new UsageError("device simulate needs WAV files or --script <file.json>, not both, and --out <path>", DEVICE_USAGE);
  return {
    command: "device",
    device: {
      action: action as DeviceAction,
      ...definedOnly({
        deviceDirectory: flags.get("--device-dir"),
        group,
        manifest: flags.get("--manifest"),
        modelsDirectory: flags.get("--models"),
        seconds,
        alsaDevice,
        utterances: action === "simulate" ? positionals : undefined,
        deviceId: NAMED_DEVICE_ARGUMENTS[action] === undefined || waits ? undefined : positionals[0],
        deviceName: action === "rename" ? positionals[1] : flags.get("--name"),
        deviceBoard: waits ? undefined : BOARD_SECOND.has(action) ? positionals[1] : flags.get("--board"),
        port,
        unitAddress: reaches ? positionals[0] : undefined,
        joins: switches.has("--join") ? (true as const) : undefined,
        linkPort:
          linkPort === undefined
            ? undefined
            : integerFlag(linkPort, { min: 1_024, max: 65_535 }, "--port must be 1024 to 65535", DEVICE_USAGE),
        networkName: flags.get("--network"),
        unit: onUnit ? positionals[0] : undefined,
        into: flags.get("--into"),
        replaces: flags.get("--replace"),
        deviceArea: action === "area" ? positionals[1] : flags.get("--area"),
        speaks: action === "speech" ? speechOf(flags) : undefined,
        shows: action === "shows" ? showsFlag(flags, "--kinds") : undefined,
        showsAsked: action === "shows" ? showsFlag(flags, "--asked") : undefined,
        permitTo: flags.get("--to"),
        permits: permitsOf(flags),
        rule: action === "rule" ? ruleSaid(flags, DEVICE_USAGE) : undefined,
        removesRule: flags.get("--remove"),
        pageChange: action === "pages" ? pageChangeOf(flags) : undefined,
        setting: action === "setting" ? settingSaid(positionals.slice(1), flags, switches) : undefined,
        deviceAbout: action === "about" ? positionals[1] : flags.get("--about"),
        devicePurpose: action === "purpose" ? positionals[1] : undefined,
        keepPurpose: switches.has("--keep-purpose") ? (true as const) : undefined,
        deviceBelongs: action === "belongs" ? positionals[1] : flags.get("--belongs"),
        deviceButton: action === "button" ? positionals[1] : undefined,
        question: action === "button" ? positionals[2] : undefined,
        questionLang: questionLanguage(flags.get("--lang")),
        tap: switches.has("--tap") ? (true as const) : undefined,
        digest: digestStart(flags.get("--digest")),
        marked: switches.has("--marked") ? (true as const) : undefined,
        sounding: switches.has("--sounding") ? (true as const) : undefined,
        missedAfterDays: action === "away" ? missedAfter(positionals[1]) : undefined,
        keepsSaid: action === "faults" ? undefined : keptSaid(flags.get("--keep")),
        faultList: action === "faults" ? faultListSaid(positionals.slice(1)) : undefined,
        keepsFaults: action === "faults" ? faultsKept(flags.get("--keep")) : undefined,
        deviceApprovals: action === "approvals" ? positionals[1] === "on" : undefined,
        controllerPath: action === "check-controller" || action === "check-display" ? positionals[0] : undefined,
        manifestFile: action === "check-manifest" ? positionals[0] : action === "describe" ? positionals[waits ? 1 : 2] : undefined,
        qosLevel: action === "simulate-qos" ? (positionals[0] as (typeof SIMULATED_QOS_CHOICES)[number]) : undefined,
        clockSet: action === "simulate-clock" ? clockSet : undefined,
        clockAdvanceMs: action === "simulate-clock" ? clockAdvanceMs : undefined,
        clockReset: action === "simulate-clock" && switches.has("--reset") ? (true as const) : undefined,
        baud: baudFlag === undefined ? undefined : Number(baudFlag),
        reboot: switches.has("--reboot") ? (true as const) : undefined,
        outDirectory,
        approve: approve as (typeof APPROVALS)[number] | undefined,
        interruptAfter: interruptFlag === undefined ? undefined : Number(interruptFlag),
        camera: flags.get("--camera"),
        cameraDelayMs: cameraDelay === undefined ? undefined : Number(cameraDelay),
        cameraAgeMs: cameraAge === undefined ? undefined : Number(cameraAge),
        cameraCode,
        script,
        display: display as SimulatedScreenName | undefined,
        listen,
        blockAfterCm: blockFlag === undefined ? undefined : Number(blockFlag),
        pickupAfterMs: pickupFlag === undefined ? undefined : Number(pickupFlag),
        tapAfterMs: tapFlag === undefined ? undefined : Number(tapFlag),
        tiltAfterMs: tiltFlag === undefined ? undefined : Number(tiltFlag),
        protocol: protocolFlag === undefined ? undefined : Number(protocolFlag),
        screenOnly: switches.has("--screen-only") ? (true as const) : undefined,
        touch: switches.has("--touch") ? (true as const) : undefined,
        format: format as "text" | "json" | undefined,
        decisions: switches.has("--decisions") ? (true as const) : undefined,
        cues: switches.has("--cues") ? (true as const) : undefined,
        measuredTrack: switches.has("--measured-track") ? (true as const) : undefined,
        partials: switches.has("--partials") ? (true as const) : undefined,
        withinMs,
        unattended: switches.has("--unattended") ? (true as const) : undefined,
      }),
      ...dataDirectoryFlag(flags),
    },
  };
}

function questionLanguage(value: string | undefined): Locale | undefined {
  const known = SUPPORTED_LOCALES.find((locale) => locale === value);
  if (value !== undefined && known === undefined) throw new UsageError(`--lang takes one of ${SUPPORTED_LOCALES.join(", ")}`, DEVICE_USAGE);
  return known;
}

/** What `device faults` says of a list: undefined where it was not said. */
function faultListSaid([list, level]: readonly string[]): { readonly list: string; readonly level: FaultLevel | null } | undefined {
  if (list === undefined) return undefined;
  const known = FAULT_LEVELS.find((one) => one === level);
  if (known === undefined && level !== "default")
    throw new UsageError(`device faults takes a list and one of ${FAULT_LEVELS.join(", ")}, default`, DEVICE_USAGE);
  return { list, level: known ?? null };
}

function faultsKept(value: string | undefined): FaultKeep | undefined {
  const known = FAULT_KEEPS.find((one) => one === value);
  if (value !== undefined && known === undefined) throw new UsageError(`--keep takes ${FAULT_KEEPS.join(" or ")} for faults`, DEVICE_USAGE);
  return known;
}

/** After how many days away a person is told: null for never, undefined where it was not said. */
function missedAfter(value: string | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === "never") return null;
  return integerFlag(
    value,
    { min: 1, max: DEVICE_MISSED_DAYS_MAX },
    `device away takes 1 to ${String(DEVICE_MISSED_DAYS_MAX)} days, or never`,
    DEVICE_USAGE,
  );
}
function keptSaid(value: string | undefined): boolean | undefined {
  if (value !== undefined && value !== "on" && value !== "off") throw new UsageError("--keep takes on or off", DEVICE_USAGE);
  return value === undefined ? undefined : value === "on";
}

/** The start of a digest, enough of it to name one manifest. */
function digestStart(value: string | undefined): string | undefined {
  if (value !== undefined && !/^[0-9a-f]{12,64}$/.test(value))
    throw new UsageError("--digest takes at least the first 12 characters of a digest, as tavi device show prints it", DEVICE_USAGE);
  return value;
}

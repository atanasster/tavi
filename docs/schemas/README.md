# The device contracts as JSON Schema

These files describe what crosses the lines between the owner and the things a device is made of: its sidecar, its motion controller and its screen; what a thin client and its server say; the owner's inspector feed, which a studio or a test watches; and a household hub's people and sign-ins, as its readers are shown them. They are for a sidecar, firmware or renderer written in another language, which cannot use Tavi's Zod schemas. They are generated; do not edit them by hand.

| File | What it describes |
| --- | --- |
| `device.schema.json` | What a sidecar sends on `device.sock` (`DevicePayload`, the `device` command's payload), what the owner answers each action with (`x-tavi-answers` maps an action to its answer's schema), the events the owner sends a device (`DeviceEvent`), and the discovery file (`DeviceDiscovery`). |
| `device-wire.schema.json` | The frames on `device.sock`: `Hello`, `Ready`, `Request`, `Response` and `EventFrame`, and the `TextRef` an error's `i18n` carries. |
| `device-manifest.schema.json` | What a model of device declares of itself (`DeviceManifest`): what it is and what its parts are, by their types ([DEVICE-MANIFEST.md](../DEVICE-MANIFEST.md)). |
| `device-messages.schema.json` | The messages about a manifest, a device's name, calls to its tools, its readings and events, and those of joining a household. A definition whose name begins `Draft` may still change. |
| `clusters.json` | No schema but the table the two above and the link go by: every type and cluster a manifest may name, with the numbers, limits and scales of its elements, what each says on the link, and which of them each type must have. |
| `link.schema.json` | The messages between a thin client (a board that senses, shows, plays and moves for a room) and the server it dials, each way (`LinkClientMessage`, `LinkServerMessage`). |
| `motion.schema.json` | The frames on a motion controller's line, each way (`OwnerMotionFrame`, `ControllerMotionFrame`), and the limits and envelope a controller names (`MotionLimits`, `MotionEnvelope`). |
| `display.schema.json` | The frames a screen is sent, what it says it can show, and what a person did on it. |
| `embodiment.schema.json` | A cue, where to attend, and the speech track a mouth and a head move with. |
| `sensors.schema.json` | An observation's `data` on the wire, and each sensor kind's own data (`x-tavi-kinds`). |
| `inspect.schema.json` | The `inspect` command on the owner's own socket, a watch's answer, and the `inspect` frames it carries, each with one event: ids and numbers, never text a person or a model wrote. |
| `people.schema.json` | A household hub's people, the devices signed in, its single-use links, and a device waiting to be let in. None carries a password, a token or a digest of one. |
| `packs.schema.json` | `packs.json` in a release folder. |

Each file is JSON Schema draft 2020-12; each contract is under `$defs`. A schema describes what may be sent (the input side), so a field with a default may be left out.

## Rules a schema cannot say

Some checks are code, not shape: a card takes the approval slot only when it is an approval, camera ids are unique, a string is at most so many UTF-8 bytes. JSON Schema cannot express them, so each is written beside the node it constrains as `x-tavi-rules`, a list of `{ rule, text }`: `rule` is a stable id, `text` what it requires. A validator that ignores unknown keywords passes them over; an implementation should check them itself.

A node a device protocol version after 9 added carries `x-tavi-since` with that version: today the speech `source` on `wake`, `utterance`, `partial` and `interrupt`, the utterance answer `ignored`, and the `ignored` field of the wake and partial answers, a `settings` call's `capabilities.hints` and the `device.hints` event (10), and what `device.home` and a chart have of readings that only a device has a name for (18). The recognition hints carry rule `device.hints.bytes`: at most 4 KiB as JSON. A sidecar sends such a field only on a connection whose hello agreed that version, and is sent such an answer only then; the owner refuses the field from an older connection with `INVALID_INPUT`. A vector case that shows the field says so in its name.

Two families also give a bound JSON Schema can check: a UTF-8 byte limit (`utf8-bytes`) gives `maxLength` equal to the byte limit, a correct upper bound in characters, and a key limit (`max-keys`, `text-ref.params`) gives `maxProperties`.

## Accept and reject vectors

`vectors/<contract>.json` holds cases for each schema file: a value, the definition it is checked against, whether Tavi takes it (`valid`), and for a case a rule decides, that rule. Run an implementation's own validator over them:

- A case with no `rule` gets the stated result from the schema alone.
- A case with a `rule` passes the schema alone, unless it is marked `bounded`: it breaks a `maxLength` or `maxProperties` the rule gives, and the schema refuses it too, even where Tavi drops the value rather than refuse it. An implementation that checks the rule itself gets the stated result.

Every rule has a case Tavi refuses, except the two whose value Tavi drops rather than refuses (an error's `i18n`), which have a case that shows it.

## The wire

The schemas say what a frame holds; this is how frames travel. `vectors/device-wire.json` and `vectors/motion-lines.json` hold examples of each, made by Tavi's own codecs.

**`device.sock`** (a Unix socket in the device folder) carries newline-delimited JSON: one frame a line, UTF-8, ended by `\n`. A frame is at most 1 MiB (1,048,576 bytes) before its newline. A reader refuses a longer one as soon as it has read more than that, before holding the rest, and closes the connection; it also closes on a line that is not JSON or not a frame. Blank lines are skipped.

The handshake:

1. The sidecar reads the discovery file `device.json` (the owner's `sessionId`, the socket's path, and the protocol versions it takes, `minProtocolVersion` to `protocolVersion`) and the cookie in `device.token` from the device folder.
2. It connects and sends `hello` with the newest `protocolVersion` it speaks within that range, the cookie as `token` and the `sessionId`. Nothing else may come first, and it has 2 seconds.
3. The owner answers `ready` with the version the hello named, which both speak from then on (an answer kind, event or field a later version added is sent only to a connection in that version or later, and an event's envelope keeps the client protocol's version whatever the connection speaks; `oldestSession` in `vectors/device-wire.json` opens in the oldest version taken), echoing the `sessionId` and listing the commands it takes in `features` (`device` and `unsubscribe`). A wrong cookie, a wrong session or a version outside the range gets no answer: the owner closes the connection.
4. From then on the sidecar sends `request` frames, each with its own `requestId`, and the owner answers each with a `response` carrying the same id: `ok: true` and a `result`, or `ok: false` and an `error`. A request for a command outside `features` is answered `NOT_AUTHORIZED`. A request that opens a subscription is answered with its `subscriptionId`, and `event` frames on it follow, in order: `device watch` and `device display` until it is closed with `unsubscribe` or the connection ends, and a `device utterance` (or `sensor`) answered as a turn until the turn's end (`task.completed`, `task.failed` or `task.stopped`).

The cookie is new each time the owner starts, so a sidecar that loses the connection reads both files again before it reconnects.

**The motion line** (a serial link to a controller) carries one frame a line: `<version> <seq> <type> <fields>*<checksum>`, ended by `\n` (a reader also takes `\r\n`). `fields` is the frame without its `type`, as a JSON object. `checksum` is CRC-16/CCITT-FALSE (polynomial 0x1021, initial 0xFFFF, no reflection) of the UTF-8 bytes before the `*`, as four upper-case hex digits; for the text `123456789` it is `29B1`. A line is at most 512 UTF-8 bytes, unless a version 4 screen names a longer `maxLine` in its hello. A reader drops a longer one whole, up to its newline, and answers nothing: the line is lost, as one the link garbled past its newline would be. A wrong checksum is answered `checksum`, a version it does not speak `version`, and a frame its version does not have `malformed`. The owner opens with `hello` in version 1 and resends it every 250 ms, for up to three seconds, until the controller answers with its own `hello`, framed in version 1 too, naming the highest version it speaks; from then on both speak the lower of the two. [DEVICE.md](../DEVICE.md) has the rest of the protocol: beats, the deadman and goals.

**The link** (a thin client and the server it dials) carries the same messages two ways. Over a secure WebSocket a message is a text frame holding the object with its `type`, and a picture or sound is a binary frame: a 16-byte little-endian header (`version`, `channel`, `slot`, `flags`, then `tick`, `ageMs` and `ref` of four bytes each) and a JPEG of at most 512 KiB, or at most a second (32,000 bytes) of 16 kHz 16-bit mono PCM. Over a serial cable a message is a line in the motion line's framing, with the link's own types in a version space of its own, 2 today; neither side can take one for the other, since the link's `hello` names itself (`link`). A line is at most 512 bytes unless the client's `hello` names a `maxLine` of 128 to 1,024. `vectors/link-messages.json`, `vectors/link-lines.json` and `vectors/link-headers.json` hold what each side must accept and refuse; in them, and in `welcome`, the server is called the hub.

**A join** (a new unit and whoever brings it into a home) is Espressif's provisioning session with messages of Tavi's inside it: [JOIN.md](../JOIN.md) says how, and `vectors/join-session.json` holds whole sessions with the secrets that make them. `vectors/match-number.json` holds the number a unit may show in place of its code, with what it is made of. `vectors/door-record.json` holds what a server's door says of itself where it is announced, and the name a device shows for it.

A client opens with `hello`, then `has`, which names its manifest; a server that does not know that one says `want` and is sent it. It answers a `refuse` for each part it will not take, then `welcome`. From then on what the client has goes by its path, `<part>/<cluster>/<element>`, with the numbers in `clusters.json`; `vectors/device-description.json` holds manifests with the readings, settings, commands and paths a server works out of each. `vectors/controls.json` holds what each of those is shown as (a reading, a state, a switch, a slider, a figure, a choice, a colour, a button), with the rules that choose it from the form of its value alone, so that whatever draws a device draws it as Tavi does. Over the network a `hello` holds a `token`, or, the first time, the six-digit `pair` code a person was given, which is answered by `paired` with the token to use from then on. A cable needs neither. Write a whole number with no fraction or exponent, leave out a field you have no value for (never `null`), and write a name and `board` with no JSON escape: a reader may refuse any other form. [LINK.md](../LINK.md) has what each message means, and which of them Tavi's door serves today.

## Answers are open, payloads are closed

What a device sends is strict (`additionalProperties: false`): the owner refuses a field it does not know. What the owner answers is open: a later owner may add a field, and a sidecar should ignore one it does not know. The records in `people.schema.json` are closed too, so that none can carry a password or a token.

## Making them again

The files come from `@tavi/contracts` (`schema-rules.ts`, which also holds the rules):

```bash
pnpm --filter @tavi/contracts run build && node scripts/export-schemas.mjs
```

The vectors come from the table in `packages/contracts/test/fixtures/schema-vectors.mjs`, and the wire's from `wire-vectors.mjs` and `link-vectors.mjs` beside it, which encode their lines with Tavi's codecs. A join's come from `join-vectors.mjs`, which has both halves of its own and uses none of Tavi's; `apps/cli/test/join` runs Tavi's half against them. `tests/schemas.test.ts` fails when a file is not what the contracts give now, when a refinement has no rule, when a file is not valid draft 2020-12 under ajv, when Zod does not give a case's stated result, when ajv disagrees with a case no rule decides, when a rule has no case, and when the codecs do not read a wire vector as it says.

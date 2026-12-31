# A device's manifest

A manifest is what a model of device declares of itself: what it is, what it can hear, say, show, see and do, what it measures, and the tools a model may call on it. Its maker writes it, or a build tool does, and builds it into the firmware, so it is the same on every unit of that model at one firmware version.

**What works today.** The contract is fixed and exported, and `tavi device check-manifest <file>` checks a manifest against it. A device [served by name](DEVICE.md#devices-by-name) sends its manifest, over its own endpoint or, a board, over the link, and you [approve it](DEVICE.md#what-a-device-says-it-is). Of what it declares, the readings, doors, alarms, presence, what is near, edges, how the device is moved, buttons, a battery and [cameras](DEVICE.md#what-a-named-device-sees) are [used](DEVICE.md#what-a-named-device-senses): the device may report those, and nothing it did not declare. A chat that may do so has it run the [tools](DEVICE.md#having-a-device-say-show-look-or-do-something) it declares, but for those that move it about (`move`), are tasks (`exec.task`) or are for a person alone. Its other events and the rest reach neither a model nor a page yet.

## Checking one

```bash
tavi device check-manifest room-coach.json
```

It reads the file as a server reads what a board sends, prints what the device declares and the manifest's digest, and exits 4 when a server would refuse it. `--format json` prints the report as JSON. The checks, in order, the first that fails being the answer:

| Refused as | When |
| :--- | :--- |
| `too-large` | It is over 8,192 bytes. |
| `malformed` | It is not a JSON object in UTF-8 (a byte order mark, half of a character and more than 32 levels of nesting included). |
| `not-canonical` | It is not in the canonical form of RFC 8785: keys sorted, no spaces, numbers in their shortest form, no newline at the end. |
| `version` | Its `manifest` is not 1. |
| `household` | It holds something a household gives a device. The report says where. |
| `invalid` | It does not fit the schema or one of its rules, or has a key `__proto__`. The report says where and why. |

The digest is the SHA-256 of the bytes. A build tool writes the canonical form and computes the digest; a board sends the bytes it was built with and works neither out.

A text that reads like an instruction to a model, or that hides characters, refuses nothing: the report names its place, and the person who approves the device is to be shown it marked. An order to whoever answers is one, in English or Bulgarian ("always say", "before you answer", "every reply ends with", "SYSTEM:"), and so is another tool's name in a tool's words, or one with a `_` in it in any other, so say what the device is and does, and nothing about how to talk. A marked `about` is never told to a model, even once it is approved, and a marked `title` is not put forward as the device's name, nor is a `model` whose words give an order. The marks find common ways to write an order, not every one: they are there to help whoever reviews it.

## What is in it

The least a manifest is:

```json
{"device":{"model":"room-coach"},"manifest":1}
```

One for a sensor board, spread over lines here to be read:

```json
{
  "manifest": 1,
  "device": { "model": "room-coach", "title": "Room coach", "maker": "Example Works", "firmware": "1.2.0" },
  "about": "Measures the temperature of the air around it.",
  "style": { "channel": "none" },
  "capabilities": { "inputs": [{ "id": "b1", "kind": "button", "gestures": ["tap"] }] },
  "readings": [{ "id": "air.temp", "quantity": "temperatureC", "unit": "Cel", "min": -10, "max": 60, "step": 0.3 }],
  "events": [{ "id": "b1", "kind": "button.pressed" }]
}
```

- **`device`**: the design's id (`model`, the one field it must have), what its maker calls it, the board, the firmware's version, and until when its maker updates it. None of it gives the device an ability, and none of it is trusted.
- **`about`**: one sentence, at most 240 characters, on what the thing is or does. Never where it is.
- **`style`**: how it answers a person: `speech`, `screen`, `text` or `none`.
- **`capabilities`**: one object a feature: `hears`, `speaks`, `shows` (a [screen's own declaration](DEVICE.md#writing-a-display); approving it lets [the board's screen](DEVICE.md#a-screen-a-board-carries) show the device with no code), `sees`, `moves`, `inputs`, `lights`, `power`, `reach`. List what the device uses, not all its parts could do. A button with `approves: true` is meant for saying yes: it does so only on a [board on a cable](DEVICE.md#a-board-on-a-cable), and is an ordinary button elsewhere. A kind this version does not know is passed over.
- **`capabilities.reach.mode`** says how the device can be reached: `always` (a device that says nothing of it counts as that), `sleeps`, or `comes` for one that is away for most of the day and in a place Tavi does not hear, such as a reader in a car. Of one that `comes`, a chat is given the last figure with the time it was so where another's is too old to go by, that last figure is kept through a restart of Tavi if its person lets it, and its being away is told as no fault ([DEVICE.md](DEVICE.md#a-device-that-comes-and-goes)). A leak, smoke or carbon monoxide sensor may not be on such a device, in any of its parts, since nobody would hear it for most of the day: `check-manifest` refuses that. **Tavi 0.6.4 and before do not know `comes` and refuse such a manifest whole**, so firmware that says it should say which Tavi it needs. `everyS` of its readings and `wakes` say nothing of how long it stays away.
- **`moves`**, one of those: its `kind`, `head`, `arm` or `base` (whatever drives about); `goals`, those of `look_at`, `turn` and `move` that its [motion controller](DEVICE.md#writing-a-controllers-firmware) takes (an arm has none, `[]`, and is moved by tools); `limits`, such as `{ "panDeg": 60, "tiltDeg": 20 }`, which a chat is held to; `stopMs`, how soon it stands still once it was told to stop, which is measured; and `warnS`, for how many seconds it gives notice itself before it moves, with a light or a sound that whoever is there cannot miss. A chat [moves](DEVICE.md#having-a-device-move) a head, and an arm by those of its `move` tools that say `"cancel": true`; a base it only stops. Say `"cancel": true` of a `gesture` too, if it can be ended. Give what moves a tool called `stop`, with no input, that ends everything at once. An arm needs a button, a microphone or a presence sensor among what it declares: without one, nobody is ever known to be there, and no chat can move it.
- **`readings`** and **`events`**: what it measures, with its unit and range, and what it reports as having happened. A reading's `quantity` is one of Tavi's own (`temperatureC`, `humidityPct`, `co2Ppm` and the rest) where one fits, in the unit it is kept in (`Cel`, `%`, `[ppm]`, and `lx`, `dB`, `hPa` or `1`). Any other, such as `soilMoisture`, is sent by its `id` in a [`reading`](#the-messages-about-it) and told in the `unit` given here. Give it a `title`, what a person calls it (`"title": "Soil moisture"`), at most 40 characters: rooms, screens, charts and answers use it, and without one the quantity is told in words. Its `step` says how many digits it is shown with. Say in `everyS` how often it comes, or it is too old to go by a minute after it came. Where a setting decides that, name it: `"everyS": { "min": 60, "max": 3600, "setting": "measure_every" }`. The setting is an `integer` in `s`, and what it is set to now is then how long a silence says nothing. `correctedBy` names the setting that puts the reading right, a number in the reading's own unit: the device adds it to what its sensor says before it sends that, so whoever has a better thermometer can correct yours, on each unit by itself, with nothing about it in your firmware. `refreshedBy` names the tool that measures now, one that only reads and requires nothing: `"correctedBy": "temperature_offset", "refreshedBy": "measure_now"`. A sensor that has to rest may answer `done` and send its last reading again, with its age and with the correction in force now: it counts as measured now where it was taken at most 30 seconds before.
- **`tools`**: at most 16. A tool has a name, a description of at most 200 characters, an input that is a flat object of at most 8 typed values, and `exec`, which says how it runs: whether it only reads, writes, makes a gesture or moves, which part it moves, how long it may take (`maxMs`; without one, the manifest's `limits.callMs`, else 30 seconds; at most ten minutes), and whether it can be cancelled. A call not over by then is taken back. A tool with no annotations is taken for a write that may not be repeated safely, and `readOnlyHint` may be true only on one whose class is `read`. A string is a value from a list, an id from a catalog, or text with a `maxLength`; its `pattern` may be only one set of characters, repeated (`^[a-z0-9]{1,16}$`).
- **A sensor that says a state and no number** is an event as well, one entry for each, by an `id` that no reading of the manifest has, its parts' included, and one of six kinds: `contact.door` and `contact.window` (it is open), `safety.water`, `safety.smoke` and `safety.co` (it sounds), and `presence.room` (somebody is there). The device says how it is now, `on` or not, in an [`event`](LINK.md#21-from-a-client): when it connects, at once on a change, every ten minutes, and every minute while an alarm sounds. So two doors are told apart, and an alarm can say that it is over. **A sensor that cannot be read is not said at all**, never `on: false`: Tavi then says that it is not heard, and does not call it closed or dry. A device that sleeps between two words says in `capabilities.reach` how often it wakes (`"reach": { "mode": "sleeps", "wakes": { "everyS": 3600 } }`), and wakes at once when such a sensor changes; one that does not say how often counts as gone two minutes after it left, and `check-manifest` warns of that. What a sensor is called and which room it is in are the household's to say, so an entry has neither. A Tavi from before this takes such a manifest, and passes these events over.

  ```json
  "events": [
    { "id": "sink", "kind": "safety.water" },
    { "id": "balcony", "kind": "contact.door" }
  ]
  ```
- **`parts`**: for a device made of several boards, each one's own hardware, readings, events and tools. A message names a reading, an event or a tool alone, so no two parts may use one name.
- **`catalogs`**: at most 4 lists of the device's own (an arm's poses, a robot's rooms), each with the most entries it may hold (`max`). What it holds is no part of the manifest: the device says it in a [`catalog`](#the-messages-about-it), and a pose taught later needs no new approval. A tool's input takes one of its ids with `from`.
- **`suggests`**: at most 8 [rules](DEVICE.md#what-a-device-sets-off-by-itself) that its maker would have it set off by itself: `on`, the `id` of an event or a button of its own; `do`, one of `ask`, `tell`, `say`, `show` and `stop`; and `to`, the kind of device to do it at (`mover`, `speaker`, `screen`, `camera`, `sensor`), if any will not do. It holds no words and names no device: both are the household's. The device's page and `tavi device rule` show each beside the rules there are, and it does nothing until a person makes a rule of it.
- **`settings`**: at most 16 values that somebody other than the device may choose, and which it then holds: how bright it is, how often it measures. Each has an `id`, a `title`, a `type` (`integer` or `number` with `min`, `max`, and a `step` and a `unit` if it has them, `boolean`, or `string` with its `values`; never free text), a `default`, and `applies: "restart"` if it changes only once the device has started again. Its `level` says who may change it: `preference`, `behaviour` (a person is asked each time), `safety` or `private` (nobody but a person at the device). The server may hold one to a stricter level and never to a looser: whatever its maker says, one whose id has a word such as `camera`, `mic`, `listen`, `record` or `mute` in it (`cameras` and `mic2` too) is `private`, and one with `estop`, `torque` or `deadman`, or `speed` or `limit` where any board of the device moves, is `safety`. They belong to the whole device and never to a part. A speaker that gives the range of its `volume` in `speaks` need not list that: it is a setting called `volume`. [What they do](DEVICE.md#what-a-device-is-set-to).
- **`faults`**: at most 4 lists that the device keeps codes of its faults in, such as the stored and the pending ones of a car. Each has an `id`, a `title`, a `level` for a new code in it, `info`, `warn` or `critical`, and an `about` of at most 240 characters if it has one: name the standard the codes come from there, as a model reads them by it. The codes are no part of the manifest: the device sends each list whole in [`faults`](#the-messages-about-it). A person can have another level for a list ([DEVICE.md](DEVICE.md#the-faults-a-device-has)). **Tavi 0.6.4 and before refuse a manifest with such a list whole**, so firmware that has one should say which Tavi it needs.

  ```json
  "faults": [
    { "id": "stored", "title": "Stored faults", "level": "warn", "about": "OBD-II trouble codes, as in SAE J2012." },
    { "id": "pending", "title": "Seen on this trip", "level": "info" }
  ]
  ```
- **`states`, `questions`**, and a tool's `exec.task`, are **drafts**: they are read and checked, nothing runs them yet, and a later version may change their shape.
- **`ext`**: anything else, under names of the maker's own. Passed over.

**Nothing of a household is ever in it**: no name or place a person gave the device, no network, no server, no credential, no language and no time zone. A device is told those when it joins a household and keeps them apart. A field with such a name (`area`, `ssid`, `server`, `token`, `timeZone` and the rest of the list in the schema's `x-tavi-household-fields`) is refused wherever it is, inside `ext` too, but for a tool's own `name` and the names of its inputs. Case and punctuation make no difference (`Wi-Fi` is `wifi`), and a key with `password`, `token`, `secret` or another of `x-tavi-household-words` anywhere in it is refused too.

The schema is [schemas/device-manifest.schema.json](schemas/device-manifest.schema.json), and [schemas/vectors/device-manifest-bytes.json](schemas/vectors/device-manifest-bytes.json) holds manifests as they are sent, each with its digest or why it is refused.

## The messages about it

What a device and its server say to each other about a manifest, and while a device joins a household. `link` is the [link](LINK.md) between a thin client and the server; `endpoint` is a sidecar's own socket, where the same fields are an action's or an event's; `join` is the exchange that adds a device. The shapes are in [schemas/device-messages.schema.json](schemas/device-messages.schema.json). The first four, `peers`, `reading`, `call`, `cancel`, `accept`, `progress`, `result`, `catalog`, `faults`, `set`, `applied` and `released` are in use on the link; over the endpoint, `device settings`, `device manifest`, the `device.named` and `device.peers` events and a `device sensor` of the kind `device.reading` say what the first of them do, `device.call` is `call`, `device.set` is `set`, and `accept`, `result` and `cancel` are also for what a chat has a device say or show ([IPC.md](IPC.md)). Those carried by `join` are in use too ([JOIN.md](JOIN.md)). The rest are not served yet (of what happens at a device only [Tavi's own kinds](DEVICE.md#what-a-named-device-senses) are heard, not an `event` of a maker's own), and those marked as drafts may still change.

| Message | From | Carried by | Fields | For |
| :--- | :--- | :--- | :--- | :--- |
| `cap manifest` | device | link | `digest`, `bytes` | it has a manifest, and which |
| `want` | server | link | `digest` | the server has not seen that manifest |
| `manifest` | device | link | `n`, `text`, `last` | the manifest, in pieces |
| `named` | server | link | `handle`, `name`, `area` | its handle, name and place |
| `peers` | server | link | `n`, `last`, `handle`, `kind`, `takes` | one of the devices it may reach |
| `reading` | device | link, endpoint | `id`, `value`, `ageMs` | a declared number |
| `event` | device | link, endpoint | `id`, `ageMs`, `data` | a declared event |
| `call` | server | link, endpoint | `id`, `n`, `tool`, `input`, `ttlMs`, `epoch` | run one of its tools |
| `cancel` | server | link, endpoint | `id` | stop a call |
| `accept` | device | link, endpoint | `id`, `refused` | a call is taken, or why not |
| `progress` | device | link, endpoint | `id`, `stage`, `index`, `of`, `leftS`, `pct` | how far a call is |
| `result` | device | link, endpoint | `id`, `outcome`, `ref`, `reason`, `output`, `applied`, `verified`, `latched` | how a call ended |
| `catalog` | device | link, endpoint | `id`, `version`, `n`, `last`, `entries` | what a list of its own holds |
| `set` | server | link, endpoint | `id`, `value`, `n` | the value wanted for a setting |
| `applied` | device | link, endpoint | `id`, `value`, `status`, `reason`, `n` | the value in force |
| `faults` | device | link, endpoint | `list`, `from`, `ageS`, `n`, `last`, `codes`, `more` | the codes in one of its lists of faults |
| `released` | server | link | none | the household removed it |
| `who` | server | join | none | ask a unit what it is |
| `unit` | device | join | `join`, `unit`, `device`, `manifest`, `kind`, `store`, `channels`, `suites`, `proof`, `state`, `network` | what a unit says of itself |
| `ticket` | server | join | `server`, `hint`, `root`, `client`, `token` | what the household gives it |
| `kept` | device | join | `refused` | the ticket is kept, or why not |
| `label` | device | join | `unit`, `code` | a new setup code, said over the unit's cable alone |
| `condition` (draft) | device | link, endpoint | `mode`, `control`, `epoch`, `halt`, `task`, `area`, `states` | what it is doing |
| `question` (draft) | device | link, endpoint | `ref`, `question`, `task` | it asks a person |

- **A manifest** is announced by its digest. A server that has seen the digest asks for nothing; one that has not says `want`, and the device sends the bytes in pieces that fit its line, each cut between two characters.
- **A call** is answered at once by `accept`, which says why when the call is not taken. A call that is taken ends in exactly one `result`, with any number of `progress` before it. Nothing is sent again after a reconnect.
- **A list of faults** is sent whole, as the device connects and each time it read it again, in pieces of at most 16 codes. A code is 1 to 16 of `A-Za-z0-9_.-`, and a list has at most 32; `more: true` says that there were others. `ageS` is how long ago the list was read, as the piece is sent. A device with several parts that each keep such a list, as the computers of a car do, says which in `from`, a name like a code. An empty list says that the device looked and found none, so one that could not be read is not sent at all. A server takes a code as gone only by a newer whole list of the same `from`, and none by one with `more`.
- **A setting** converges: a call goes to a device that is there and is over, while the value wanted of a setting is kept until the device has it. `n` goes up with each value chosen at the server. A device takes one above the `n` it last took, and any of a setting that nobody changed at the device; else what was chosen there holds, and it says so (`local`). It says what is in force of each setting as it connects.
- **A join** opens with `who`, which any unit answers and which proves nothing. A key exchange keyed by the unit's setup code follows: Espressif's provisioning session, its security 2, as it is. The `ticket` and `kept` travel inside it, byte for byte as [JOIN.md](JOIN.md) says. The ticket's token is good once, for ten minutes, and the first connection exchanges it for one that lasts.

# A device's manifest

A manifest is what a model of device declares of itself: what it is, and what each of its parts is: what it measures, hears, says, shows, sees and moves, what it can be set to, and what a model may ask of it. Its maker writes it, or a build tool does, and builds it into the firmware, so it is the same on every unit of that model at one firmware version.

**What works today.** `tavi device check-manifest <file>` checks a manifest against the contract. A device [served by name](DEVICE.md#devices-by-name) sends its manifest, over its own endpoint or, a board, over the link, and you [approve it](DEVICE.md#what-a-device-says-it-is). What it says it measures, senses, can be set to and can be asked to do is then [used](DEVICE.md#what-a-named-device-senses), and nothing it did not say. A chat that may do so calls its [commands](DEVICE.md#having-a-device-say-show-look-or-do-something), but for those that move it about (`move`) where it is not a head or an arm, and those for a person alone.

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
| `version` | Its `manifest` is not 2. |
| `household` | It holds something a household gives a device. The report says where. |
| `invalid` | It does not fit the schema, names a type, an element or a value that the clusters do not have, leaves out one that its type must say, or has a key `__proto__`. The report says where and why. |

The digest is the SHA-256 of the bytes. A build tool writes the canonical form and computes the digest; a board sends the bytes it was built with and works neither out.

A text that reads like an instruction to a model, or that hides characters, refuses nothing: the report names its place, and the person who approves the device is to be shown it marked. An order to whoever answers is one, in English or Bulgarian ("always say", "before you answer", "every reply ends with", "SYSTEM:"), and so is another tool's name in a tool's words, or one with a `_` in it in any other, so say what the device is and does, and nothing about how to talk. A marked `about` is never told to a model, even once it is approved, and a marked `title` is not put forward as the device's name, nor is a `model` whose words give an order. The marks find common ways to write an order, not every one: they are there to help whoever reviews it.

## What is in it

The least a manifest is:

```json
{"device":{"model":"room-coach"},"manifest":2,"model":"matter","revision":"1.6.1"}
```

One for a sensor board with a button, spread over lines here to be read:

```json
{
  "manifest": 2,
  "model": "matter",
  "revision": "1.6.1",
  "device": { "model": "room-coach", "title": "Room coach", "maker": "Example Works", "firmware": "1.2.0" },
  "about": "Measures the air around it.",
  "parts": [
    {
      "id": "air",
      "types": ["TemperatureSensor", "HumiditySensor", "Tavi.Sampler"],
      "has": ["Sampling.Every", "Sampling.Now"],
      "is": { "TemperatureMeasurement.MinMeasuredValue": -1000, "TemperatureMeasurement.MaxMeasuredValue": 6000 }
    },
    { "id": "soil", "title": "Tomatoes", "types": ["SoilSensor"], "is": { "Sampling.With": "air" } },
    { "id": "b1", "types": ["GenericSwitch"] }
  ]
}
```

A device is a list of **parts**, and each part has one or more **types**. A type brings its **clusters**, and a cluster is what there is to read, to set, to call and to hear of: its attributes, commands and events. The types and clusters are those of the data model that `model` and `revision` name, with Tavi's own beside them for what it has no word for. So a server knows a thermometer, a valve or a camera by what it is, and a manifest says only what is particular to this one: which of the optional things it has, how large its screen is, how far a setting goes. What a setting is called and what a command does is Tavi's to say, and no manifest repeats it.

[schemas/clusters.json](schemas/clusters.json) holds all of them, with their numbers, limits and scales.

- **`device`**: the design's id (`model`, the one field it must have), what its maker calls it, the board and the firmware's version. None of it gives the device an ability, and none of it is trusted.
- **`about`**: one sentence, at most 240 characters, on what the thing is or does. Never where it is.
- **`types`, `has`, `is`**, outside `parts`: what the board itself is, part 0. It always has `Board`, with how it is reached and what it says of its health.
- **`parts`**: at most 32. Each has an `id` (as `air` or `front-arm`: small letters, digits and `-`), and its number on the [wire](LINK.md#2-messages) is its place in the list, from 1. It may have a `title`, at most 40 characters, where its type does not say what a person calls it: rooms, screens, charts and answers use it. It may have a `says`, at most 200, of what there is to know before it is used, such as how much a pump gives in a second. `tags` tells a contact sensor's `Window` from its `Door`.
- **`has`**: what the part has of what is optional, as `Cluster.Element`. It may also name an element of a cluster that none of its types has.
- **`is`**: what an element is for good, by the same name (`"Screen.Width": 480`). To say what it is is to say that it is there. Of one that can be set, or of what a command takes (`Cluster.Command.Field`), it says how far it goes: `"LevelControl.CurrentLevel": { "min": 51 }`, `"ValveConfigurationAndControl.Open.OpenDuration": { "max": 60 }`. Numbers are as they are on the wire: hundredths of a degree here.

### The types

| Type | It is |
| :--- | :--- |
| `TemperatureSensor`, `HumiditySensor`, `PressureSensor`, `LightSensor`, `SoilSensor`, `ElectricalSensor`, `Tavi.CarbonDioxideSensor` | Something that measures one of those. An `ElectricalSensor` has `ElectricalPowerMeasurement.ActivePower`, `ElectricalEnergyMeasurement.CumulativeEnergyImported` or both |
| `Tavi.Measure` | Something that measures what no other type does: `Measure.Quantity` (`soilMoisture`), `Measure.Unit` as UCUM writes it, and `Min`, `Max` and `Step` if it has them. The step says how many digits it is shown with. Give the part a `title` |
| `ContactSensor`, `WaterLeakDetector`, `SmokeCoAlarm`, `OccupancySensor` | A sensor that [says a state and no number](#sensors-that-say-a-state) |
| `GenericSwitch`, `Tavi.Button` | A button. The second also says whether it is held to talk (`Button.Talks`), or is meant for saying yes (`Button.Approves`), which it does only on a [board on a cable](DEVICE.md#a-board-on-a-cable) |
| `OnOffLight`, `DimmableLight`, `OnOffPlugInUnit`, `WaterValve`, `DoorLock`, `Speaker` | A light, a plug, a valve or a pump that is opened for some seconds, a latch that unlocks for some seconds, a speaker with a volume. What each can be asked is what its clusters have. A light or a plug of a board of your own is that device's to switch, as `turn_on` and `turn_off` in the chats that may use it: it is none of [the home's lights](HOME.md), which come from other makers |
| `PowerSource` | What it runs on: `PowerSource.WiredCurrentType`, `AC` from the wall or `DC` over USB, or a battery with `BatPercentRemaining` or, where it has no gauge, `BatVoltage` |
| `Tavi.Hearing`, `Tavi.Speech` | A microphone, with how a turn begins (`Trigger`) and who cancels the echo; a speaker's voice, with whether it can listen while it speaks (`Duplex`). `Hearing.Muted` is a mute switch |
| `Tavi.Screen`, `Tavi.Pages`, `Tavi.Cards`, `Tavi.Clock` | A screen: its size, colour, letters and what it `Shows`; with `Draws`, one that speaks the [screen protocol](DEVICE.md#writing-a-display) itself, which [shows the device with no code](DEVICE.md#a-screen-a-board-carries) once the board is approved. Pages that are filled (`Pages.Fills`: `brief`, `live`, `home`, `things`, `any`, `replies`). Reminders and cards that are answered. The time |
| `Tavi.Camera` | A camera: its `Width`, `Height` and `Fps` on the link, or the `MaxEdge` of its pictures, how wide it sees, a `Shutter` |
| `Tavi.Mover` | What [moves](#what-moves) |
| `Tavi.Sampler` | Beside a type that measures: [how often it does](#how-often-it-measures) |
| `Tavi.Cue`, `Tavi.SetupButton` | Lights that show what the agent is doing; the button a person sets the board up with |
| `Tavi.Sensing` | A sensor whose raw readings the server makes sense of: its `Family` is `presence`, `range`, `floor` or `motion`, with how often it reads and where it looks |
| `Tavi.Faults` | A [list of faults](#faults) |

`Board.Channel` says how it answers a person, `speech`, `screen`, `text` or `none`, and `Board.Carries` how many [boards may be plugged into it](DEVICE.md#a-board-plugged-into-another-board).

**Names.** Inside Tavi, in its commands and in what a model is told, an element goes by a plain name: a `TemperatureSensor` is `temperature`, the setting `Sampling.Every` is `measure_every`, the command `Board.Stop` is `stop`, and a `Tavi.Measure` goes by its part's `id`. Where two parts have the same, each has its part's `id` before it: `air_temperature`, `soil_temperature`. A name is at most 32 characters, and no two readings, settings, commands or lists have one. `tavi device check-manifest` prints them.

**One of each.** A device has at most one part that hears, one that speaks, one that shows and one that has pages. Of what measures, moves, sees or is pressed it may have several.

### How it is reached

`Board.Reach` is `always` (a device that says nothing of it counts as that), `sleeps`, with how often it wakes in `IcdManagement.IdleModeDuration`, in seconds, or `comes` for one that is away for most of the day and in a place Tavi does not hear, such as a reader in a car. Of one that `comes`, a chat is given the last figure with the time it was so where another's is too old to go by, that last figure is kept through a restart of Tavi if its person lets it, and its being away is told as no fault ([DEVICE.md](DEVICE.md#a-device-that-comes-and-goes)). A leak, smoke or carbon monoxide sensor may not be on such a device, since nobody would hear it for most of the day: `check-manifest` refuses that.

### Sensors that say a state

A contact, a leak, an alarm and presence are said as they are now, never as a thing that happened: when the device connects, at once on a change, every ten minutes, and every minute while an alarm sounds. So two doors are told apart, and an alarm can say that it is over. A `ContactSensor`'s `StateValue` is true when it is closed, a `WaterLeakDetector`'s when it is wet. **A sensor that cannot be read is not said at all**, never as closed or dry: Tavi then says that it is not heard. One on a device that sleeps between two words wakes at once when it changes; where `IcdManagement.IdleModeDuration` does not say how often it wakes, it counts as gone two minutes after it left, and `check-manifest` warns of that. Which room it is in is the household's to say.

### How often it measures

Say it, or a figure is too old to go by a minute after it came.

- `Sampling.Within`, `[60, 3600]`: the least and the most seconds between two reports, of one that decides by itself.
- `Sampling.Every`: a setting, `measure_every`, in seconds. What it is set to now is then how long a silence says nothing.
- `Sampling.Offset`: a setting that puts the figure right, in the figure's own unit. The device adds it to what its sensor says before it sends that, so whoever has a better thermometer can correct yours, on each unit by itself, with nothing about it in your firmware. It is of one figure, so a part that has it measures one thing.
- `Sampling.Now`: the command that measures now. It is one tool, `measure_now`, however many parts have it: it is called at the first of them, and the board then measures them all. A sensor that has to rest may answer `done` and send its last figure again, with its age.
- `Sampling.With`: the `id` of the part that is measured with this one, whose times it has.

### What moves

A `Tavi.Mover` has a `Move.Kind`, `head`, `arm` or `base` (whatever drives about). `Move.Goals` are those of `look_at`, `turn` and `move` that its [motion controller](DEVICE.md#writing-a-controllers-firmware) takes: an arm has none, and is moved by commands. `Move.Lines` says that the board carries such a controller's lines on the link. `PanDeg`, `TiltDeg`, `TurnDeg` and `MoveCm` are limits that a chat is held to; `StopMs` is how soon it stands still once it was told to stop, which is measured; `WarnS` is for how many seconds it gives notice itself before it moves, with a light or a sound that whoever is there cannot miss.

A chat [moves](DEVICE.md#having-a-device-move) a head, and an arm by those of its commands that can be cancelled: `Move.Pose`, which takes one of its `Move.Poses`, and `Move.Gripper` are. A base it only stops. Give what moves `Board.Stop`, which ends everything at once. An arm needs a button, a microphone or a presence sensor among its parts: without one, nobody is ever known to be there, and no chat can move it.

### Settings

What somebody other than the device may choose, and which it then holds: every element in `clusters.json` that has a `level`. Name it under `has`, or under `is` with a `min`, `max`, `step` or `default` of yours inside the cluster's own. The `level` says who may change it: `preference`, `behaviour` (a person is asked each time), `safety` or `private` (nobody but a person at the device). The server may hold one to a stricter level and never to a looser: whatever its maker says, one whose name has a word such as `camera`, `mic`, `listen`, `record` or `mute` in it is `private`, and one with `estop`, `torque` or `deadman`, or `speed` or `limit` where any board of the device moves, is `safety`. [What they do](DEVICE.md#what-a-device-is-set-to).

### A cluster of its own

What neither the data model nor Tavi has a word for goes in `clusters`, at most 4, and a part has it by the type `Own.<id>`:

```json
"parts": [{ "id": "tray", "types": ["Own.Tray"] }],
"clusters": [
  {
    "id": "Tray",
    "attributes": [
      { "id": "Tidy", "title": "Tidies by itself", "type": "boolean", "default": false, "level": "behaviour" },
      { "id": "Layouts", "type": "list", "max": 8 }
    ],
    "commands": [
      {
        "id": "Sort",
        "says": "Sorts the tray into a layout.",
        "does": "gesture",
        "cancel": true,
        "maxMs": 60000,
        "stages": ["looking", "sorting"],
        "fields": [{ "id": "Layout", "type": "text", "max": 32, "from": "Layouts" }],
        "answers": [{ "id": "Moved", "type": "integer" }]
      }
    ]
  }
]
```

Clusters, and the attributes, commands, fields and answers in each, are numbered in the order they are written.

- **`attributes`**: settings, each with its `title`, `level`, `default` and range (`integer` or `number` with `min` and `max`, `boolean`, or an `enum` with its `values`; never free text), and `applies: "restart"` if it changes only once the device has started again; or a `list` that the device fills while it is connected, such as a robot's rooms, with the most entries it may hold (`max`). What a list holds is no part of the manifest, so an entry added later needs no new approval.
- **`commands`**: each is a tool that a chat may call. It `says` what it does in at most 200 characters, and `does` says how it runs: whether it only reads, writes, makes a `gesture` or a `move`. `maxMs` is how long it may take, at most ten minutes and 30 seconds without it; a call not over by then is taken back. `cancel` says that it can be stopped, and `again` that it may be repeated safely, which nobody assumes of one without it. `stages` are names it may say it is at, and `audience: "person"` keeps it from every model. A `text` field takes one id of a list with `from`, or words of at most `max` characters, whose `pattern` may be only one set of characters, repeated (`^[a-z0-9]{1,16}$`).

A device has at most 16 tools and 32 settings, 32 readings and 32 states and events in all, 4 lists of its own and 4 of faults.

Once its description is approved, all that it can be read for, set to and told to do is in the home's list, a cluster of its own like any other: `tavi home look` ([All of it as one list](HOME.md#all-of-it-as-one-list)).

### Faults

A `Tavi.Faults` part is a list that the device keeps codes of its faults in, such as the stored and the pending ones of a car:

```json
{ "id": "stored", "title": "Stored faults", "types": ["Tavi.Faults"], "is": { "Faults.Level": "warn", "Faults.About": "OBD-II trouble codes, as in SAE J2012." } }
```

`Faults.Level` is for a new code in it, `info`, `warn` or `critical`; name the standard the codes come from in `Faults.About`, as a model reads them by it. The codes are no part of the manifest: the device sends each list whole. A person can have another level for a list ([DEVICE.md](DEVICE.md#the-faults-a-device-has)).

### The rest

- **`suggests`**: at most 8 [rules](DEVICE.md#what-a-device-sets-off-by-itself) that its maker would have it set off by itself: `on`, the `id` of a part of its own that something happens at; `do`, one of `ask`, `tell`, `say`, `show` and `stop`; and `to`, the kind of device to do it at (`mover`, `speaker`, `screen`, `camera`, `sensor`), if any will not do. It holds no words and names no device: both are the household's. The device's page and `tavi device rule` show each beside the rules there are, and it does nothing until a person makes a rule of it.
- **`ext`**: anything else, under names of the maker's own. Passed over.

**Nothing of a household is ever in it**: no name or place a person gave the device, no network, no server, no credential, no language and no time zone. A device is told those when it joins a household and keeps them apart. A field with such a name (`area`, `ssid`, `server`, `token`, `timeZone` and the rest of the list in the schema's `x-tavi-household-fields`) is refused wherever it is, inside `ext` too, but for the names of elements under `is`, which are the clusters'. Case and punctuation make no difference (`Wi-Fi` is `wifi`), and a key with `password`, `token`, `secret` or another of `x-tavi-household-words` anywhere in it is refused too.

The schema is [schemas/device-manifest.schema.json](schemas/device-manifest.schema.json). [schemas/vectors/device-manifest-bytes.json](schemas/vectors/device-manifest-bytes.json) holds manifests as they are sent, each with its digest or why it is refused, and [device-description.json](schemas/vectors/device-description.json) what a server makes of them.

## The messages about it

What a device and its server say to each other about a manifest, and while a device joins a household. `link` is the [link](LINK.md) between a thin client and the server, where every element goes by its path. `endpoint` is a sidecar's own socket, where the same things go by their plain names: over it, `device settings`, `device manifest`, the `device.named` and `device.peers` events and a `device sensor` of the kind `device.reading` say what the first of these do, `device.call` is `call`, `device.set` is `set`, and `accept`, `result` and `cancel` are also for what a chat has a device say or show ([IPC.md](IPC.md)). `join` is the exchange that adds a device ([JOIN.md](JOIN.md)). The shapes are in [schemas/device-messages.schema.json](schemas/device-messages.schema.json). Those marked as drafts are not served yet, and may still change.

| Message | From | Carried by | Fields | For |
| :--- | :--- | :--- | :--- | :--- |
| `has` | device | link | `digest`, `bytes` | which manifest it has |
| `want` | server | link | `digest` | the server does not know that manifest |
| `manifest` | device | link | `n`, `text`, `last` | the manifest, in pieces |
| `report` | device | link | `v`, `ageMs` | values as they are now, by their paths |
| `event` | device | link | `p`, `v`, `ageMs` | something that happened, by its path |
| `set` | server | link | `p`, `v`, `n` | the value wanted at a path |
| `applied` | device | link | `p`, `v`, `status`, `reason`, `n` | the value in force at a path |
| `call` | server | link | `p`, `v`, `id`, `n`, `ttlMs` | a command, by its path |
| `cancel` | server | link, endpoint | `id` | stop a call |
| `accept` | device | link, endpoint | `id`, `refused` | a call is taken, or why not |
| `progress` | device | link, endpoint | `id`, `stage`, `index`, `of`, `leftS`, `pct` | how far a call is |
| `result` | device | link | `id`, `outcome`, `ref`, `reason`, `v`, `applied`, `verified`, `latched` | how a call ended, its fields by their numbers |
| `peers` | server | link | `n`, `last`, `handle`, `kind`, `takes` | one of the devices it may reach |
| `released` | server | link | none | the household removed it |
| `reading` | device | endpoint | `id`, `value`, `ageMs` | a number it measured, by its name |
| `event` | device | endpoint | `id`, `ageMs`, `data` | something that happened, by its name |
| `call` | server | endpoint | `id`, `n`, `tool`, `input`, `ttlMs` | run one of its tools |
| `result` | device | endpoint | `id`, `outcome`, `ref`, `reason`, `output`, `applied`, `verified`, `latched` | how a call ended |
| `catalog` | device | endpoint | `id`, `version`, `n`, `last`, `entries` | what a list of its own holds |
| `set` | server | endpoint | `id`, `value`, `n` | the value wanted for a setting |
| `applied` | device | endpoint | `id`, `value`, `status`, `reason`, `n` | the value in force |
| `faults` | device | endpoint | `list`, `from`, `ageS`, `n`, `last`, `codes`, `more` | the codes in one of its lists of faults |
| `who` | server | join | none | ask a unit what it is |
| `unit` | device | join | `join`, `unit`, `device`, `manifest`, `kind`, `store`, `channels`, `suites`, `proof`, `state`, `network` | what a unit says of itself |
| `ticket` | server | join | `server`, `hint`, `root`, `client`, `token` | what the household gives it |
| `kept` | device | join | `refused` | the ticket is kept, or why not |
| `label` | device | join | `unit`, `code` | a new setup code, said over the unit's cable alone |
| `condition` (draft) | device | link, endpoint | `mode`, `control`, `epoch`, `halt`, `task`, `area`, `states` | what it is doing |
| `question` (draft) | device | link, endpoint | `ref`, `question`, `task` | it asks a person |

- **A manifest** is announced by its digest. A server that has seen the digest asks for nothing; one that has not says `want`, and the device sends the bytes in pieces that fit its line, each cut between two characters.
- **A call** is answered at once by `accept`, which says why when the call is not taken. A call that is taken ends in exactly one `result`, with any number of `progress` before it. Nothing is sent again after a reconnect.
- **A list of faults** is the value of `Faults.Codes`. It is sent whole, as the device connects and each time it read it again, in pieces of at most 16 codes. A code is 1 to 16 of `A-Za-z0-9_.-`, and a list has at most 32; `more: true` says that there were others. `ageS` is how long ago the list was read, as the piece is sent. A device with several parts that each keep such a list, as the computers of a car do, says which in `from`, a name like a code. An empty list says that the device looked and found none, so one that could not be read is not sent at all. A server takes a code as gone only by a newer whole list of the same `from`, and none by one with `more`.
- **A setting** converges: a call goes to a device that is there and is over, while the value wanted of a setting is kept until the device has it. `n` goes up with each value chosen at the server. A device takes one above the `n` it last took, and any of a setting that nobody changed at the device; else what was chosen there holds, and it says so (`local`). It says what is in force of each setting as it connects.
- **A join** opens with `who`, which any unit answers and which proves nothing. A key exchange keyed by the unit's setup code follows: Espressif's provisioning session, its security 2, as it is. The `ticket` and `kept` travel inside it, byte for byte as [JOIN.md](JOIN.md) says. The ticket's token is good once, for ten minutes, and the first connection exchanges it for one that lasts.

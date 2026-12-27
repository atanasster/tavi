# The link: a small board and its server

The link is what a small board of your home (a sensor, a button, a room's microphone and speaker, a screen, a camera) and the Tavi it belongs to say to each other. Such a board, a **thin client**, senses, shows and plays, and runs none of the thinking: no model, no database, no detector it cannot afford. It dials one server, which speaks for it. In Tavi that server is the **door** ([`tavi door`](CLI.md#tavi-door)); here and in the messages themselves it is also called the hub.

This is for whoever writes a board's firmware. To use a board, read [DEVICE.md](DEVICE.md#devices-by-name).

The messages are fixed by schemas and test vectors, which are generated from Tavi's contracts and are right where this page is not:

- [`link.schema.json`](schemas/link.schema.json): every message, each way.
- [`vectors/link-messages.json`](schemas/vectors/link-messages.json), [`link-lines.json`](schemas/vectors/link-lines.json) and [`link-headers.json`](schemas/vectors/link-headers.json): what each side must accept and refuse. [The schemas' own page](schemas/README.md) says how a reader uses them.

**What works today.** The door serves version 1 of the link over the network (3) and, on macOS and Linux, on a serial cable to its own computer (4). It takes a board's words, readings, presses, battery and pictures, and shows it the reply, the short form of a spoken one, the time, reminders, prices, cards and lights. It hears a microphone while a button is held to talk, where the household set up [speech](DEVICE.md#talking-to-a-board), and says the reply aloud on a board with a speaker. It carries the lines of [boards plugged into another](DEVICE.md#a-board-plugged-into-another-board). It carries the frames of a paired [screen](DEVICE.md#a-screen-a-board-carries). It carries the lines of a [motion controller](DEVICE.md#a-controller-a-board-carries) that passed a check. No capability is refused but `wake`, which is refused (`later`). Each message below that the door does not send or use yet is marked **later**.

## 1. Classes

A client is sorted by what it can carry. Its class decides its transport and which capabilities it may declare. One its class may not declare is refused (`class`), and the rest of the client is taken.

| Class | Transport | May declare |
| :--- | :--- | :--- |
| `S`, serial: an Uno, a Nano, a Mega, a Pico, an STM32 | The serial line (4), over USB or a UART | `sensor`, `input`, `cue`, `battery`, `manifest` |
| `W`, a Wi-Fi microcontroller: an ESP32, an Uno R4 WiFi, a Pico W | A secure WebSocket (3) | All of `S`, and `camera`, `audio.in`, `audio.out`, `wake`, `gateway`, `display`, `motion`, `text`, `clock`, `brief`, `remind`, `live`, `card`, `home` |
| `L`, a Linux board: a Pi, an RK3588 | A secure WebSocket (3) | All of `W` |

## 2. Messages

Version 1 of the link. Both transports carry the same messages, each a JSON object of fields. Over a WebSocket a message is a text frame holding the object with its `type` added; over serial it is a line whose type is the line's (4). Field names are camelCase. A field the type does not name is refused (`malformed`), as is a number out of its range. Leave out a field you have no value for; never send `null`.

A name (a client's, a capability's `id`, a sensor part's) is 1 to 32 of `A-Za-z0-9_.-`.

### 2.1 From a client

| Type | Fields | Meaning |
| :--- | :--- | :--- |
| `hello` | `link` (1), `client` (its name), `class`, `board` (1 to 32 printable ASCII), `caps` (how many `cap` messages follow, 0 to 16); serial: `maxLine` (128 to 1024, else 512); over the network: exactly one of `token` (64 lower-case hex), `pair` (six digits) or `ticket` (64 lower-case hex); and of a board that has an id of its own, always with a `ticket` and best with every hello, `unit`: `id` (32 lower-case hex), `kind` (`bench`, `sealed`) and `store` (`open`, `encrypted`) (3) | The first message on every connection. `link` names the link, so a board is never mistaken for a motion controller, whose line looks alike |
| `asks` | `link` (1), `unit` (its id, 32 lower-case hex), `port` (1 to 65535: where it answers whoever would join it) | In place of `hello`, from a unit that has no home and whose person picked this server on its screen: it asks to be added (3). On a cable it is `order` |
| `cap` | `cap` and that capability's fields (2.3) | One capability; exactly `caps` of them follow `hello`, before anything else |
| `sensor` | `part`, `ageMs`, `reading` | A sensor part's raw reading, taken `ageMs` ago, in one of the forms below |
| `reading` | `id`, `value` (a number), `ageMs` | A reading that its [manifest](DEVICE-MANIFEST.md) declares, by its id there, for what no family of sensor parts reads. From a client with no `manifest` it is `unknown` |
| `accept` | `id` (the `call`'s), and `refused` (`busy`, `refused`, `invalid`, `unknown`, `limit`, `not_ready`, `wrong_mode`, `not_in_control`, `stale`) when it is not taken | At once after a `call`, within 2 s: it is taken, or why not (5) |
| `progress` | `id`, and what it knows of `stage` (a name), `index` and `of`, `leftS` (seconds), `pct` (0 to 100) | How far a call is. None is needed, and more than one a second is no use |
| `result` | `id`, `outcome` (`done`, `failed`, `cancelled`, `expired`, `blocked`, `limit`, `interrupted` and, of a task, `started`, `stopped`, `replaced`), and what it knows of `reason` (`obstacle`, `edge`, `lifted`, `stall`, `fault`, `deadman`, `timeout`, `unreachable`, `battery`, `safety`, `person`, `app`, `schedule`, `newer`, `link`), `output` (what it found: at most 8 named values, each a number, a boolean or a name with no space in it), `applied` (the same, of what it did where that is not what was asked), `verified` (`measured`, `judged`, `none`: how it knows), `latched` (it takes no more until a person clears it there) and `ref` (of a task). Tasks are **later** | A call that was taken is over. Once each |
| `catalog` | `id` (one of its manifest's `catalogs`), `version` (counts up as it changes), `n` (from 0), `last`, `entries` (each an `id`, and a `title` and a `version` if it has them) | What a list of its own holds: all of it, in pieces that fit a line, as it is welcomed and whenever it changes. From a client with no `manifest` it is `unknown` |
| `applied` | `id` (one of its manifest's `settings`, or `volume`), `value` (what is in force), `status` (`applied`, `pending`, `clamped`, `refused`, `local`), and what it knows of `n` (of the last `set` of it that it took or refused; none before the first) and, with `refused`, `reason` (`read_only`, `out_of_range`, `not_now`, `level`, `unknown`) | What a setting stands at: each of them as it is welcomed, one that was changed at the board, and in answer to each `set` (5). From a client with no `manifest` it is `unknown` |
| `input` | `id`, `event` (`press` and `release` for a button; `on` or `off` for a mute switch), `ageMs`; with `release`, and only then, `heldMs` | A control moved. `heldMs` is how long the button was held, by the board's own clock, so a slow network makes no tap a hold. A board that cannot tell a release sends none, and its button cannot be given a question (5) |
| `health` | `uptime` (seconds), and what it has of `rssi` (dBm, -127 to 0), `heapFree` (bytes), `tempC` (-40 to 125); from a board with a `battery`, `batteryPct` (0 to 100) and, only beside it, `charging` and `batteryMv` (0 to 60000) | Every 10 s (6) |
| `pong` | `n` | The answer to the server's `ping` with the same `n` |
| `trusts` | `root` (64 lower-case hex) | It keeps the root it was sent and trusts that too: the SHA-256 of its DER (3) |
| `leaving` | none | From a unit that is being reset: it erases what the household gave it, and is new again (3) |
| `answer` | `id` (the `remind`'s or the `card`'s), `answer` (a reminder's: `done`, or `later`, to come back in ten minutes; a card's: `yes` or `no`) | What the person made of a reminder or a card shown to them. A board may send ten at once and then one a second; more are dropped unanswered |
| `open` | `id` (the client's own count on this connection), `room` and `reading` as the home has them, and `ago`: 0 for the last 24 hours as they went by, whatever a clock that was changed in them says, or 1 to 29 for the day so many days ago, from midnight to midnight | A person opened the chart of a reading that is kept. The server answers with its `chart`, and of several that it was asked for meanwhile only the last: with its owner away it sends none, and the client may ask again after ten seconds. A chart is of the moment it was asked for: a client that goes on showing it asks again as ten minutes are over |
| `manifest` | `n` (from 0), `text` (1 to 1,024 UTF-16 units), `last` | A piece of the manifest that was wanted (`want`), cut between two characters. The pieces joined as they are, 8,192 bytes at most, are the bytes its digest is of |
| `say` | `id` (the client's own count on this connection), `text` (1 to 512 bytes of UTF-8, no control character), and `lang` (`en`, `bg`) if it is known | A person's words, typed or chosen, not heard (`text`) |
| `wake` | `turn`, `ageMs` | It heard the wake word itself; the turn's sound follows, tagged `turn`. **Later** |
| `turn` | `turn`, `event` (`end`) | The turn it was streaming has ended. **Later** |
| `sub` | `client`, `line` | A gateway carrying a line of one of its serial clients, as it is, without its newline |
| `line` | `id`, `text` (1 byte to 64 KiB, no newline) | A line from the screen or controller its `display` or `motion` names, as it is. |

After its last `cap` a client sends nothing but `pong` until `welcome`: anything else is `order`, and fatal. The whole opening has 10 seconds; past them the server closes the connection with no `error`.

A `reading` has one of these forms, by the family of its part:

- `air` and `light`: `{"type":"quantity","quantity":"temperatureC","value":21.5}`, where `quantity` is `temperatureC`, `humidityPct`, `illuminanceLux`, `co2Ppm`, `airQualityIndex`, `noiseDb` or `pressureHpa`.
- `presence`: `{"type":"gates","state":"still"}`, where `state` is `none`, `moving`, `still` or `both`.
- `touch`: `{"type":"pad","pressed":true}`, as the pad goes down and as it is let go.
- `presence`, of a radar that places people: `{"type":"targets","targets":[{"xMm":120,"yMm":900,"speedCmS":0}]}`, at most 3 of them, and a frame with none while it sees nobody.
- `range`: `{"type":"range","distanceMm":812,"status":"valid"}`, where `status` is `valid`, `too-close`, `nothing-in-reach` or `bad`; a grid, `{"type":"zones","columns":8,"rows":8,"zones":[…]}`, each zone a `distanceMm` and a `status`, row by row from the top left; or a turn, `{"type":"scan","points":[{"angleDeg":0,"distanceMm":812,"quality":15}]}`, where a `quality` of 0 is a point that did not come back. `distanceMm` is always there: send 0 where nothing came back. A grid has at most 64 `columns` and 64 `rows`, and as many zones as they make. It must fit the line of a serial board (`maxLine`): one of 4 by 4 takes about 660 bytes, and one of 8 by 8 does not fit.
- `floor`: `{"type":"floor","reflectance":0.6}`, from 0 (nothing comes back) to 1.
- `motion`: `{"type":"imu","report":"gravity","ms2":[0,0,9.81]}`, where `report` is `acceleration`, `linear-acceleration` or `gravity`, in m/s² along the part's own axes, z up as the device stands; `{"type":"imu","report":"tap","double":false}`; or `rotation`, `gyroscope` or `stability`, which are taken and not used.

One of these with a field missing or of another kind is `malformed`. A quantity of another name and a reading with a `type` that is not its family's are taken and not used. The door reads movement and edges by the time each reading was made, so send its `ageMs` as it is; it wants them as often as `rateHz` says. A reading or a press of a part the client did not declare is dropped unanswered.

### 2.2 From the server

| Type | Fields | Meaning |
| :--- | :--- | :--- |
| `paired` | `token` | Pairing worked, or the ticket was good: keep this token and send it from now on. Sent once |
| `waiting` | none | To a board that joined with a ticket, or is on a cable whose port a person had looked at (4): a person has not said yet what it is to be. The connection stays open, for as long as that takes, and `welcome` follows on it (3) |
| `asked` | `server` (its id, 16 lower-case hex), `name` (1 to 32 bytes, in the form that 3 gives), and `refused` (`unreachable`: it could not be called back; `full`: too many ask at once; `declined`: a person said no) when it is not taken | To a unit that `asks`: it is shown to whoever may let it in, or why not. The connection is closed after it (3) |
| `refuse` | `id`, `reason` | One capability refused (`class`, `later`, `malformed`, `duplicate`, `room`), before `welcome` |
| `welcome` | `room`, `hub` (1) | The client is taken, with every capability not refused. `room` is the handle of the device it is part of |
| `released` | none | To a unit that is no part of the household any more: it erases what it was given. The connection is closed after it, with `token` (3) |
| `root` | `root` (DER in base64) | To a board that said its `unit`: the root that is to take the place of the one it trusts (3) |
| `error` | `error`, `fatal`, and the line's `seq` on serial | A message refused. `fatal`: the connection is closed after it |
| `ping` | `n` | Every 5 s; `n` counts up from 1 |
| `call` | `id`, `n` (counts up from 1 on each connection), `tool` (one that its manifest declares), `input` (at most 8 named values), `ttlMs` (in ms), `epoch` (of a mover: **later**) | Run this tool, unless `ttlMs` has passed since it came. Answered with `accept` and, once it was taken, `result` (5) |
| `cancel` | `id` (the `call`'s) | Stop it, and say how it ended. One that is over, or was never heard of, is passed over |
| `set` | `id` (one of its manifest's `settings`, or `volume`), `value` (a number, a boolean or one of its values), `n` (goes up with each value chosen at the server, over connections too) | The value wanted for a setting. Answered with `applied` (5) |
| `cue` | `cue` (`idle`, `listening`, `thinking`, `speaking`, `muted`, `asleep`, `error`), `confirm` (whether the confirm light is lit) | What the client's lights show. `confirm` is `true` only on a serial board, while a press of its button would say yes (5). `asleep` is not sent yet: **later** |
| `look` | `camera`, `look` | Send one full still from `camera`, tagged `look` |
| `said` | `id`, `result` (`turn`: a reply follows; `answered`: it was answered at once, and that reply follows; `ignored`; `muted`; `failed`: nobody took it, or too many came: five at once and then one a second from a board, and four under way for a device) | What became of `say` `id` |
| `reply` | `id`, `n` (from 0), `text` (at most 512 bytes of UTF-8, no control character; empty only in the last), `last` | A piece of the reply to `say` `id`, in order. The reply is its pieces joined as they are |
| `clock` | `unix` (seconds since 1970, UTC), `offsetMin` (how far the household's time zone is ahead of UTC now, -720 to 840), and `lang` (`en`, `bg`) where the household speaks one of them | To a client with `clock`: on its `welcome`, every hour, and within a minute of the server's clock being set or the zone's offset changing; another zone or language is told within the hour. The client counts on from it, and shows no time before the first |
| `remind` | `id` (a name), `text` (1 to 80 characters, no control character; longer words end in `…`), `due` (seconds since 1970, UTC) | To a client with `remind`: a reminder is due. The client shows it until it is answered, or, with nobody there, for a while |
| `live` | `numbers`: at most four, the one asked for last at the end, each with `title` (1 to 16 characters), `value` (1 to 12), `change` and `up` (by how much it moved, 1 to 8 characters with no sign, and whether up: both or neither), `state` (`live`; `late`: some minutes behind; `closed`: its market is; `paused`: not read of late) and `at` (when it was so: seconds since 1970, UTC) | To a client with `live`: every number kept in view, in place of those before, as it connects and as any of them changes. None takes them off. A client forgets them as it is welcomed, and shows a `paused` one as old |
| `home` | `n` and `of` (this is piece `n`, from 0, of `of`, at most 16), and what it holds of `rooms` (at most 12), `doors` and `alarms` (at most 16 each), whole ones, in their order, as [`device.home`](IPC.md) has them. The first piece also has `kept`, the kinds of reading that are remembered, each once, where there are any, and `comfortable`, from where to where the `temperature` (5 to 35 °C) and the `humidity` are comfortable in this home, where a person said so; else that is 19 to 24 °C and 30 to 60%. A piece is at most 1024 bytes of UTF-8 | To a client with `home`: what it shows of the home's sensors, in place of all it showed, once the last piece came; as it connects and as anything changes. The pieces of one come one after another, and piece 0 begins another. With nothing in it, nothing is to be shown, and that is what a client is sent as it connects while the server does not know how the home is. A client that lost its connection shows nothing of it as dry, closed or empty after two minutes |
| `spark` | `room` and `reading` (`temperature`, `humidity`, `co2` or `noise`), and `day`: the last 24 hours by the half-hour, 48 numbers, the last of them now. A temperature is in tenths of a degree, the others in whole ones, and `null` is a time that nobody knows of | To a client with `home`, after it: the last day of a reading that is kept, in short, in place of the one before; as it connects, and each ten minutes where it changed. A client lets go of the days of what a later `home` does not have, or no longer keeps |
| `chart` | `id` (the `open`'s), `n` and `of` (this is piece `n`, from 0, of `of`, at most 3), and one part a piece: `day`, 144 numbers by the ten minutes; `past`, the 30 days that are kept, today last, each `[lowest, highest, average]`; `hours`, a usual week by the hour, 168 numbers from Monday's midnight, over the last four weeks. Numbers and `null` as a `spark`'s; a part that is in no piece is one of which nothing is known. A piece is at most 1024 bytes of UTF-8 | To the client that sent `open`: the chart that was asked for. With no part in it, there is none: the reading is not shown there, not remembered, or nothing is known of it yet |
| `page` | `page` (`house`, `rooms`, `air`, `room`, `line`, `span`, `week`, `rank`, `doors`, `alarms` or `who`), and what it is of: `room` and `reading` as the home has them, `ago` (1 to 29) for the day of a `line`, `days` (7 or 30) of a `span` | To a client with `home`, after it: open this page now, since its person just asked for what is on it ([`device.page`](IPC.md)). The client asks for the chart on it as for one that was touched. One that has no such room or reading leaves up what it shows. While an alarm sounds the client keeps up what says so, and opens nothing over it but `alarms`. It comes once, and is not sent again as a client connects |
| `figures` | `figures`: `kind` `bars` with `days` (3 to 30, today the last, `null` where the answer says nothing of that day), or `parts` with `parts` (2 to 8, each a `name` of 1 to 24 characters and a `value`); both have a `title` (1 to 24) and may have a `unit` (1 to 8). Values are in tenths, 0 to 9999999, and not all 0. `private` is true where they are the person's own | To a client with `brief` and `home`: the numbers of the answer that is being said, to draw in place of its short form. It is held back like a private `brief`, and forgotten once it is off the screen |
| `card` | `id` (a name), `card` (`ask`: may this be done?; `careful`: the same, of what cannot be undone; `set`: it was done, and may be undone; `undone`: it was; `app`: it waits in the app, and is not answered here; `gone`: the card `id` names is over), and but for `gone`, `seconds` (how long it is up, 1 to 600), `title` (1 to 80 characters; `ask` and `careful` always have one) and `note` (1 to 30) if there is one | To a client with `card`: what its person is asked, or told was done, in place of any card before. It is sent again, for what is left of its time, as a client connects, so a client forgets the one it has as it is welcomed |
| `want` | `digest` | This manifest has not been seen here: send it. One that is not the client's own is not answered |
| `named` | `handle` (words of lower-case letters and digits, `-` between, 24 at most, a letter first), and `name` and `area` (1 to 40 characters each) if they are known | To a client with `manifest`: what the household calls the device, and where it is, as it connects and after a change |
| `peers` | `n` (from 0, at most 7), `last`, and `handle`, `kind` (what it mainly is, one of `mover`, `speaker`, `screen`, `camera` and `sensor`, if it is any) and `takes` (up to 16 names: what it may be asked, as `read`, `say`, `stop` or a tool of its own) | To a client with `manifest`: one of the [other devices a person let its device reach](DEVICE.md#which-devices-a-device-may-reach), in handle order, each in a message of its own, as it connects and after a change. `n` 0 begins the list anew; with no `handle` there are none any more. What does not fit the line is left out of `takes`. The client keeps them in memory alone, for that connection |
| `brief` | `brief` (one of the forms below), and `private` (`true` when it is something of the person's own) | To a client with `brief`, a few seconds after a spoken reply is written, so perhaps while it is still being said: the one thing of it worth keeping in view. A client holds a private one back until its button is tapped. It clears the last one itself, when the person speaks or after a while |
| `listen` | `on` | A microphone with no wake word of its own: stream, or stop. It may be told to stream again while it does (5) |
| `hush` | none | To a client with `audio.out`: stop what the speaker is playing, now, and drop what it was sent and has not played. What is still to be said may follow at once |
| `stream` | `camera`, `fps` (0 to 30; 0 stops) | Send the small stream at this rate, or stop. **Later** |
| `sub` | `client`, `line` | A line for one of a gateway's serial clients, to be passed on as it is, with a newline after it |
| `line` | `id`, `text` (as above) | A line for the screen or controller `id` names. |
| `closed` | `id` | The far end of `id`'s lines closed: a screen says `hello` again on its next frame, after at least 2 s and longer each time: it may do so five times at once, then once every 2 s, and one that comes sooner is told `closed` again only 2 s later. A board may have two screens open at once, and the server four; a controller stops on its own deadman |

A `brief` has one of these forms, by its `kind`: `number` (`title`?, `value`, `note`?: one figure, time, date or length), `change` (`title`?, `value`, `change`, `up`: a price that moved), `weather` (`value`, `picture`, `note`?; `picture` is `sun`, `moon`, `cloud`, `rain`, `snow`, `storm` or `fog`), `yesno` (`yes`, `note`?), `words` (`text`), `list` (`title`?, 2 to 6 `items`) and `choice` (2 or 3 `items`, what the reply asked the person to choose between). In characters: a `title` is 16 at most, a `value` 12 (6 for the weather), a `change` 8, a `note` 24, a `text` 40, a list's item 22 and a choice's 12. None is empty or holds a control character.

The error codes:

| Code | When |
| :--- | :--- |
| `malformed` | A message that is not one of these, or a frame its capability does not have. Over the network, fatal, a `hello` of class `S`, with a `maxLine`, or with no token, code or ticket. A piece of a manifest that was not asked for, is out of its order, or does not make up its digest. A `sub` from a client with no `gateway` |
| `checksum` | A serial line's checksum is wrong |
| `version` | A link this side does not speak, said of a `hello` before its other fields are judged |
| `token` | The token is unknown, or no longer paired, or its unit was let go, and is told `released` before it (3) |
| `pair` | A wrong or spent code or ticket |
| `unknown` | A message for a capability the client did not declare: a `say` with no `text`, an `answer` to a reminder with no `remind` or to a card with no `card`, a `line` for an `id` that is no `display` or `motion` of its own, an `accept`, a `progress` or a `result` of a call it was not sent, an `open` with no `home`, a `catalog` or an `applied` with no `manifest` |
| `order` | A message out of its place: before `hello`, other than a `cap` while caps are due, or before `welcome` |
| `busy` | The client is already connected, or the server cannot say now whether it is let in: Tavi is restarting, its device has eight boards, as many units wait, or a new root came into force. It keeps its token, its code or its ticket and dials again: a client that restarted comes back before the server sees its last connection gone |

### 2.3 Capabilities

| `cap` | Fields | What it is |
| :--- | :--- | :--- |
| `sensor` | `id`, `family` (`presence`, `range`, `floor`, `motion`, `air`, `light`, `touch`), `rateHz` (above 0, at most 100), and, if it says, where it looks: `bearingDeg`, `pitchDeg` (-180 to 180, else 0), `fieldDeg` (0 to 360) | A sensor part. |
| `input` | `id`, `control` (`button`, `talk`, `mute`) | A button, a button that is held to talk, or a mute switch |
| `cue` | `confirm` (whether it has a light that says a yes is waited for, which is lit on a serial board alone) | Lights that show what the agent is doing |
| `battery` | none | The board runs on a battery of its own and says its level in `health` (6) |
| `camera` | `id`, `width`, `height` (its full still, 16 to 4096), `fps` (the small stream's most, 1 to 30) | A JPEG camera |
| `text` | none | It sends a person's typed words and shows the reply (5) |
| `clock` | none | It shows the time and words of its own, and is told `clock` |
| `remind` | none | It shows a reminder that is due, and its person answers it there |
| `live` | none | It keeps numbers in view, a price, and is told them as they change |
| `home` | none | It has pages for the home's sensors, and is told how those are that a person lets it show; it may ask for the chart of one that is kept (`open`), and is told which page to open when its person asks for one (`page`) |
| `card` | none | It shows a card that asks its person something, or says what was done, and they answer it there |
| `manifest` | `digest` (a SHA-256 in lower-case hex), `bytes` (2 to 8,192) | It has a [manifest](DEVICE-MANIFEST.md): what the device is and does, in its maker's words, in the canonical form `tavi device check-manifest` takes |
| `audio.in` | `id`, `rate` (16000), `echo` (`board`: it cancels its own speaker's echo; `none`) | A microphone, 16 kHz 16-bit mono |
| `audio.out` | `id`, `rate` (16000) | A speaker, 16 kHz 16-bit mono, with room for at least a second of sound (5) |
| `brief` | none | It shows the short form of a spoken reply |
| `wake` | `word` (1 to 32 printable ASCII) | It hears the wake word itself and streams only the turn. Refused `later` today |
| `gateway` | `max` (1 to 8) | It carries the lines of serial clients plugged into it, each under a `client` name of its choosing that stays the same. The door reads each as it reads a cable (4), checksum and all, so that a line cannot change unseen on the way. A line for one more than `max` is refused `malformed` |
| `display` | `id` | A screen that speaks [the screen protocol](DEVICE.md#a-screen) itself, its frames carried by `line`, as over a [WebSocket](DEVICE.md#a-screen-on-the-network). Its `hello` with no token makes it [its own device's screen](DEVICE.md#a-screen-a-board-carries), once the board's manifest was approved with one; with a code, and then its token, it is [paired](DEVICE.md#a-screen-on-the-network) with the owner by itself |
| `motion` | `id` | A [motion controller](DEVICE.md#moving), its lines carried by `line`. It is the owner's only once a person has [checked it](DEVICE.md#a-controller-a-board-carries) through the door, and names a deadman of 500 ms or less |

A client names each `id` once. A capability a client has at most one of (`wake`, `cue`, `gateway`, `battery`, `text`, `clock`, `brief`, `remind`, `live`, `card`, `home`, `manifest`) is named by its `cap`. A `cap` too malformed to read is named by its slot, as `cap-2`, and refused `malformed`; the rest of the client is still taken.

The boards of one device name each camera, sensor part, button, microphone and speaker once among them: a second board's with an `id` the device has is refused (`room`), as is a fifth camera. Each board has its own mute switch.

Send `manifest` last, so that a server from before it, which refuses it as malformed, takes the rest with every slot where it was. A serial board says its digest alone: the text does not fit its lines, so a person hands it over ([`tavi device describe`](DEVICE.md#a-board-on-a-cable)). A `want` it is sent can be passed over.

A `reading` is for what no family of parts reads: a weight, soil moisture, the level of a tank. It is known by the id and the unit that the client's manifest gives it, needs no `cap` of its own, and counts once a person approved that manifest. It may be sent again and again, or only as it changes: the newest of each is always passed on, if a little later. No more than 32 ids of a client are heard.

A sensor part sends raw readings, never conclusions: that somebody arrived or left is worked out on the server, so a board that cannot afford to never has to.

## 3. Over the network (classes W and L)

The client dials `wss://<server>:<port>/link`, on port 9443 unless the household chose another; no client opens a port for this. What it is given at setup, over a cable or however its maker chose, is the household's root certificate (`tavi door root`). It keeps that as its only authority, but while it is being replaced (below), and links no public ones. The certificate the door shows is signed by it, may be another each time, and has the one name `tavi-door`. The client checks that name and not the address it dialled, which a home's network can change. A client shown anything else does not connect.

The door speaks TLS 1.2 and later, with a P-256 certificate. It answers a request over 4,096 bytes, or one with an `Origin` header (some WebSocket libraries send one of their own accord: leave it out), by closing the connection, and closes one that sends a message longer than a picture and its header.

**Pairing.** `tavi device pair <device>` prints a six-digit code, good for ten minutes and for one connection. The client sends it as `pair` in its `hello`. The server answers `paired` with a token of 32 random bytes in hex and keeps only its SHA-256 digest; the client keeps the token and sends it as `token` from then on. Five wrong codes in a row void every code given out. A token the server does not know is refused (`token`, fatal): the client forgets it, says so, and stops until it is paired again with a new code. It never dials with a refused token again.

**Joining with a ticket.** A board that has an id of its own is a **unit**: 128 bits made at random at its first start, in hex, and never an address or a serial number. Whoever sets it up proves that they hold it and hands it a ticket ([JOIN.md](JOIN.md), `JoinTicket` in [`device-messages.schema.json`](schemas/device-messages.schema.json)): the household's root (`root`, DER in base64), the id its server is looked up by (`server`), where that was just now (`hint`), the name to say in `hello` (`client`), and a `token` that is good once, for ten minutes. The unit dials and sends that token as `ticket`, with its `unit`. `kind` is `bench` for one a person built and `sealed` for one that takes only its maker's images; `store` says whether what it keeps is `open` to whoever holds it.

The server answers `paired`, with the token that lasts, and `waiting`. The unit is part of nothing yet: a person sees it, with what its manifest says it is, and makes it a device, or a board of one they have. Until then it stays connected, answers each `ping`, sends its manifest when that is wanted, or `leaving` when it is reset, and nothing else: any other message or frame is `order`, `health` too, one that cannot be read is `malformed`, and both are fatal. Then `welcome` comes on the same connection, with a `refuse` before it for each capability that is not taken. A unit that drops meanwhile dials with its token and waits again. One that is turned away is told `released`. `tavi device join` and Settings → **Hardware** hand a unit its ticket ([JOIN.md](JOIN.md)), and `tavi device ticket` prints one for another program that does.

**Finding the server.** While it listens on a home network, the door announces itself there with DNS-SD over multicast DNS: the service `_tavi-door._tcp`, with the server's id for its name, and for its host's (`<id>.local`), at the door's port. Beside that it says the few words below, so whoever looks learns that a door is here, and of whose no more than the household chose to say. A unit whose server is not where it last was asks for `<id>._tavi-door._tcp.local` and dials what it is told. It checks the certificate there as anywhere: an announcement proves nothing. Some networks carry no multicast, so it tries the last address it knew too, and goes on trying both.

**Picking a server on the device.** A unit with no home and a screen can list the servers near it: every `_tavi-door._tcp` that answers. For that a door says a few words beside its service, as DNS-SD's TXT record. Tavi's says all three: the name is the one below made of its id until a person chooses another, with `tavi door name`. **Later**: no board lists them yet.

| Key | Says |
| :--- | :--- |
| `txtvers` | `1`, first. A record that says another, or none, is read as if it were not there |
| `n` | The server's name, 1 to 32 bytes of UTF-8 |
| `j` | `1`: it takes a unit that `asks`. Anything else, or no `j`: it does not |

As DNS-SD has it, a key is the same in capitals, the first of two counts, and one that is not known is passed over. A name is one line, begins and ends with no space, and holds nothing that cannot be seen or that turns the words around: no U+0000–001F, 007F–009F, 00AD, 061C, 180E, 200B–200F, 2028–202E, 2060–206F, FEFF, FFF9–FFFB or E0000–E007F. A server with no such name, and one with no record, is shown as `Tavi` and the first four signs of its id in capitals, such as `Tavi 4F2A`; the same four tell two of one name apart. Everybody on the network can read the name, and anybody can say it: it helps a person to pick, and proves nothing. A unit that has a home looks its server up by its id and does not read these words. [`vectors/door-record.json`](schemas/vectors/door-record.json) holds records and what each is shown as.

**Asking to be added.** The unit dials the server its person picked and says `asks` in place of `hello`, on a connection whose certificate it cannot check yet. It keeps that certificate for later, and says nothing secret: its id is random, and it answers `who` to anyone. The server calls it back, at the address the question came from and the `port` it named and nowhere else, and only on the home's network. It asks it who it is ([JOIN.md](JOIN.md)), and answers `asked`: `unreachable` when nobody answers there within 5 seconds, or another unit or one that has a home does. `busy` says that nothing could be asked, and the unit tries again; so both know that the way back works before a person types anything. Then the connection is closed. The unit asks again every 30 seconds while its code is on the screen, and the server forgets one it has not heard from for 75. Four can be asking at once, and two from one address: one more is `full`. One that a person turned away is `declined` for ten minutes.

Whatever else comes, the unit shows its code all the same, with where to type it, since a person can still add it from the server's side: an `error` (a server from before `asks` says `malformed`, or `order`), a connection closed with no answer, or a server whose record has no `j`. To the server `asks` is a wish and no more: only the code proves which unit it is, and only a person lets it in.

**A new root.** The household can replace its root without setting up each unit again. After `welcome`, or whenever that is under way, a unit is sent `root`. It keeps that certificate beside the one it has, trusts a door under either from then on, and answers `trusts` with the certificate's digest. It is sent the same one again each time it connects, until the new one is in force, and answers again. When the new one comes into force the server ends the connection with `busy`, and the unit dials again. Once it has connected to a door under the new one it forgets the old, so it never holds more than two. A board that never says its `unit` in `hello` is sent none, and has to be set up again.

**Leaving.** A unit that is removed, turned away, or whose place a person gives to another is let go at once: its token is worth nothing from then on. It is sent `released`, and then `token` as the connection closes: on the connection it has, or in answer to its next `hello`, whatever day that is. It erases everything the household gave it (the network and its password, the root, the server's id, the token, its name) and is new again, with the id and the setup code it was made with. Only a server that the unit's own root vouches for can say `released`, so nobody else on the network can make a unit forget its home. The server remembers the last 256 it let go, and every one whose board is still listed; one from before those is told `token` alone, and so is a client that never said its `unit`.

A unit that is reset, by a long hold of its button say, sends `leaving` when it is connected, waits up to two seconds for `released`, and erases the same whether or not that comes. The server marks its board as gone. A unit that could not say so is marked when it joins again, with a new ticket and the `unit` it always had. Either way the household keeps the device, its chat and what was approved until a person removes it, and the unit that comes back is offered its old place.

**Binary frames** carry pictures and sound, each with a 16-byte header, little-endian:

| Bytes | Field | |
| :--- | :--- | :--- |
| 0 | `version` | 1 |
| 1 | `channel` | 1 a still, 2 the small stream, 3 sound in (to the server), 4 sound out (to the client) |
| 2 | `slot` | Which capability, by its place among the client's `cap` messages, from 0 |
| 3 | `flags` | Bit 0: in sound to the server, the last frame of a turn; in sound to the client, the last before a silence. The rest are 0 |
| 4–7 | `tick` | The sender's count of frames on this channel and slot, wrapping |
| 8–11 | `ageMs` | How long ago it was taken, by the sender's own monotonic clock |
| 12–15 | `ref` | A still's `look`, a turn's number for sound, else 0 |

A still or a stream's frame is a JPEG (it starts `FF D8`), at most 512 KiB; one older than 2 s when it arrives is dropped. Answer a `look` within 1.5 s. Sound is 16 kHz 16-bit mono PCM, an even number of bytes, at most a second (32,000 bytes) a frame. A frame on a channel its slot's capability does not have is refused (`malformed`).

**Time.** No client needs the time of day. Every age is from the client's own monotonic clock.

## 4. On a serial line (class S)

The door reads a board plugged into its own computer, on macOS and Linux, once a person said which port it is on, or had it look at that port ([`tavi device plug`](DEVICE.md#a-board-on-a-cable)). On Windows it does not. Each message is one line, `<version> <seq> <type> <fields>*<crc>` and a newline, with the CRC-16/CCITT-FALSE of the UTF-8 bytes before the `*` as four upper-case hex digits. It is the framing of the [motion controller's line](DEVICE.md#moving) with the link's own types and a version of its own, 1. Neither side can take one for the other: the link's `hello` names itself (`link`), which a controller's never does.

- Each side numbers its lines from 1, to 4294967295 at most. An `error` names the `seq` of the line it refuses where that line had one in that range.
- `maxLine` (128 to 1024, else 512) bounds the lines both ways, the newline left out. A longer line is dropped whole, to its newline, unanswered, so a small board parses into a fixed buffer with no heap. Only a `hello` is read whatever its length, up to 1024: another sketch may be on the board since. The server never writes a client a line longer than its `maxLine`.
- 115200 baud, unless the server is told another.
- Before a client's `hello`, a line the server cannot read (a board that resets as its port opens says its bootloader's bytes first) is answered with an `error` that is not fatal, and the `hello` is still waited for. Lines that cannot be read are answered five at once and then one a second; the rest are dropped, so a port that echoes does not keep the server answering itself.
- No pairing: a cable is its own proof. A board is known by its port, so the name in its `hello` decides nothing, and a sketch needs none of its own.
- A board nobody has said yet what it is to be is answered `waiting`, and `welcome` once a person let it in, on the open line. Until then what it sends of itself is dropped and no error comes back: a small sketch may go on as if it were in, and need not know `waiting`.
- A port that is not there, or whose board was unplugged, is opened again every 2 seconds.
- A `hello` that comes again is a board that started again, and begins the conversation anew. After an `error` that is fatal the door does not close the port: it waits there for the next `hello`.

## 5. Rules

- **A press over the network approves nothing.** Whoever is on the network could press it. Such a press is an ordinary press: it may ask the question the household gave that button ([Buttons](DEVICE.md#what-a-named-device-senses)), stop a reply, and be reported.
- **A board approves only what it is asked on a card.** What waits is shown whole on the board's screen (`card`), and `answer` names that card by its `id`. A card that can be answered goes only to a device its person let approve ([`tavi device approvals`](DEVICE.md#approving-on-a-named-devices-screen)), only for the kinds of call Tavi marks as fit for it, and its answer is taken once, while it is up. Anything else is an `app` card. An answer is never kept for a server that is away: with it gone, the card is taken off.
- **A button on a cable may say yes.** It is one that the board's approved [manifest](DEVICE-MANIFEST.md) marks `approves`, on a board plugged into the server's own computer. It answers the `ask` card that was up on the device's screens when it was pressed, for at least 0.3 s by then, never a `careful` one, and only on a device its person let approve. While it may, the board's `cue` has `confirm: true`; at any other time it is an ordinary button. It has no way to say no.
- **A stray press never allows what cannot be undone.** A board with two buttons moves between the answers with one and confirms with the other, starting on yes for an `ask` and on no for a `careful`. A card takes no press in its first 0.3 s on the screen.
- **Typed words are trusted as speech in the room is, and no further.** A `say` can ask, and stop a reply; it never approves, and is refused while the device is muted. The reply goes as text to the client that asked and to no other. When its turn waits for an approval, the reply says what for. A client that drops is sent no more of its replies: with no `said` before the drop it cannot tell whether its words were taken, and saying them again may ask twice. Words nobody was there to take are `failed` at once, never kept to be answered later.
- **A button may ask a question of its own.** Its words are the household's and stay on the server: the board only says it was pressed and let go. The question is asked on `release`, by its `heldMs`, so a button that sends no `release` asks nothing. `said` and `reply` come back to a client with `text`, under an `id` from 2147483648 up, which no client counts to, as they do for words that were spoken.
- **A device is what its person approved.** A board's readings, presses, battery and pictures are used only as far as the manifest an admin approved for it declares them ([What a device says it is](DEVICE.md#what-a-device-says-it-is)). Until then they are refused, while typed and spoken words need only the pairing. A mute switch is always taken.
- **A call is run once, or not at all.** A board runs a `call` only if its `n` is above the last it took since its `welcome`, and only within its `ttlMs`. It judges what it was given itself, and refuses what it cannot do: the server checked it against the approved manifest, but the board knows its own state. A person at the board, its own limits and its own deadman come before any call, and end one that is under way (`interrupted`, `limit`). The server waits 2 s for `accept`, and for `result` as long as the tool's `exec.maxMs` says (else as its manifest's `limits.callMs` does, else 30 s) and 2 s more; then it sends `cancel`. It sends that too for whatever is under way once whoever asked is gone: the person who stopped the turn, or the server itself behind the door. A board that says `busy` is not asked again by itself. What was under way as a connection ended is not told on the next one: the server counts it as unknown. How far a call is (`progress`) is passed on once a second at most, and what the board's lists hold (`catalog`) eight times at once and then every 5 s, the newest of it.
- **A setting converges.** Nothing is lost while a board is away: the server keeps the value it wants last, and sends it (`set`) after `welcome`, once and not one for each change. A board keeps every setting over a restart, with the `n` it last took and whether the setting was changed at the board since. It takes a `set` whose `n` is above the one it kept, and any `set` of a setting that nobody changed at the board; else it answers `local` with what is in force and its own `n`, and the server wants that value from then on, or asks again with a higher `n` where a person pinned theirs. A board whose firmware names a manifest that is not the approved one is sent none of what was wanted before. After `welcome` it says one `applied` for each setting it has. It judges each value itself: one past its own limit is taken as the nearest it allows (`clamped`), one that it cannot take is `refused` with why, and one that needs a restart is `pending`, with the value still in force. A speaker whose manifest says its `volume` takes `set` for `volume` within that range, whether or not it lists it. What it does to stay safe and what turns a microphone or a camera on are never sent, and a board refuses them (`level`). Changes made at the board are told 24 at once and then two a second, the newest of each.
- **A light whenever a camera or microphone is live**, wired to the part's power where the board allows, else driven by its firmware.
- **Sound leaves a board only for a turn a person began.** With `on: true` a microphone streams, and with `on: false` it stops; between turns it sends nothing, and what it sends then is dropped. A turn begins with the `press` of an input whose `control` is `talk`, on any board of the device, and is listened to with that board's own microphone, else with the first the device has. It ends 120 ms of sound after the `release`, sooner at a frame marked as the last, 180 ms after it if neither has come, and 38 s after the press at the latest. One turn of a device goes on at a time: a press on another button meanwhile begins none. A `release` with a `heldMs` under 300 was a tap, at which nothing was said. The same button pressed again before it has ended goes on with the same turn, and `listen` is sent again. Send sound as it is heard: what comes more than 2 s ahead of the clock is dropped.
- **Sound is sent a little ahead of what is heard.** The door sends a speaker frames of 20 ms, at most 300 ms of them ahead of what it should have played by then, and not to the millisecond: a timer on the server may run late. Play a frame as it comes, keep what is ahead in a buffer of a second or more, and play silence when that is empty: more may follow without a new beginning. The frame marked as the last is silence, and nothing follows it until something else is said. Every speaker of a device is sent the same. `hush` empties the buffer at once; what comes after it is new.
- **A press stops what is said.** Any press on any board of the device does, but of a mute switch or of a button that says yes to a card, and the server is told how much of the reply was heard. A press that stops a timer or a reminder begins and asks nothing; a reply that sounds just then ends with it. Words that were typed are answered in text alone.
- **Echo is cancelled where the speaker's clock is.** A device's microphone and speaker are either on one client that cancels its own echo (`echo: board`), or it does not listen while it speaks. At the door nothing listens while it speaks, whatever `echo` says: a microphone streams only while a button is held, and the press that began that has stopped the reply.
- **Presence, count and wave; never identity.** Nothing in the link carries who someone is.
- **Nothing heard or seen is written to disk** by a client: it stores its token and the household's root, and no sound, picture or words.

## 6. Health

Every client that was welcomed sends `health` every 10 s with what it has; the server sends `ping` every 5 s. A client silent for 30 s, or whose connection closes, has dropped, and each of its capabilities does what it does when its hardware goes away: a camera is a closed shutter, a sensor part is silent, an input is unplugged. `tavi device show` and Settings → Hardware show each board and its health.

A board that declared `battery` has its level reported as a reading too, once its manifest is approved. A level in any board's `health` is shown with the rest of it.

## 7. Checking a client

`tavi device check-link` ([CLI](CLI.md#tavi-device)) holds a client to this document. It stands where the door stands, by the door's own code, lets the client in (another board that dials meanwhile is not counted), uses each capability it declared, and judges each against a bar:

| Row | Passes when |
| --- | --- |
| `certificate` (network) | The client goes no further with a server that shows a certificate not under the root it was given |
| `pair`, `join` (network) | It is let in with its code, or with its ticket |
| `hello` (serial) | It says who it is |
| `round trip` | The middle one of five `ping`s is answered within 500 ms |
| `still <camera>` | A still comes within 1.5 s of its `look`, and is at most 2 s old |
| `stream <camera>` | Over 5 s the small stream runs within 30% of the rate asked for |
| `sensor <part>` | A reading of its family comes within three of its periods, and 2 s at least; of a `touch` part, once a person touches it, or if it says one by itself when nobody is asked |
| `reading <id>` | Each reading of its manifest that is none of Tavi's own quantities comes within its `everyS.max`, and 2 s at least, with 3 s to spare; one that may take over a minute is skipped. One sent under an id its manifest does not have fails, as do more than 32 of them, and a reading of one of Tavi's quantities in a unit that is not that quantity's |
| `input <id>` | A person's press is here within 250 ms |
| `sound <mic>` | Listened to for a minute, it is heard within 2 s and to the end, at most 1% of its frames are lost, its clock runs within 2000 millionths of the server's, and it is silent a second after it is told to stop |
| `speaker <id>`, `cue`, `clock`, `brief`, `live`, `home` | A person hears or sees what it was sent, and that the numbers and the home go again. The speaker plays a second of a tone, in frames of 20 ms at most 300 ms ahead |
| `text` | A person's `say` comes, and they see the reply |
| `remind`, `card` | A person's answer to it comes back by its `id`; the card's is yes |
| `manifest` | It comes whole, is the one its digest names, and a server takes it; skipped on serial, where only the digest is said |
| `calls` | Of a client whose manifest declares tools: a call of a tool it does not have is refused as `unknown`, within 3 s. None of its own is run |
| `settings` | Of a client whose manifest declares settings: it says what each has (`applied`) within 3 s of its manifest, and refuses a `set` of one that it does not have as `unknown`. None of its own is changed |
| `gateway` | A line of a client it carries comes; skipped with nothing plugged in |
| `wake` | Always skipped: the door refuses it with `later`, and listens to that client's microphone as to any other |
| `display`, `motion` | Always skipped: a screen is [approved or paired](DEVICE.md#a-screen-a-board-carries) and a controller [checked](DEVICE.md#a-controller-a-board-carries) at the door |
| `health`, `battery` | Two `health` come at most 12 s apart; one gives the level, of a board with a battery |
| `messages` | All it sent could be read |
| `maxLine` (serial) | A `ping` in a line longer than its `maxLine` is not answered, and the next one is |
| `reconnection` (network) | Its connection closed, it comes back with its token |
| `token refused` (network) | Its token refused, it does not dial again for 70 s. A unit is told `released` before that, and is new again |

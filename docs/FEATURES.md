# What Tavi does

Everything Tavi can do today, in one list. The [README](../README.md) has the
short version, and each part links to its own guide.

## Every day

- **Chat where you are.** A terminal UI (`tavi chat`), a web canvas
  (`tavi ui`), one-shot commands for scripts (`tavi run`), and Telegram, Gmail,
  Mailgun email and Discord for when you are away from your desk.
- **Work with your files and code.** Each chat has its own folder, or attaches
  one of yours. Tavi edits files with a diff you approve and runs builds and
  tests in a sandbox. The list beside the chat keeps your own chats, people, shared chats, devices and
  what runs by itself apart, and puts what needs you on top. A device there shows what it can do, what it
  measures and its firmware. A menu on each row renames, pins, shares,
  archives or starts it afresh. Give a chat a name, an icon and a purpose, and Tavi keeps to it there.
  A chat you are done with is archived, or deleted for good with its files and what it
  taught ([Web UI](WEB-UI.md#deleting-a-chat)), there or with `tavi tasks delete`.
- **Use the web.** Search, fetch pages, or drive a real browser, by sight where
  a page needs it (a screenshot only when an action changed the page;
  `browser.visionMarks` chooses whether it carries ref badges). When a site
  needs a sign-in or a CAPTCHA, you take over the page and hand it back.
- **Read documents, photos, video and voice.** PDFs, scanned pages (English, and Bulgarian in a `bg` workspace) and forms;
  video frames, transcripts and movement, and voice messages you send from a
  channel or attach in the web chat, all processed locally; and the photos you attach or send from a
  channel, which the chat's model looks at (the web chat shrinks a phone's photo before it is uploaded, and its camera button takes one). A device's camera and your Mac's screen can read text and codes too, locally.
- **Read text aloud.** A chat reads a text, or a text or Markdown file of its folder, into a WAV file with
  `audio.speak`: English and Bulgarian, with voices that run on your computer (the speech add-on, espeak-ng and
  `tavi setup speech --voices`; macOS and Linux). The web chat plays the clip on the call's card.
- **Connect your apps.** Google Calendar and Gmail, Todoist, Linear, Notion and
  any [MCP](MCP.md) server, each with tools you review before a chat can
  use them. Settings → Apps has them beside your channels, each with a page of its own ([Apps](APPS.md)).
- **At home, on every device** ([the guide](FAMILY-HUB.md)). `tavi hub on` opens the web canvas to the
  computers, phones and tablets of your home network, where you sign in with a
  name and a password ([CLI](CLI.md#tavi-hub)), and `tavi hub tailscale on` adds an HTTPS address that works away from home and lets a phone keep Tavi on its home screen and use its microphone and camera (or put [a reverse proxy of your own](CLI.md#behind-a-reverse-proxy) in front). Add another device by scanning a QR code, see your devices, and sign one
  out from another. Settings → Access shows where Tavi can be opened from, and turns Tailscale on. Settings → People invites each person of the home with a link or
  a QR code ([Web UI](WEB-UI.md#people)), and they choose their own password,
  name, language and time zone. Somebody you allowed on a messaging channel can be invited too, and keeps the chats and memory they have. Share a chat with some of them or with everyone ([Web UI](WEB-UI.md#sharing-a-chat)): each message carries its sender's name, and nobody's private memory is used there. Everyone approves what their own chats ask, and what somebody you take out left is erased after 30 days. It is off until you turn it on, at setup or later. `tavi service unit --ui` keeps
  the page up after a restart of the computer ([OPERATIONS](OPERATIONS.md#running-the-owner)). `tavi door on` opens a listener for the home's own small boards and sensors ([how to put some around your home](use-cases/run-and-maintain/put-small-devices-around-your-home.md)), and `tavi device pair` lets one in with a code; a board with an id of its own is found on your network, or on a cable, and joined with the setup code on its label, then waits until you say what it is to be (Settings → Home devices, or `tavi device join`, `waiting` and `accept`, [DEVICE](DEVICE.md#a-unit-that-joins-with-a-ticket)), can be given another network, or a new code for a lost label, over a cable, is told to erase what your home gave it when you remove it, gets its old place back when it joins again after a reset, finds Tavi again when its address changes, and takes a new certificate with no new set-up (`tavi door renew`), while one without Wi-Fi, such as an Arduino Uno, is plugged into the computer itself on macOS or Linux, says who it is once you have Tavi look at its port, and waits for you too (Settings → Home devices, or `tavi device plug`, [DEVICE](DEVICE.md#a-board-on-a-cable)); a board on your network can carry the lines of others plugged into it ([DEVICE](DEVICE.md#a-board-plugged-into-another-board)), the frames of a paired screen ([DEVICE](DEVICE.md#a-screen-a-board-carries)), and the lines of a motion controller once it passed your check (`tavi device check-controller`, [DEVICE](DEVICE.md#a-controller-a-board-carries)); what a board says it is waits for you to approve it (Settings → Home devices, or `tavi device show` and `approve`), and then its own chat is told what it is and it may report the air and light, whatever else it measures (soil moisture, a weight), whether somebody is there, its buttons and its battery: Home answers "How warm is it?" with what the device last measured, so does any other chat of yours, or another device's, that you let read it (Settings → Home devices, or `tavi device permit`, [DEVICE](DEVICE.md#which-chats-may-read-a-device)), and each can have a device say something aloud where it stands, show a few words on its screen, look through its camera or do what it can of itself, once you said yes ([DEVICE](DEVICE.md#having-a-device-say-show-look-or-do-something)), its head is pointed by name once that was said there, its arm moved only while somebody is there, and anybody there stops it ([DEVICE](DEVICE.md#having-a-device-move)), how loud or bright one is you say in a chat, on its page or with `tavi device setting`, and one that was asleep has it once it wakes ([DEVICE](DEVICE.md#what-a-device-is-set-to)), and the heartbeat says when one goes quiet or its battery is nearly empty ([DEVICE](DEVICE.md#what-a-named-device-senses)); words typed on a board that has keys go to its device's chat, and the reply comes back to that board as text; one with a small screen shows the time, your reminders and what waits for your yes ([DEVICE](DEVICE.md#words-typed-on-a-board)); ask a board with a camera what it sees, and it takes one picture for a local model to look at ([DEVICE](DEVICE.md#what-a-named-device-sees)); hold the button of a board with a microphone and say it, in English or Bulgarian, once speech is set up on Tavi's computer (`tavi setup speech`), and it is heard there and nowhere else ([DEVICE](DEVICE.md#talking-to-a-board)); one with a speaker says the reply aloud, until you press a button, and rings your timers ([DEVICE](DEVICE.md#what-a-board-says-aloud)); each device has one chat for good, which starts fresh after a quiet spell and keeps what was said ([DEVICE](DEVICE.md#devices-by-name)), and can have a language, a voice and tools of its own (`tavi device speech`, [DEVICE](DEVICE.md#how-it-speaks)).
- **Let your chats write to each other.** Give a chat a short name, and another of yours can
  leave it a message, or ask it something and quote its answer: you are asked first, unless you let that chat do it ([CLI](CLI.md#tavi-chats)). A device in another room
  can be asked too, and says its answer aloud there ([Device](DEVICE.md#a-devices-chat-and-the-others)). In a home where several people have accounts it
  answers as the household, from nobody's own memory, reminders or private accounts, unless you give it to one person ([Device](DEVICE.md#in-a-household)). Its buttons and sensors can stop or start something at another with no agent asked, by rules that you make or that its maker suggests ([Device](DEVICE.md#what-a-device-sets-off-by-itself)).
- **Work without you.** Reminders, schedules, multi-agent research routines
  that publish cited reports, and a heartbeat that checks on things and tells
  you only what needs you.
- **Remember, with your say.** Tavi proposes memories and skills; nothing is
  kept until you approve it, and every answer can show what it drew on.
- **Start from an idea.** 65 ready-to-run everyday templates across 19 areas,
  from meal plans to job searches.
- **Languages.** English or Bulgarian: the canvas, the terminal, chat apps, the
  agent's replies and plugins follow the language you choose, and in a household
  each person may choose their own ([LANGUAGES](LANGUAGES.md), [Use Tavi in Bulgarian](use-cases/run-and-maintain/use-tavi-in-bulgarian.md)).

The [how-to guides](use-cases/README.md) show each of these one task at a
time, with the real screens.

## On a small device

On a 2–4 GB board or mini-PC, `tavi serve --low-memory`
runs SQLite in-process with a small cache, a chat on a local model
has a short tool list that a 16K context holds, `tavi serve --profile device`
suits a board that speaks its replies (it answers under the voice prompt), `tavi service unit --model-server llama`
keeps the board's `llama-server` (or Ollama) running and started before the owner (run as a normal user,
`tavi service unit` renders a `systemctl --user` unit that runs as you; `--scope system --user <name>` for a
system one), and Tavi also runs under Bun. [Run Tavi on a small device](use-cases/run-and-maintain/low-memory-devices.md)
walks through it.

## As something you talk to

A small board with a microphone and a speaker becomes
something you talk to, on its own local model: a sidecar program hears and
speaks (not shipped with Tavi yet), and the owner answers a spoken turn a
sentence at a time while the model still writes (short commands such as "look
left", "volume to six" or "pause the sensors" it reads itself, with no model), stops when you talk over it
(a "mm-hm" only pauses it, and the model remembers only what you heard), and
takes a spoken "yes" only for what a voice may approve, with a confirm button
for the rest. It answers in the language you speak, English or Bulgarian, says
a short filler such as "One moment." while a slow tool runs, says so when a
turn fails or it did not catch what you said, and stays muted across a
restart. Turning on `voice.shortFirstChunk`, and for English
`voice.speculativePrefill`, with `tavi config set` makes it start speaking
sooner; `voice.moodTag` lets the reply's own mood show on its face, and
`voice.ignoreDirections` (such as `130..160:tv`) keeps it from acting on the
television's words, with a microphone array that says where speech came from;
of two devices that hear you, the first to bring your words answers;
say "I wasn't talking to you" when it answers the television, and it proposes
that sector for you to approve.
`voice.hints` (such as `Zlatina~Slatina`) and approved `voice.hint.*` memories
tell its recogniser the names to expect; a hint that reads as an instruction is refused.
`tavi device simulate` tries the whole conversation with no hardware
(`--script` adds timing, talking over it, and sensor readings with their
details, such as `{"sensor": "audio.direction", "data": {"azimuthDeg": 45}}`), and `tavi device ui` opens its
web UI for setup and approvals, over SSH or on the local network. When the board
runs hot or short of memory, the owner asks its sidecar to ease off (`device.qos`,
which the simulator prints). A screen beside it shows the agent's face, the
captions and the approval it was asked, answered with a touch (`tavi device
simulate --display panel` tries one); an approval left unanswered never blocks the
next thing you say, which moves past it; a tablet on your network can show its face too, at `/display/` on the canvas's
address, paired once with `tavi display pair`, and a plugin can drive a screen that cannot draw, such as an e-ink frame. The agent can show a short message on a screen, or ask a question you answer with a tap or a word. [Talk to Tavi on a small device](use-cases/run-and-maintain/talk-on-a-small-device.md)
walks through it, and [DEVICE.md](DEVICE.md) covers the rest. With a
camera, it can look when you ask what it sees (on a local vision model it takes the
picture before the model is asked, so the model is asked once, and sizes the picture to
what `tavi models bench --vision` measured your board reads within `camera.glanceBudgetMs`; `tavi setup vision` names a small, permissively licensed vision model for the board's memory and prints how to fetch, check and serve it as a connection of its own bound to the `vision` role (on a 2 or 4 GB board the default too, which Home looks with), which also describes pictures for a chat whose model reads none; ask for a closer look,
or at one side of what it sees, and it asks the camera for that; its detector's objects ride along, and "is anyone there?" or "is the door open?" it answers from its sensors with no model) and greet whoever comes in
(never in its quiet hours, `sensor.quietHours`, which follow your heartbeat's
hours or default to 22:00–08:00), chime and say so when a smoke alarm or the
doorbell goes, and, with `sensor.decide on`, hold the doorbell until you are
off a call (`tavi device status --decisions` says what it decided and why);
what you stop it saying it waits longer to say again, and with `sensor.learn
on` it learns when you want it (`tavi sensor review` shows what it learned);
a board with a ranger, an IMU, a radar or a battery gauge reports them too (how far the
nearest thing is, a drop ahead, how it leans, a tap, which `sensor.onTap` can answer, a
fall, where a radar places people, its own battery);
Home hears in one line what its sensors measure, and the heartbeat keeps
what can wait until you are back (on your own computer too, from its idle time,
a call or Do Not Disturb with `sensor.os`, or from a Shortcut with `tavi sensor
report os.focus on`: [Let Tavi know when you are busy](use-cases/run-and-maintain/let-tavi-know-when-you-are-busy.md)),
a board of your own that watches a door, a leak, smoke, carbon monoxide or whether somebody is in tells
the home so, each with the room and the name you give it, and one that is not heard is never called closed or quiet
(it is no certified alarm: keep a detector that sounds by itself),
and the lights and plugs of any maker that speak Matter are switched by the rooms and names of your home,
with a plain sentence and no model asked, from a chat, a page, the phone or a device's touch screen:
[Add your lights and plugs](use-cases/get-started/add-your-lights.md). Those that measure say what the home
uses, and the heartbeat can tell you what was left on: [See what your plugs use](use-cases/run-and-maintain/see-what-your-plugs-use.md).
On the web page, an answer about a light, a plug or a reading has it under the answer as it is now, to press or move
there, and an answer about how a reading was earlier has its last 24 hours drawn under it
([HOME.md](HOME.md#what-tavi-can-change)).
Home Assistant's lights, plugs, meters and sensors come into the home by one sign-in on its own page,
`tavi home connect` (or what Zigbee2MQTT's broker says with no Home Assistant, `tavi home broker`):
[Connect Home Assistant](use-cases/run-and-maintain/connect-home-assistant.md).
List a Home Assistant camera by name (`tavi camera add home-assistant --entity camera.front_door
--name "front door"`) and Tavi can look through it when you ask, on a local vision model.
Its pictures go only to a model on a local connection:
[Give Tavi a camera](use-cases/run-and-maintain/give-tavi-a-camera.md). With motors and a small controller board,
it turns, drives and points its camera when you ask: each move waits for its
button, and "stop" stops everything at once without the model, as does
lifting the device. A version 3 controller's head also moves a little on its
own, a nod as you finish speaking, a look toward your voice and a sway with
Tavi's own as it speaks, inside a small envelope (`expressive`, on by default); with `tavi config set motion.reflexes
faceVoice,stopOnPickup,expressive` it turns fully toward whoever speaks:
[Let Tavi move](use-cases/run-and-maintain/let-tavi-move.md). If you write the board's firmware yourself
([DEVICE.md](DEVICE.md#writing-a-controllers-firmware)), `tavi device check-controller /dev/ttyACM0` checks it against the protocol on the board and reports the
numbers Tavi relies on, how fast it stops and how soon it stops on its own when Tavi falls silent; for a screen on the board,
`tavi device check-display /dev/ttyACM0` checks it against the rules every screen keeps
([DEVICE.md](DEVICE.md#writing-a-display)), asking you to tap or hold its cards and reading what comes back. A sidecar you write yourself, in any language, is checked the same way:
`tavi device check-sidecar` stands in for the owner on the device endpoint and checks the handshake, a turn, a
reconnect and an approval ([DEVICE.md](DEVICE.md#conformance)). What a device you make declares of itself, the same on every unit, is a manifest
([DEVICE-MANIFEST.md](DEVICE-MANIFEST.md)): `tavi device check-manifest <file>` checks one and prints its digest; what a small board and Tavi say to each other is in
[LINK.md](LINK.md), and `tavi device check-link` holds a board's firmware to it, on your network or on a cable. To see how a sidecar eases off under load, start the
owner with `--simulate` and force the board's load with `tavi device simulate-qos minimal` (`tavi device status` shows the
load in force, the mute switch and what the controller reported); `tavi device simulate-clock --reset` puts a stepped clock back.

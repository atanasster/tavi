# Changelog

All notable changes to Tavi are recorded here. The project follows
[Semantic Versioning](https://semver.org); before 1.0, a minor version may
change behaviour or stored data.

## Unreleased

### Changed

- **The list beside the chat is new.** Your own chats, people who write to Tavi, shared chats, devices and what runs by itself each
  have a part of their own, by who is in them instead of by how the last turn ended. What needs you is one line on top and a
  mark on its row. **Arrange the list…** moves or hides a part, and shows devices by room; each part has a page with everything
  in it, which loads as you scroll and archives, marks or deletes many rows at once ([Web UI](docs/WEB-UI.md)).
- Pins, the archive, unread marks and how the list is arranged are each person's own, and the same on every screen they use. What a
  browser or an earlier version kept is taken over once.
- **New** is one button, with a menu: a chat, a chat with a purpose, a private chat, a side chat of the one on screen, a device. **New chat**
  now always begins a chat of its own.
- On a phone the list has the whole page and folds when you choose something, and Back closes what covers the chat.
- **On the web, what a home's pages show and set is drawn from one list of controls.** A light's switch and brightness, a
  room's lights, a device's settings and its readings each get the control that the form of their value calls for, so a
  setting of a kind of device that nobody wrote a page for looks like any other. A strip has a switch for each outlet. Any
  number with a least and a most that is no length of time is a slider: of Tavi's own devices that changes two settings
  that were typed, how far a screen is turned (`turned`, 0 to 270° in steps of 90) and a temperature sensor's correction
  (`temperature_offset`, -10 to 10 °C). A value that nobody has said yet is still typed. Under a switch that is an admin's,
  a member reads **Only an admin changes it**.
- Switches on the web have small corners, like every other control.
- **The phone app draws the same controls.** Its rooms, a thing's own screen and a device's settings ask your Tavi what each
  has as a control and draw that: a strip has a switch for each outlet on its own screen, a light that changes colour a row
  of colours, a number between two ends is a slider there too, and a setting of a kind of device that nobody wrote a screen
  for appears by itself. A program that signs in as a person may now ask `catalogue` at `POST /api/ask`, beside `hardware`
  and `things`.
- `/chats` in the terminal shows the same parts as the web page.
- An owner serves up to 64 devices at once, where it was 16.
- **A chat on a local model starts sooner and fits a 16K context.** `tools.profile` has a new default, `auto`: on a local model a
  chat lists about ten everyday tools, in fewer words, and finds the rest with `tools.search`, and so does a turn that a channel,
  a schedule or an agent starts; on any other model it is as before. Its first request is about a seventh of what it was.
  `tavi config set tools.profile full` lists every tool again, and needs 64K. A workspace that set `tools.profile` keeps what it set.
- **A chat on Ollama answers without thinking first.** A small model could think for minutes over one step, and in a trial of
  Qwen 3.5 9B it chose the right tool as often without. Settings → **Models** → **Think before answering**, or
  `tavi config set models.ollamaThinking on`, lets it think again.
- **Setup in the browser asks three things**: who will use Tavi here, the model, and your first question, which it sends. The rest
  waits on Home's checklist, and `tavi onboard` still asks it all. Under the first answer, **Add a person** and **Add a device**
  stand side by side.
- **Tavi's address on your network is a number, a name and a QR code**, in Welcome and in Settings → **Access**, with what each is
  good for: a name such as `study.local` is not found by every phone and router, so the code carries the number.
- **Home devices are turned on from the page.** Settings → **Home devices** → **Turn on home devices** opens the door for your boards
  and keeps its listener running, where that took `tavi door on` and `tavi door serve` in a terminal. An admin who signed in a while
  ago gives their password again; the addresses and the port stay a terminal's to choose. **Add a device** and **Find a new board** ask
  first where they are off.
- **On Linux the installer offers to add what the commands' sandbox needs**, bubblewrap, socat and ripgrep, with your package manager.
- **On a Raspberry Pi chats have no browser** until you [add one](docs/BROWSER.md): it is a download of about 300 MB.
- A page whose link or sign-in has ended names `tavi start`, which opens it again, instead of a terminal that runs `tavi ui`.
- **The README starts with the one command that installs Tavi.** Six lines say what happens next, and the list of all it does moved to [docs/FEATURES.md](docs/FEATURES.md). The install guide, the Bulgarian page, the Windows page and the upgrade guide describe the installer and `tavi start` in place of a build from source, and a test holds every page to the same command.

### Added

- **All that a home has, as one list.** `tavi home look` lists each board of your own devices, each thing and those that are one
  to say, with what each can be read for, set to and told to do, and its type, unit and bounds with `--format json`
  ([All of it as one list](docs/HOME.md#all-of-it-as-one-list)). A page asks the same with the `catalogue` request. A device of a
  kind no code was written for is in it like any other.
- **One outlet of a strip is switched alone**: `tavi home off strip --part 2`. Without `--part`, every outlet is switched, as before.
- **A chat's tools say which things of the home an answer was about.** The `tool.completed` event of `home.things`, `home.set`,
  `home.power`, `home.sensors`, `devices.read` and `devices.set` carries `shows`: references into `catalogue`, in the order the
  answer told them, a room's group of lights before each light, and nothing of a call that failed. The model is not sent them.
  Somebody who follows a chat that was opened to them is sent only those that are theirs, as in the chat's saved page.
- **An answer about the home has its controls under it.** On the web page, a switch, a slider or a reading of what the
  answer told of or changed is drawn under it, as it is now, and is pressed there as on the home's own page: no approval is
  asked and nothing is written into the chat. The controls of every chat on screen are read together, once every five
  seconds, and not at all while they are scrolled away or the tab is hidden ([HOME.md](docs/HOME.md#what-tavi-can-change)).
  A device's setting that was chosen and that its board has not taken yet shows what was chosen, with what is in force under it.
- **An answer about how a reading was has its last day under it.** Ask how a room's temperature went over the last day or what a plug drew, and
  on the web page the reading stands under the answer with its last 24 hours drawn in steps: each ten minutes at their
  average, a band from the lowest to the highest, and a gap where nothing was heard. A kettle that was switched on at
  once is drawn as a step, and not as a slope. It is drawn from what the home keeps
  (`catalogue` with `action: "day"`, [IPC.md](docs/IPC.md)), so no figure on it is the model's, and only of what you had
  remembered. It is read with the arrow keys too. The card does not wait for the day: it says that the day is being read, and
  that nothing of it is kept yet where a reading is remembered and nothing of this day is there. On the web page the model
  is told that the chart is drawn and that a shorter time asked about, such as the last hour, is in it, and in a terminal
  that none is.
- **A chat keeps what each answer was about.** A saved turn has a `controls` item with those references, at most eight and
  never a value, and so has a plain sentence that a device answered with no model. Whoever reads the chat is sent what is in
  their own catalogue, so a chat opened to somebody else names nothing that their pages would not. The terminal prints it as
  a line under the answer with how each is now (`Floor lamp: on, 40%`), and a chat saved as a file names what was shown
  ([IPC.md](docs/IPC.md)). A chat opened again in the terminal has that line under each answer it belongs to, and every
  later question above its own answer; the line under an answer that something was asked after begins with `as it is now:`.
  On the web page, a card under an earlier answer says **As it is now** with the time it was read. A press on a card
  does not move the chat under the pointer.
- **A thing is switched by its id.** `tavi home on matter:home/3` takes the id that the list prints, and one of two things
  of a name is named as the two are listed: `tavi home on "Kettle (Kitchen)"`.
- **In Settings → Home devices, the arrow at the end of a thing's line opens it**, and so does a light's or a plug's name.
  A device whose program and this Tavi are of different releases has **Needs an update** on its line and says so on its page. A setting
  that its maker gave no title is called by its name in plain words.
- **A page reads and sets anything in the home with one request.** `catalogue` gives each capability as a control of one of
  eight kinds, chosen from the form of its value alone, says how each is now (`read`) and sets one (`do`). It tells and does
  for whoever asks what the home's own pages do, and a refusal is the same one ([IPC.md](docs/IPC.md)).
- **Lights, plugs and switches of any maker**, those that speak Matter, by the rooms and names of your home, with no maker's account:
  `tavi home add` with the code on the thing, then "turn the living room lights off" in a chat, or `tavi home off --room`. Sensors and
  buttons that speak it are added the same way. Tavi runs the server for them itself, and its keys are in `tavi backup`
  ([guide](docs/use-cases/get-started/add-your-lights.md), [your home](docs/HOME.md)).
- **Home Assistant's lights and plugs are Tavi's to switch, in two steps**: sign in on its own page, from Settings → **Home devices**,
  the phone app or `tavi home connect`, then check the list of what comes and which room each goes to. No token is copied, and all of it
  stays in Home Assistant too. Its sensors, meters and cameras come by the same sign-in, and `tavi home broker` hears a Zigbee2MQTT with
  no Home Assistant ([guide](docs/use-cases/run-and-maintain/connect-home-assistant.md)). `tavi sensor source` is gone, with the
  entities typed one by one: connect it once more. Beside it, Home Assistant's MCP preset leaves the lights and plugs to `home.set`.
- **A light is added from the page and from the phone app**, new or shared from another app: Tavi first looks at what this computer
  needs for it, names each stage and what is likely when one fails, and has the thing blink before it asks for its room and name.
  Settings → **Home devices** and the phone list each room's lights and plugs with switches. Setup has a new step, **Add your lights**.
  In a terminal, `tavi home check`, `replace` and `forget-wifi`, and `--keep-wifi` to keep the Wi-Fi for the next one.
- **A new light comes in by the phone's own page**, from the phone app: the phone finds it and gives it the Wi-Fi, so Tavi's computer
  needs no Bluetooth and never hears the password ([your home](docs/HOME.md)).
- **One code on a pack adds each light in it**, and Tavi says how many did not come. While you place a new thing, the room that your
  Tavi devices stand in is offered, and the name that its maker gave it is one press away. There are steps for Govee's, Aqara's and
  IKEA's apps. **Other names of your rooms**, under Settings → **Home devices**, are what else you call a room.
- **Air pressure** comes from Matter and Home Assistant too. `tavi service unit --matter --offline` writes a service whose Matter
  server asks nothing of the internet.
- **"Kitchen lights off" is done at once, with no model**, typed, sent from a channel or said to a device: whatever is plainly one
  command about your lights and plugs, or a question whether they are on. All else is the model's, as before. In English for now
  ([your home](docs/HOME.md#plain-sentences-without-a-model)).
- **Everybody at home switches the lights**: a member from their own chat, from their page or by a device of theirs. Heaters, pumps, what
  must stay on and the whole home at once stay with admins. A room can be one person's, and then only they and admins see and switch it
  ([who may switch what](docs/HOME.md#who-may-switch-what)).
- **What the home draws**: `home.power` in a chat, `tavi home power`, the page and the phone say the watts of now and the kilowatt-hours
  of today and the last seven days, for the home, a room and a thing, and what is usual by this time of day. Only of the things you
  said it of: each that measures is asked about as it is added ([guide](docs/use-cases/run-and-maintain/see-what-your-plugs-use.md)).
- **A device's screen has a page of what the home draws and one of its room's lights**, which a finger switches with no model asked. Turn
  them on for each device: `tavi device shows kitchen --kinds power,lights`, its page in Settings → **Home devices**, or the phone app.
  They need a board with those pages in its firmware ([your home](docs/HOME.md#on-a-devices-screen)).
- **The heartbeat notices unusual power**, for an admin: something left on, a freezer that stopped, a thing that draws far more than it
  ever did, a day or a night that used far more. Fixed rules find it, only among the things whose power you said to remember; the
  heartbeat's model only words it, and the question about remembering names that model where it runs somewhere else. Turn it off as
  *Power* among the heartbeat's sources ([the heartbeat](docs/HEARTBEAT.md#what-the-home-draws)).
- When reading aloud is not set up, each thing that is missing (the add-on, a voice, espeak-ng, the sandbox) is said in the reader's language, Bulgarian as well as English, with its command.
- The card that asks before `audio.speak` writes its file says, in the web chat and on a channel, the voice, about how long the clip will be, and how the text begins; a text it would refuse (too long, nothing to say) is refused before anyone is asked. `tavi setup --help` tells the `voice` step (voice messages sent to Tavi) from `tavi setup speech --voices` (the voices that read aloud).
- The guide *Have a text read aloud into an audio file* is written anew on `audio.speak`: set up the voices, ask, allow the file, listen on the card, and have `audio.transcribe` read the clip back.
- The web chat plays a clip a chat read aloud: the `audio.speak` line's card has **Play**, which fetches the file from the chat's folder and plays it in the page, and **Download**. The page may play sound from what it holds itself and from no address (`media-src blob:`).
- A chat reads text aloud into an audio file: `audio.speak` takes a text, or a text or Markdown file of the chat's folder, and saves a WAV file there, in English or Bulgarian, with Tavi's own voices on your computer. It needs the speech add-on, the voices (`tavi setup speech --voices --yes`) and espeak-ng, and says which of them is missing ([TOOLS-AND-SKILLS](docs/TOOLS-AND-SKILLS.md#the-tool-catalogue)).
- `tavi setup speech --voices` fetches the two voices alone, 127 MB in place of 800, and leaves whatever hears the boards as it
  is ([CLI](docs/CLI.md#tavi-setup-speech)).
- **A menu on every row of the list**: pin, rename, share, mark as unread, archive (with **Undo**), start afresh, and its settings.
- **A chat has a purpose**: how Tavi should answer in it, with a name and an icon, set as you begin it or later in its **Setup**
  ([guide](docs/use-cases/chat/give-a-chat-a-purpose.md)). It replaces the chat's instructions, and keeps what you wrote there. A person's
  or a room's chat keeps its purpose, name and icon when it goes on in a new chat.
- **A device has a purpose too**, read with everything that is said to it: on its page, beside its chat, or with
  `tavi device purpose kitchen "Answer in one or two sentences."`. It is left out when the device goes to somebody else, unless you keep it
  ([Device](docs/DEVICE.md#what-a-device-is-for)).
- **A device shows what it is** beside its chat: what it can do, what it measures now, its battery, its firmware, its room and whose it
  is, with the ways to change them. Members of a household see that its shared devices are there, and not what is said to them.
- **A device may come and go**, such as a reader in a car: its manifest says `"reach": { "mode": "comes" }`. A chat gets its last
  figure with the time it was so, also after Tavi restarts, and its being away is no fault anywhere. Your heartbeat, where it is on,
  tells you once when it stays away for more than 14 days, or as many as you set on its page or with `tavi device away`, which also
  turns off keeping those last figures. A leak, smoke or CO sensor may not be on such a device. Tavi 0.6.4 and before refuse such a manifest
  ([Device](docs/DEVICE.md#a-device-that-comes-and-goes)).
- **A device may say which faults it has**, such as the codes of a car, in up to four lists that its manifest names. A chat says which
  it has, none, or that it was not read yet, each as of when, and your heartbeat tells you of a new one, once until it was gone and
  comes back. How much a list matters and how long a gone fault is kept are on the device's page and in `tavi device faults`. An admin
  can let somebody who is no admin hear of the faults alone: the code and the day, never the hour. The device protocol is 20, and
  Tavi 0.6.4 and before refuse such a manifest ([Device](docs/DEVICE.md#the-faults-a-device-has)).
- **Setup finds a model at home.** *A model on this computer* reads what the computer is, names the model that fits, runs
  Ollama's own installer after a yes, and downloads the model with its progress; a download that is cut goes on by itself.
  Models are offered once each has been tried on a computer of that size: the first is Qwen 3.5 9B, on a Mac with an Apple
  chip and 16 GB or more. *A model on another computer at home* finds an Ollama, LM Studio or llama.cpp server on your
  network, or takes its address; `tavi onboard` has it too.
- A model on an Ollama that gives it too little context for a chat gets a copy with enough, made by setup. The copy takes no space,
  and your own model stays as it is.
- The model check says how long a new chat's first answer takes to begin. Where it is quick enough, setup offers to list every
  tool up front.
- The install command needs nothing on the computer before it: a release has an archive for macOS, Linux and Windows, on x64
  and arm64, with a Node.js of its own. An install made with npm keeps to npm; `TAVI_USE_NODE=0` moves it, and
  `TAVI_USE_NODE=1` chooses npm on your own Node.js.
- `tavi start` runs Tavi and its web page in the background, and opens the page signed in; `tavi stop` stops them. It asks
  once whether Tavi should also start at every login (`--login`, `--no-login`), needs no administrator, and starts the door
  too once it is on. It works through the same launchd, systemd or Task Scheduler service as `tavi setup service`, and
  leaves one that you wrote or changed yourself as it is.
- `tavi` alone says five things to begin with; the whole list is `tavi help`.
- `tavi hub` and `tavi door` name `tavi start` where nothing answers yet: it runs the page and the door too. Three new guides:
  [use a model on another computer at home](docs/use-cases/get-started/use-a-model-at-home.md),
  [add a person](docs/use-cases/get-started/add-a-person.md) and [add a device](docs/use-cases/get-started/add-a-device.md).
- `tavi uninstall` removes a Tavi that the installer put here: the program, its services, its browser, the `tavi` command and the
  PATH line. Your data stays unless you say `--delete-data`.
- The installer has new terminals find `tavi`, after saying which file it adds the line to (`TAVI_NO_PATH=1` leaves `PATH` alone), and
  a first install on a terminal ends with Tavi running and its page open (`TAVI_NO_START=1` does not).
- An install no longer downloads the browser (about 300 MB): the first chat that opens a page does, once, after its question says
  so, and shows how far it is. An upgrade that has one still renews it, and so does `TAVI_PACKS=browser`.
- `install.ps1` says that Tavi is running and stops before it changes anything, where Windows could not replace it.

### Fixed

- **What is typed on a board is answered on its screen too**, in the short form that a spoken question's answer has there. It
  showed only that Tavi was thinking.
- **A chat is answered in the language it was asked in.** In an English workspace a question in another language could be
  answered in English, once with a sentence about Tavi's own notes to the model. The model is now asked for the language
  of the person's message unless they asked for another, and to answer the request and not the note. Where one of several
  things asked for is not in the home, it is told to do the rest and to say which was not done.
- **`tavi home off --room Kitchen` says why nothing was switched** in a room with a plug and no light: a room is switched by
  its lights, and anything else by its name. `tavi home place <id> --room <new room>` says that it made a room, and how
  an empty one is taken out (`tavi sensor room <name> --remove`). A refused request no longer shows the pattern that an
  id is checked by. A thing told `yes` or `no` by a chat's tool or by the `things` `set` request is switched on or off.
- **On the web, no control is a pill.** Send and Stop, the ideas of an empty chat, chips and small marks have the corners
  of every other button. Save stands on its field's line, and in a dialog a field to type in is under its words, as wide
  as the row. A new chat says **Hello** after midnight, and not **Good evening**. A device that is not connected and not
  yet said to be away has no weekday beside its name. Over an answer with no message above it, a chat opened again says that
  nothing you sent is shown and that Tavi may have begun it by itself.
- **A name holds nothing that is not seen.** A room's, a thing's or a sensor's name with a hidden character, or with one
  that turns the line around, is refused and told why, so that a name cannot be made to read as another by what is not seen in it; a run of spaces of
  any kind is one space. A home that already holds such a name is not read until the name is changed: rename it before
  you update.
- **A stored home that a Tavi cannot read is kept.** It was read as no home, and the next change of any setting wrote
  it away with all that it remembered. Now it is carried over as it is stored, what is remembered of it stays, and a
  new home is not written over it: the Tavi says that the stored one cannot be read.
- **The model is told to read how the home is now.** Its tools say to look again for every such question and to look once
  for several things; before, it answered from earlier in the chat and looked three times for one list. `home.things`
  takes the names of several things in one call (`things`), and the cards under the answer are of those.
- **The same question is not put to the home over and over.** Readings whose figures alone had changed counted as new ones,
  so a small model that looked at the home again and again was never stopped. Now they are the same answer, and the
  fourth such look in a turn is refused in words that say what to do instead. The question that a person is asked after that
  is in their language, and names no tool before its details.
- **What was set is said as it was set.** A plain sentence such as "switch on the kettle", which no model reads, is
  answered "Switched on Kettle." or "Set lamp to 30%." and no longer "Done: Kettle." The model is told how a value is
  meant, as some set a light 30% lower where "to 30%" was asked.
- **A chart of what a plug draws has the minutes that are running.** It ended up to ten minutes before the figure over it, so
  that a kettle that had just come on was 2,000 W in the card's head and 0.4 W in its chart.
- **A new name reaches a card that is open**, within a minute. The rows of a card stand closer together.
- **A working time is that of the whole turn.** After a restart of Tavi a later turn of a chat was timed on the web page
  from its first approval. A turn that goes on after an approval no longer says that nothing you sent is shown, and
  "Earlier in this chat" no longer stands over a chat's first message.
- **A chat is named in the language of its first message**, and its summary says as done only what the answer says was
  done.
- A question that the model asks with an empty list of choices is asked as one to answer in your own words. It was
  refused.
- **The name of a light, a plug, a device or a room is taken as it was typed, or not at all.** The web page cut it at its longest
  without a word; now the field says what is wrong. A name that something in another room has too is said so, there and
  in the terminal.
- Settings' overview counts the home's lights and plugs beside its devices, and an address that Settings has no page for
  says so. What asks, proposes and reads is called Tavi, and no longer "the agent", also in
  what Apps says of Telegram, Gmail, Mailgun and Discord, and over a browser that you took over (**Stop the work**).
- In the terminal, `tavi home set` says what the thing it names cannot do, takes `--colour` too, and says that a
  brightness of 0 switches the light off. `tavi sensor room <name> --remove` names the room that it took out and what of
  it does not come back. `tavi tasks <id>` says in `isRunning` whether a turn of the chat runs or waits to. `tavi ui`
  says in one sentence that an address is in use. The lines about the home under an answer appear with its end, and not
  after it.
- In the list of chats a device is said to wait for you only where what it says of itself can be read, and so approved.
- A colour and a length of time go back to what the thing has once a press was answered, as a switch and a slider do.
- A long chat opened again in the terminal says where the questions that it shows end; before, a later answer
  stood under the last question that was shown.
- A card says **not known** of a device whose reading failed for another reason than that it is gone, such as an owner
  that is busy; before, it said that the device was in the home no more.
- On the web page, **Jump to latest** stands on a line of its own and no longer over the last lines of an answer, and the
  page takes up the home's language before it draws the conversation.
- A file of an attached folder is found by the words results show it in (`<label>/<path>`), for reading and for writing. `sandbox.run`'s `cwd` and an `fs.glob` pattern read a label the same way, and the model is told so. Before, such a relative path was looked for in the chat's own folder, so a new file could land in a folder of that name there while its card showed the attached one.
- `audio.speak`: a long stretch of text with no punctuation is said in breaths of a hundred characters, so the engine no longer runs out of its memory on it; a line of a hundred thousand tildes no longer takes five seconds to clean; and a file name with a control character in it, or too long to be one, is refused in words.
- **Search finds a chat in capitals or not in every alphabet.** It did so for A to Z alone: "напомни" did not find "Напомни".
- **A board says a word of another language as that word alone.** Where a Bulgarian answer held an English word, or the other way
  round, the voice also said the letters of a mark that espeak-ng puts around it ("en", "bg").
- **A reminder can be made by a model on Ollama.** Ollama hands a value that has several shapes back as text when a tool describes
  them with `oneOf`, so the time of a reminder was refused each time. Tools now describe such values with `anyOf`.
- "Remind me on Friday" is one reminder. In a chat on a local model it could become one for every Friday, or an appointment told the
  evening before: the tool now says when each is meant. And the day is the right one: each step tells the model the dates of the
  coming seven days, which a small model counted wrong.
- Welcome says how far Ollama's own installer is, and how long the rest takes, where it only said "Installing Ollama…".
- The one-line install on Windows (`irm … | iex`) no longer shows an error before it starts in Windows PowerShell 5.1.
- Setup and `tavi models test` no longer call a model on this computer ready when its server gives it too little context for a chat:
  Ollama as it installs passed, and the first message then failed. They ask the server how much it gives, measure what a
  chat's first request takes of it, and say where to raise it.
- A chat whose first message is longer than the model's context no longer says to `/compact` it, which frees nothing there. It says
  that the context is too small, and where to raise it.
- A tool that waits behind `tools.search`, called by the name models know it by (`plan_update`), runs as it does called by its id. It
  was answered as unknown.
- The context a local model needs is 16K, or 64K with every tool listed: the docs, the connect step and `tavi models suggest`
  said 48K and 8K, and a model that reads tools as JSON does not fit a chat in either. A test measures the requests they rest on.
- `tavi models set-default` and `set-role` no longer warn that `tavi-2b` is missing when Ollama lists it as `tavi-2b:latest`. The
  model is saved as Ollama lists it, so its context and its role are checked too.
- `install.sh`, run in a Windows shell such as Git Bash, names the PowerShell command that installs Tavi there, instead of sending
  people to build it from source.
- On Windows, `tavi setup service` installs the logon task that starts Tavi, instead of saying that `tavi serve` does not run
  there yet.
- `tavi service unit --kind task`, run over SSH, names the account by its security id, so that Windows creates the task: the name
  it gave there was the workgroup's, which it refused.
- On Linux, `tavi setup service` recognises the unit it wrote, and offers to remove it.
- A chat or run that failed is no longer sent to a model for a summary. After a first message that a local model had no room for,
  that summary kept the processor busy for minutes. A failed one's notice now says its code, and Activity no longer shows an
  earlier turn's summary under it.

## 0.6.4 — 2026-12-30

An app shared with everyone at home is used by everyone at home, as its page
says. If the people you live with have accounts on your Tavi, look at who may
use your MCP servers as you update.

### Fixed

- An app's account set to **Everyone at home** is now used by everyone with an account in your household, as its page says: mail,
  calendars and MCP servers. Only the main admin's chats could use one before, a shared device could read a calendar, and an MCP
  server needed **People on channels too**.
  **Look at who may use what as you update.** MCP servers start as **Everyone at home**, so with accounts for the people at home
  the others can use yours from this version on, with your sign-in, and those that run outside a sandbox or move your home's
  devices too. Mail and calendars start as **Only you**, and open only if you shared them. What asks before a change or a send
  asks the person whose chat it is. To keep one yours, set it to **Only you** ([APPS.md](docs/APPS.md#an-apps-page)).

## 0.6.3 — 2026-12-29

Settings redrawn, from an overview down to a page for each app, device and
person; devices in shared rooms that answer as the household; doors, leaks and
alarms of your own devices; and a chat deleted for good. 0.6.2 was not
published, so coming from 0.6.1 you get
[what is listed under it](https://github.com/atanasster/tavi/blob/v0.6.3/CHANGELOG.md#062--2026-12-28)
too: small devices around the home, and the web chat's side panel.

### Added

- With the hub on, `tavi ui` announces on the home network where it is, so the phone app finds your home and nobody types an
  address. It announces a random id, a port and an address, and no name
  ([SECURITY-MODEL.md](docs/SECURITY-MODEL.md#who-may-open-it)).
- A chat can be deleted for good, not only archived: **Delete chat** beside **Archive** in the web chat's list, and under
  **Memory** in its panel. It says what goes and what stays, and forgets what the chat taught unless you clear the box
  ([WEB-UI.md](docs/WEB-UI.md#deleting-a-chat)). `tavi tasks delete <task-id>` does the same from the terminal.
- "Show me the air sensor", asked of a device with a screen, opens the page of what that sensor measures as well as
  answering, once a person lets the device read it and show it
  ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen)).
- Before you correct a reading by a better instrument, Settings → **Home devices** says what the device shows now, and by how
  much more or less it will show. A device that was just let in is offered a room by the place you gave it.

- A device of your own can report what is not a number: a door or a window that opens, a leak, smoke or carbon monoxide, and
  whether somebody is in a room. In Settings → **Home devices**, in the phone app or with `tavi sensor place` each gets a room and
  a name; it is shown and answered about, and its alarm is told as a home system's is. One that is not heard is never called
  closed or quiet. It is no certified alarm: for smoke and carbon monoxide, keep a detector that sounds by itself
  ([DEVICE.md](docs/DEVICE.md#doors-and-alarms-of-your-own-devices)).
- The order in which web search services are asked is set in Settings → Abilities → **Web search**, or with `tavi search order`,
  and holds from the next search on. It took editing `web-providers.json` by hand and a restart. A second service that you add
  there beside the only one is asked last, so that search goes on; after `tavi search add` you say the order yourself
  ([CLI.md](docs/CLI.md#tavi-search)).
- What a device's screen shows of your home's sensors is set in Settings → **Home devices** and in the phone app too: each kind
  always, for five minutes once somebody asks, or never. Until now only `tavi device shows` could say all three
  ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen)).

- `tavi device belongs`, and **Whose is it?** on a device's page and as you let one in, say whether a device is one person's or
  everybody's at home. What the household knows has a tab of its own under **Memory & skills**, and its reminders and to-dos are
  listed for everybody ([DEVICE.md](docs/DEVICE.md#in-a-household)).
- As you turn accounts on, Welcome and `tavi hub on` say what each device becomes. Home then says so once of each device you did
  not choose for, and its page offers to give the household the reminders you had set there.

### Changed

- **With accounts, a device in a shared room answers as the household, and no longer as the main admin.** That holds for each device
  you did not choose for, and for the speaker and screens of the computer that Tavi runs on. It uses nothing of your memory,
  reminders, mail, private calendars, folders or signed-in browser, and begins a new chat; the old one stays yours. Make a device
  yours on its page to have it as before. With no accounts nothing changes. **An older Tavi opened on a database that this one used
  treats every device as the main admin's again**, so restore a backup from before the upgrade if you go back
  ([DEVICE.md](docs/DEVICE.md#in-a-household)).
- Any admin's chats can ask or tell a device of the household's something, not only the main admin's. A device given to one person
  hears only that person's chats, if they are an admin. A device of the household's no longer writes to a chat of yours that you let
  it write to; what a rule of yours has it tell goes on.
- Settings opens on an overview: what needs you, then one line each on models, apps, home devices, people and access. Its
  pages stand in four groups, **You**, **Home**, **Tavi** and **Control**, and a search over them finds a page or a single
  setting by its name or by what else it is called. On a phone, Settings is that list, and each page has a way back.
- **General** is gone: language and time zone are under **Account**, what everyone starts with under **People**, what Tavi can
  do under **Abilities**, and setup and reset under **Advanced**. **Hardware** is now **Home devices**, **System prompt** is
  **Instructions**, **Connected apps** is **Apps**, and **Credentials** is **Stored keys**. Old addresses still open the
  right page ([WEB-UI.md](docs/WEB-UI.md#settings)).
- A language or a time zone is saved as you pick it, and says so on its row.
- Settings → **Memory** has every setting of memory, each saved as you change it: what is learned and kept without asking, how
  memories are found, the digest, the limits and who keeps them. They were in the Command Center
  ([MEMORY.md](docs/MEMORY.md#b3-the-memory-settings-section)).
- Settings → **Home devices** is a list, and each device has a page of its own: how it is now, its name, room and volume, then its
  screen, its voice, who can use it, its rules, all its settings and what it is, each a page. Everything is saved as you change
  it. Which readings are remembered and what is comfortable are on the list's page, since they hold for the whole home
  ([WEB-UI.md](docs/WEB-UI.md#hardware)).
- Settings → **Abilities** says how each ability is now, and flights, share prices, video, web search, the web browser and ideas
  have a page each. Everything is saved as you change it; keys are typed in a dialog and shown as stored; commands stand behind
  **Details** ([WEB-UI.md](docs/WEB-UI.md#settings)).
- Settings → **Apps** holds your channels too: what needs you is first, and each app has a page of rows, with who may use it,
  what it may do and, for a channel, who may write there, its rooms, its keys and a test message. **Find an app** lists by kind
  what can be connected, and adds nothing until you sign in or save a key: a sheet closed before that leaves nothing behind. The
  address that messages come in on has a page of its own ([APPS.md](docs/APPS.md)).
- Settings → **Models** is rows: each job has one **Change…**, whose picker starts with **Use the default**, and each connection
  has a page of its own with its models, address, key, native video and removal ([WEB-UI.md](docs/WEB-UI.md#settings)).
- A channel's **Rooms** are a page: rooms, people and tools are picked by name instead of typed by their ids, and what Tavi may
  never do in a room, or may do for one person, reads as a sentence ([CHANNELS.md](docs/CHANNELS.md#rooms)).
- The search in Settings finds your connected apps, home devices and people by name too.
- The review of an MCP server's tools shows each tool with its choices below it, so it can be read on a phone too.
- Todoist is one app with two ways in, a sign-in or a token: it is listed once, and its page switches between them.
  `tavi apps catalog` names both, and the token's app is `todoist` too ([MCP.md](docs/MCP.md#todoist)).
- Settings → Advanced → **Plugins** starts with what waits for your review, and a review says what a version adds, how it runs
  and, for an update, what is new in it. Every built-in plugin has a plain name and says what it does; turning a plugin off, or
  removing it, says first what stops. **Stored keys** calls each key by what uses it, and says what stops before one is deleted.
  **Reset instance** is now **Delete everything**, last on the page, still confirmed by typing `reset`
  ([WEB-UI.md](docs/WEB-UI.md#settings)).
- Settings → **People** has a page for each person: what they may do, the devices and channels they reach Tavi on, their
  password link and removal. Who writes on a channel is there too, and **Pair with a code** asks where they write and who they
  are; an ID is made from the name ([WEB-UI.md](docs/WEB-UI.md#people)).
- Settings → **Permissions** says each rule as a sentence ("Set a reminder", "Calendar: Create an event"), with its pattern under
  **Details**, and **Ask again** takes back what you always allowed or allowed for a chat. What Tavi does about orders hidden in
  what it reads is under **Protection**, and the rules it comes with are folded under their count
  ([WEB-UI.md](docs/WEB-UI.md#settings)).
- Settings → **Instructions** has the personas and the layers a chat starts with beside your prompt. The Command Center's **Soul &
  memory** is now **Memory & skills**: what Tavi remembers, the chats' notes and its skills.
- Settings says things in plain words, in English and in Bulgarian: the workspace is left out while there is one, the parts of
  Models are its **Jobs**, a review of an MCP server's tools says what each does (only reads, changes things, or reaches others)
  and how high its risk is, and commands stand behind **Details**. A button you press from the keyboard keeps the focus while it
  works, and gets it back when the dialog that it opened closes.

### Fixed

- An alarm of a home system has the heartbeat look at once within its active hours, not at its next check.
- How the doors and alarms of a device of your own are is known as soon as you approve it. A closed door was shown as not
  heard yet for up to half a minute more.
- What a device says its settings stand at before you approve it is no longer lost now and then. Until it connected again, Tavi
  refused to correct its readings, as if it were not connected.
- A door of a home system that is unavailable is no longer called closed in an answer.
- A copy of a reminder that was set in a chat on a local model runs on a local model only, as the first does: it ran on
  the default model, which may be a remote one.
- A sensor that rests for some seconds after it warmed itself can be measured and corrected: what it says again is taken.
- A chat that is asked about a device it may not read says where a person allows that.
- Asked for the same device again, a chat reads it again and opens its page again: a small model said its last answer over.

## 0.6.2 — 2026-12-28

Small devices around the home: a door for the home's own boards and
sensors, pairing and joining, a device's pages, readings and chat, and the
air sensor. The web chat's side panel is three tabs, Activity, Files and
Setup, and a turn's steps are in the turn.

### Added

- A how-to, [Put small devices around your home](docs/use-cases/run-and-maintain/put-small-devices-around-your-home.md), walks through what
  follows, from naming the kitchen to a button that quiets the desk.
- `tavi door on`, `off`, `status` and `serve`: a listener for the home's own
  boards and sensors, over TLS with a certificate authority made on this
  computer. It is off until you turn it on.
  `tavi service unit --door` keeps it running
  ([CLI](docs/CLI.md#tavi-door)).
- `tavi door name` chooses what a new device lists this Tavi as when it looks for one on your
  network, and the door takes a device that asks there to be added. Settings → **Home devices** shows
  who asks, and brings one in from its number or its code to its name in one window, or turns it away with **Not
  mine**: a device shows a number of six digits, you choose it among three, and press Yes on the device, or it
  shows a code to type; `tavi device join`, `waiting` and `decline` do the same. The page also says and changes
  that name, and says when a device cannot find this Tavi by looking. A board with a
  screen asks from the pages of its settings, once it has the software for that
  ([Web UI](docs/WEB-UI.md#hardware), [CLI](docs/CLI.md#tavi-door), [LINK.md](docs/LINK.md#3-over-the-network-classes-w-and-l)).
- `tavi device pair <id>` gives a six-digit code, good for ten minutes and one
  board, and a board that gives it at the door joins that device. It is known by a
  token from then on. `tavi door root` prints the certificate a board trusts.
  ([CLI](docs/CLI.md#tavi-device)).
- `tavi device join`, and **Find a new board** in Settings → **Hardware**, find a board with an
  id of its own on your network, prove the setup code on its label, typed or scanned, and let
  it join. The command does it over a cable too, gives the board a network, or another when its
  own is gone, and has it make a new code when the label is lost. The page then
  shows what waits, to make it a device or a board of one, or turn it away
  ([DEVICE.md](docs/DEVICE.md#a-unit-that-joins-with-a-ticket)). The exchange is written down for
  whoever makes a board ([JOIN.md](docs/JOIN.md)).
- `tavi device about` says what a device is in your own words, before its maker's
  sentence ([CLI](docs/CLI.md#tavi-device)).
- `tavi device speech`, and Settings → **Hardware**, give a device a language, a voice and tools
  of its own; `tavi setup speech --list` adds voices for some devices only
  ([DEVICE.md](docs/DEVICE.md#how-it-speaks)).
- What a device measures, on its own page: Settings → **Hardware** → **Manage** puts its readings in a
  room, remembers them, shows them on a screen, says what is comfortable, and corrects one by a
  thermometer you trust. How often it measures is chosen in minutes and hours
  ([Web UI](docs/WEB-UI.md#hardware)).
- The home's sensors on a device's screen: `tavi sensor place` and `room` say which sensor is what and
  where, in your own names, and `tavi device shows` which kinds a device shows, none until you say so.
  `tavi sensor comfortable` says what is neither cool nor warm, dry nor damp in your home.
  When somebody was in a room over the last day is a choice of its own (`presence-day`), kept in memory alone.
  A sensor that is not heard is never said to be dry or closed (`device.home`, in device protocol 16,
  and `home` on the link). tavi-device's boards that draw their state show it
  ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen), [CLI](docs/CLI.md#tavi-sensor)).
- A reading of a device of your own, a sensor board on the balcony, is a sensor of the home as any other, with no
  home system: `tavi sensor place balcony/temperature --is temperature --room Balcony`
  ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen), [CLI](docs/CLI.md#tavi-sensor)).
- A device that measures what Tavi has never heard of, soil moisture or the weight of a pot, is in a room, on a
  screen, in a chart, remembered and answered about as any other: by the name, the unit and the step its manifest gives.
  Nothing in Tavi names a device or its readings ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen),
  [DEVICE-MANIFEST.md](docs/DEVICE-MANIFEST.md)). Device protocol 18.
- A device that only measures or does something has a chat of its own too, among your chats from when you approve it: write to a
  sensor there, or have another chat ask it by its name. It answers in writing
  ([DEVICE.md](docs/DEVICE.md#devices-by-name)).
- What is comfortable can be said of one room, and a room can be outside: a balcony is no longer called cool
  (`tavi sensor comfortable --room Balcony --outside yes`, or the device's page).
- A room that is looked at on a lit screen is measured every half a minute, and one you ask about is measured first where its
  last reading is over a minute old, by every device whose manifest names a tool for it. "How warm is the weather stick?"
  means the room it is in ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen)).
- "How was the balcony last night?" is answered of your quiet hours: the lowest and the highest, each with when
  ([DEVICE.md](docs/DEVICE.md#what-is-remembered-of-the-home)).
- A device's manifest says which of its settings decides how often a reading comes (`everyS.setting`), which one puts it
  right against a better thermometer (`correctedBy`), and which tool measures it now (`refreshedBy`)
  ([DEVICE-MANIFEST.md](docs/DEVICE-MANIFEST.md)).
- `tavi sensor history` has the home's temperature, humidity, CO₂ or noise remembered: every ten minutes
  for 30 days, and by the hour for a year if you want that, which a chat answers from month by month.
  Off until you turn it on, never of doors, alarms or presence, and what you turn off is deleted. A device's screen that shows them draws the last
  day, each day before it, and a usual week (`device chart`, and `spark`, `open` and `chart` on the link)
  ([DEVICE.md](docs/DEVICE.md#what-is-remembered-of-the-home)).
- "How is the bedroom?", "show the air today", "and the kitchen?": any chat of yours answers from the sensors you
  placed (`home.sensors`), and a device opens the page of it on its screen (`device.page`). `tavi device shows
  --asked` keeps a kind off the screen until somebody asks for it. An answer that was a table of days or of
  parts is drawn as one, with the tool's own figures (`figures`)
  ([DEVICE.md](docs/DEVICE.md#the-homes-sensors-on-its-screen)).
- What you ask a device for stays on its screen: a price, or the weather of a place, has a page of its own beside the
  clock and the settings, up to six of them, and on a large screen several share one. "Remove this page", "put it back",
  "keep Bitcoin on the screen" and "call this page Money" are done at once, in English and Bulgarian, with no model asked;
  `tavi device pages` lists, names and removes them. Only what somebody can see is read, and nothing on a dark screen
  (`device.pages`, `device.fill`, `seen` and `arrange`, in device protocol 17, and `pages` on the link)
  ([DEVICE.md](docs/DEVICE.md#devices-by-name), [CLI](docs/CLI.md#tavi-device)).
- "What is the weather in Sofia?" is answered from [Open-Meteo.com](https://open-meteo.com/) with no key to store:
  now, the next twelve hours, and what comes next. It is free for use that is not commercial.
- A device's own chat is told what the device is: its name, its room, whether it hears,
  speaks, shows and sees, and that sentence. One you approved as answering on a screen is
  asked for plain text that fits it, and is told its size. The cards of any device, and the
  brief of one that speaks, keep to the size you approved, and `display.show` cuts a message
  to each screen
  ([DEVICE.md](docs/DEVICE.md#what-a-device-says-it-is)).
  `tavi system-prompt preview --chat <id>` shows the prompt of one chat, a device's too.
- What the home's devices last measured is kept with when it was: on their page, in `tavi device show`
  and in Home, which answers "How warm is it?" with the device it is from. The heartbeat hears of a
  device that has gone quiet or whose battery is nearly empty
  ([DEVICE.md](docs/DEVICE.md#what-a-named-device-senses)).
- Any chat of yours can answer what a device measures, soil moisture or a weight as well as the air,
  and say how old the reading is, and so can another device's chat once you let it. You say which chats are told of a device, and whether they
  learn that it senses somebody there, in Settings → **Hardware** or with `tavi device permit`
  ([DEVICE.md](docs/DEVICE.md#which-chats-may-read-a-device)).
- Any chat of yours can have a device say something aloud where it stands, show a few words on its
  screen, look through its camera, or do what its approved description says it can: "tell them in
  the kitchen that dinner is ready", "is there a parcel at the door", "have the arm wave". You are
  asked first, until you let it, of a look apart from the rest, and of a movement each time;
  the answer says what came of it. A pose taught at an arm can be used at once
  ([DEVICE.md](docs/DEVICE.md#having-a-device-say-show-look-or-do-something)).
- A screen that a board carries shows the device the board is of, its face, its words as it says them and its cards,
  with no code to type, once you approved what the board says it is
  ([DEVICE.md](docs/DEVICE.md#a-screen-a-board-carries)).
- Of two devices in earshot of you, the first to bring what you said answers and the other keeps
  quiet; "stop" still stops both. A chat, and a search of earlier ones, says which device words were
  said to ([DEVICE.md](docs/DEVICE.md#devices-by-name)).
- `tavi chats`, and **Other chats** in a chat's panel, give a chat a short name that your other
  chats know it by, and say which of them it may leave a message or ask something without
  asking you ([CLI](docs/CLI.md#tavi-chats)). A chat's agent then leaves another a message with
  `chats.send`, which you are asked about unless you let it; the other chat shows it and reads it
  at its next turn. With `chats.ask` it puts a question to that chat and quotes what it answers ([CONCEPTS](docs/CONCEPTS.md#chats-that-write-to-each-other)).
  A device served by name can be written to and asked as well, says its answer aloud where it stands,
  and may write to another device or a chat of yours once you let it ([DEVICE](docs/DEVICE.md#a-devices-chat-and-the-others)).
- What a device is set to, such as its volume, is changed from a chat ("quieter in the kitchen"), on the
  device's page in Settings → **Hardware**, with `tavi device setting` or at the device, and shows
  the value the device says is in force. One that was asleep has it once it is back. What keeps somebody
  safe or unseen is changed at the device alone ([DEVICE](docs/DEVICE.md#what-a-device-is-set-to)).
- A chat points the head of a device and moves its arm by name. You are asked each time, but for a head
  in the device's own chat once you permit that. An arm moves only while somebody is known to be there, a
  head once it was said there first. Lifting it, talking to it or a "stop", there or where it was asked
  for, ends the movement, and any chat can have a device `stop`. What
  drives about is not driven from a chat ([DEVICE](docs/DEVICE.md#having-a-device-move)).
- A button of a device, somebody arriving, a tap or a fall can do one thing with no agent asked:
  stop another device, have it say or do something, or tell a chat. You make each rule on the device's page
  in Settings → **Hardware** or with `tavi device rule`, or complete one that the device's maker suggests
  ([DEVICE](docs/DEVICE.md#what-a-device-sets-off-by-itself)). A device's own code is told which others you
  let it reach, and of no more ([DEVICE](docs/DEVICE.md#which-devices-a-device-may-reach)).
- A board with an id of its own that you remove, turn away or replace is told to erase what your
  home gave it, your Wi-Fi's password too, at once or when it next connects. One that was reset
  is marked as gone, and gets its old place back when it joins again
  ([DEVICE.md](docs/DEVICE.md#a-unit-that-joins-with-a-ticket)).
- `tavi device ticket` makes a ticket for a board that has an id of its own, for the program
  that sets it up. With it the board joins your home and waits: `tavi device waiting` shows
  what came and what each says it is, `accept` makes it a device or a board of one, and
  `decline` turns it away ([DEVICE.md](docs/DEVICE.md#a-unit-that-joins-with-a-ticket)).
- The door says on the home network where it is, under a random id that names nobody, so that a
  board that joined with a ticket finds it when its address changes. `tavi door renew` replaces
  the certificate your boards trust without setting those up again
  ([CLI](docs/CLI.md#tavi-door)).
- The protocol between a board and Tavi is written down for whoever makes one
  ([LINK.md](docs/LINK.md)), with its [schema and test vectors](docs/schemas/README.md).
- A device served by name, or a board of it, can say what it is with a manifest.
  It waits until you approve it: `tavi device show` prints what it declares and
  what changed, and `tavi device approve` puts it in force. A changed one waits
  while the one you approved stays
  ([DEVICE.md](docs/DEVICE.md#what-a-device-says-it-is)).
- A board you approved reports the air and the light, whether somebody is there, its
  buttons, touch pads and battery. `tavi device show` and Settings → **Hardware** show
  the last readings, the battery and the signal. No model is told any of it
  ([DEVICE.md](docs/DEVICE.md#what-a-named-device-senses)).
- Words typed on a board that has keys go to its device's chat, and the reply comes back
  to that board as text. A press of a button ends it
  ([DEVICE.md](docs/DEVICE.md#words-typed-on-a-board)).
- A board with a small screen shows the time, a reminder that is due, prices kept in view and
  the cards you approve on, and its lights follow a turn
  ([DEVICE.md](docs/DEVICE.md#a-boards-small-screen-and-lights)).
- A board with a microphone hears you while you hold its button to talk, in English or
  Bulgarian, once speech is set up on the computer the door runs on. Your words go to the
  device's chat; the sound is made into words there and never kept
  ([DEVICE.md](docs/DEVICE.md#talking-to-a-board)).
- A board with a speaker says the reply to what was said aloud, and any press stops it at once.
  It rings the timers you set by voice, and says your reminders
  ([DEVICE.md](docs/DEVICE.md#what-a-board-says-aloud)).
- `tavi setup speech` sets up what boards are heard and answered with: it says each model's
  size, licence and maker, and with `--yes` fetches and checks them. A list of your own takes
  the place of Tavi's ([DEVICE.md](docs/DEVICE.md#setting-speech-up)).
- "What do you see?" to a device whose camera you approved takes one picture with that
  camera, shown only to a local model, and never uses another
  ([DEVICE.md](docs/DEVICE.md#what-a-named-device-sees)).
- `tavi device plug` reads a board on a cable of Tavi's own computer, such as an Arduino
  Uno, on macOS and Linux, and `tavi device describe` hands over what it is. Have Tavi look
  at its port, there or with **Find a new board** in Settings → **Hardware**, and the board
  waits for you to let it in. A button of it that you approved for that can say yes to the
  card on the device's screen
  ([DEVICE.md](docs/DEVICE.md#a-board-on-a-cable)).
- `tavi device button` gives a board's button a question to ask in its device's chat.
  Such a press approves nothing ([CLI](docs/CLI.md#tavi-device)).
- `tavi device area` says where a device stands, `replace` gives a new board the
  place of an old one, and `forget` takes one board out
  ([CLI](docs/CLI.md#tavi-device)).
- Settings → **Hardware**, for an admin: add a device, let its boards in with a code,
  look at what each says it is and approve it, name it, say where it stands, and take
  it out ([WEB-UI.md](docs/WEB-UI.md#hardware)).
- `tavi device check-manifest <file>` checks a device's manifest, what a model of
  device declares of itself, as a server reads it, and prints its digest
  ([DEVICE-MANIFEST.md](docs/DEVICE-MANIFEST.md)).
- `tavi hub on`, `off`, `status` and `url`: use the web UI from the other
  devices of your home. While it is on, `tavi ui` also answers at this computer's
  addresses on the home network, and people sign in there with a name and a
  password. It is off until you turn it on, and `off` closes every address and
  signs everybody out. The pages are plain HTTP: use it on a network you trust.
- `tavi hub tailscale on`: the web UI at this computer's Tailscale name, over
  HTTPS, for the devices in your tailnet: away from home too, and with the
  microphone and the camera, which browsers switch off on a plain HTTP address.
- `tavi hub on --public-url` and `--trusted-proxies`: the hub behind an HTTPS
  reverse proxy of your own. Only that proxy is believed about whose request it
  passes on, and wrong passwords count against that device alone.
- Settings → Access, for an admin while the hub is on: every address Tavi opens
  at and whether it answers now, a QR code of it, what a plain HTTP address
  gives away, and switches for Tailscale and the home network. A sign-in older
  than 15 minutes asks for the password again.
- A guide to Tavi for the whole home ([FAMILY-HUB](docs/FAMILY-HUB.md)), and in
  `tavi doctor`, while the hub is on, how long a password check takes.
- Tavi on a phone's home screen: at an HTTPS address (Tailscale's, or your
  proxy's) the browser offers to install the web UI, with an icon and a window
  of its own.
- `tavi people list`, `invite`, `cancel-invite`, `role`, `reset-link` and `remove`:
  who uses this Tavi. An invite is a link that makes an account, once, within
  7 days, and its person chooses their own password. `reset-link` makes a link to
  choose a new password with, once, within an hour. What somebody removed left is
  erased after 30 days; until then `tavi people export` makes a copy for them.
- Settings → People, for an admin while the hub is on: invite someone with a link
  or a QR code, see who is signed in and where, change a role, send a link for a
  new password, and take someone out. The link opens a page where its person
  chooses a password and is in.
- Whoever you allow on a messaging channel is one of the people Tavi knows: Settings
  → Allowed people offers them by name, and an invite from Settings → People gives
  them an account with the chats and memory they already have. *This is me* there
  is whoever is signed in. `tavi channels link --principal` takes a name too. Allowing
  a sender as somebody else's account asks an admin for their password again, and
  nobody but the main admin allows one as the main admin.
- Sign in on another device, in the account button's menu: scan a QR code or type
  eight letters on the other device, then allow it from the first. No password to
  type; the code works once, for five minutes.
- Settings → My account, while the hub is on: your own name, language, time zone
  and password. Tavi speaks to each person in their own language and goes by
  their own zone; the ones in Settings → General are for whoever chose none.
  Settings has two groups then, You and Our home, and a member sees only You.
- In a household everyone approves what their own chats ask, and nobody else sees
  it. *Always allow* is a rule for your own chats, listed in Settings →
  Permissions, where a member removes theirs. A member's agent cannot use the
  computer's screen, camera and folders, or the device beside it.
- Share a chat with people of your home, while the hub is on: **Share** in its
  header adds them one by one or everyone, after saying that they will see what is
  already in it. The chats list has a Shared section, each message carries its
  sender's name, and what Tavi asks during somebody's turn is theirs alone to
  answer. Tavi leaves everyone's private memory out of a shared chat. Its owner
  takes people out or stops sharing, and anyone added by name can leave.
- `tavi browser clear-profile --everyone` clears every person's browser profile.
- Setup asks who will use Tavi: "Just me", or "My household", which makes your
  account and shows the addresses to open on your other devices. In
  `tavi onboard`, `tavi setup` and the web UI's Welcome. `tavi hub on --home`
  names your home on the sign-in page.
- A sign-in page and an account button in the web UI while the hub is on, and
  Settings → My devices: where you are signed in, with each device signed out
  from there at once.
- While the hub is on, only `tavi reset` in a terminal erases everything: Settings →
  General says so instead of offering it.
- `tavi service unit --ui`: a second unit that keeps the web UI running, so its
  sign-in page answers after a restart with no command typed. It runs
  `tavi ui --service`, which opens no browser, waits for the owner and always
  listens on the same port.
- `tavi people password <name>`: a new password for someone who forgot theirs.
- `tavi device add`, `list`, `rename` and `remove`: an ordinary Tavi serves up
  to 16 devices by name, each through a device endpoint of its own and in an
  ordinary chat of its own, titled with its name. What is said to a device can
  do what a typed message can, except use the camera, motion, device display
  and sensor tools. The reply is written to be read aloud, and the device approves
  nothing until you let it (`tavi device approvals`, below). `tools.voiceCore`,
  once set, limits what every device may use.
- A named device has one chat, for good. Once it was quiet for
  `voice.sessionIdleMs` (10 minutes; `0` never), the next thing said begins it
  afresh: what was said stays there to read and to search, the model starts
  without it, and approvals given for the chat end. It began a new chat each
  time before; those are still in the list, with their dates.
- A reminder set by speaking to a named device is said there when it is due, and
  shown in the app as before (`device.notice`, in device protocol 12). Done on
  the device takes it off the app's list, and later brings it back in 10
  minutes. One missed while the device was off is said when it returns.
- `tavi device approvals <id> on`: a named device with a screen asks for your
  yes there, and its buttons answer (`device.card`, in device protocol 13). It
  may approve changes to your own reminders and to-dos only, each shown whole
  on the card; the rest names the app. Cancelling a reminder or removing a to-do
  by voice is then asked about there every time. Off by default.
- A plain reminder in the words just said to a named device is set without
  asking, also after a web search in that chat, and shown on the device for a
  few seconds with a way to take it back.
- A reminder can be set a number of minutes from now ("in 10 minutes"), counted
  from when it is made, not from when it was asked for.
- `prices.quote`: with a Finnhub key of your own (Settings → General → Share
  prices, or `tavi credentials set finnhub`), the price of a US share, a fund,
  Bitcoin or Ethereum in one step. Asked to follow one, a named device keeps it
  on its screen, read every 15 seconds with no model call (`device.live`, in device
  protocol 12).
- `device brief`, in device protocol 11: a device with a small screen can ask
  for the short form of the reply it just said (a figure, a price and which way
  it went, the weather with a picture, a yes or no, a few words, a list or a
  choice). It is made after the reply, so the voice starts no later, and shows
  no figure that the reply or the turn's tools did not give.
- A Windows owner under `tavi serve --profile device` opens the device
  endpoint: a named pipe only its own account can open, published in
  `device.json`, in a folder private to that account. `tavi device setup`,
  `status`, `simulate`, `check-sidecar` and `serve --simulate` work there.
- `TAVI_SOCKET_DIR`: the folder an owner's socket is bound in, for a data
  directory on a drive that holds no sockets (exFAT) or with too long a path.
  `tavi remote connect` follows the owner's socket wherever it is.
### Changed

- The chat has no **Trajectory** view any more. A turn's steps are in the turn: the step count in an
  answer's footer opens them, a step that took half its turn or more says so, and an opened step
  names the model that asked for it. A chat read back shows what its record kept of each step
  ([Web UI](docs/WEB-UI.md#a-turns-steps)).
- The conversation is the chat's only view: the row of views above it is gone. The files a chat saved
  and the folder it works in are in the panel's new **Files** tab, which replaces the **Held files**
  view and the header's folder icon. A file waiting for review has **Keep** and **Reject** there, also
  after a new message left it behind, and the tab's badge counts the ones waiting
  ([Web UI](docs/WEB-UI.md#files)).
- The chat has no **Agents** view any more. An agent the chat handed work to is a card under the turn
  that started it, with what it is doing, its answer, **Stop** and **See what it did**; the header says
  how many are working ([Web UI](docs/WEB-UI.md#workers-in-the-conversation)).
- A chat's panel has three tabs, named in words: **Activity**, **Files** and **Setup**. What the
  **Schedule** tab held is **Coming up** at the foot of Activity. **Setup** holds **Instructions**,
  **Memory**, **Other chats** and **Details** as sections that fold, one open at a time. The switch
  that turns a chat's memory on or off moved from the chat's header to the top of Setup's
  **Memory**, where it says **Memory on** or **Memory off**; a private chat keeps its mark in the
  header. Shut, the panel is one button with a badge, the count of what waits in its tabs or a dot
  when something changed, in place of the rail of icons. The tabs' shortcuts are `Cmd+Alt+1` to
  `Cmd+Alt+3`, and an address or a remembered tab from before opens where its content is now
  ([Web UI](docs/WEB-UI.md#this-chats-panel)).
- `tavi device add` and `remove` take effect at once: a running `tavi serve`
  opens the device's folder, or closes it, with no restart. The devices served by
  name are kept in the database now. The list in `devices.json` is read once
  and left as it is.
- The agent works with the things of the person whose chat it is in, also for the
  people who write to it through a channel: `schedules.*` lists and changes only
  their schedules, `agents.*` reaches only their chats and workers, and a file is
  read, sent or uploaded by its id only when it is from one of their chats or they
  sent it.
- *Always allow* holds in the chats of the person whose chat it was said in. What
  you allowed always before now holds in your own chats; people who write to Tavi
  through a channel are asked about again. A rule made with `tavi permissions add`
  still holds for everybody.
- The agent's browser keeps a profile for each person. Yours stays as it was;
  the chats of people who write through a channel start with an empty one, signed
  in nowhere.
- The web UI's message box has a one-line placeholder: **Continue this chat…**,
  without the line about Enter and Shift+Enter under it. The keys are the same.
- Connecting an app on a page opened at a plain `http://` address of your network
  says where to sign in instead, before the provider refuses that address.

### Fixed

- The web chat no longer jumps under your finger. Scrolling up stops following an answer at once, and
  scrolling back down moves nothing by itself. It used to snap to the end from 96 pixels away.
- A long answer in the web chat stays at its start while it is written, with **Jump to latest** for the rest.
  The view used to run along to its end.
- Trajectory, Held files and Agents open at their top, not at their end, and the transcript comes back where
  you left it.
- On a phone, **Hide chats** is no longer covered by the button that shows the chat's panel.
- On a touch screen a tap leaves no tooltip over the page.
- On a phone, pulling a chat down past its top no longer reloads the page. Pulling from the header still does.
- On a narrow phone the chat's four views stay on one row, which scrolls sideways.
- An invite, a password link and a new device's code carry this computer's address in numbers, also on
  a page opened by its `.local` name, which many phones cannot look up. **Copy** works on a home's
  plain http address too.
- Forgetting a chat's history also erases the words its tools did things with, such as
  what a device was told to say. Which tool acted and when stays listed
  ([CLI](docs/CLI.md)).
- A recalled memory is shown to the model whole up to 600 characters, not 300:
  a way of eight moves with the reason for it was cut before its first move, so
  a robot that remembered it could not take it.
- `memory.propose` files a correction beside a kept fact or lesson, not in its
  place, when replacing it would lose figures no other memory holds: told that
  a way is blocked, a model replaced the memory of that way and its distances
  with it. A changed value ("now at 16:00") replaces as before, and so does an
  update that says the figures no longer hold.
- `memory.propose` sends an update back once when it only repeats the memory it would
  replace: told that a box blocks the way, a small model wrote the way round again over the
  memory of it and left the box out. A second try is filed as it comes.
- UI plugins' pages and app icons load in the web UI opened with
  `tavi device ui --listen`; they were refused there.
- Under `tavi serve --profile device`, Home is folded in the background once it
  has been quiet for `voice.sessionIdleMs` (10 minutes; `0` never), so the next
  thing said starts short. The setting was there, and the fold never ran. It
  waits for a turn that runs or needs your approval, and counts the quiet from
  the turn's end.
- A spoken answer gives the numbers it was given. The voice prompt asked the
  model to write them in words, which a small model misspells, above all in
  Bulgarian; it now writes digits (`tavi-voice-2`), and the device says them.
  Times, prices with the sign after the amount, dates, years, ranges, scores,
  minus signs and more units are read out as a person says them, and a
  Bulgarian number agrees with the word after it.
- A spoken answer from gpt-oss on `llama-server` is thought about briefly. The
  model was asked not to think by a switch it does not have; it is now sent
  its own (`reasoning_effort: low`) as well. So are its short background calls.
- A spoken turn and a short background call work with Qwen4 on `llama-server`.
  Its chat template refuses the two switches sent together, so every such call
  failed with an error 500. It is asked again with `enable_thinking: false`
  alone, and sent only that from then on.
- A chat goes on from what a local model has already read after a turn is
  stopped or talked over. The note that says so changed the start of the
  request, so the model read the whole chat again.
- `tools.voiceCore` takes `web_search` and `web_fetch`, which it refused as no
  tool ids.
- The web UI shows what was asked in a turn begun elsewhere (a device, a
  channel, another page) while the chat is open. It said "No prompt shown"
  until the page was reloaded. A chat opened after the owner restarted shows
  such turns too, each with what was asked, and offers the turns before them.
- A chat opened in the web UI while its turn runs shows what that turn was
  asked, above the answer as it comes. After the owner restarted, it also shows
  the turns before with their answers, not every prompt in one message, and
  what is typed waits behind the turn that runs instead of going to Home.
- The web UI shows what a device answered at once ("what time is it") in the
  chat, in its place among the turns, when the chat is opened and while it is
  open. The chat list counts such an answer as the chat's latest activity.
- `tavi device simulate` hears the reply of a turn whose utterance was cut off
  by the owner restarting, once it is sent again, and `check-sidecar` waits for
  the approval it asked rather than for a moment.
- `memory.propose` reads `updates` written as a list of one record id, or
  quoted again, as that id, so a model's replacement of a kept fact or lesson
  is filed instead of refused as a record that does not exist; more than one
  id is refused with a reason. A fact or lesson that names a kept record of
  the other kind is filed as that kind, with its end date moved over, since
  *Replace* writes into the kept record and a model often guesses the kind
  the other way round. An update is filed in the scope of the record it
  names, so one drafted as a chat note replaces the kept record and outlives
  the chat.
- The memory guidance tells the model to name the kept memory it replaces when
  the person says something has changed, and to say something was noted or
  saved only after `memory.propose` succeeded.
- A spoken turn that moves the device can finish the way: it is told to ask for
  every move at once, and while each move ends as asked it may take more steps,
  up to ten. A model that made the first move used to have the rest left out.
- `memory.propose` takes several ids in `updates`, and one approval replaces them
  all. A correction naming two memories used to be refused.
- A spoken turn that first searched memory, or whose proposal was refused as
  written, has one more step to save in. It used to say it would remember, and
  had saved nothing.
- When something is in the way of a move, the moves the model asked for after
  it in the same step are not run: they start from where the device never got.

## 0.6.1 — 2026-12-20

Fixes from the SER8 mini-PC re-test with local-only models: setup, voice,
devices, plugins, the installer and the web UI, plus TypeScript 7.1 and
tsdown 0.23.10 in the build.

### Fixed

- Plugins also marks Telegram, Mailgun and Gmail with the outside services
  they reach, and `tavi setup` in a terminal gives the service step's
  command with `--data-dir` when the owner uses another data directory, as
  Welcome does. A chat's steps view says "what went in" and "what came out"
  instead of "retained input/output preview" (SER8 UI-28, UI-12, UI-16).
- A spoken turn heard in another language than the workspace's is answered
  in that language: a Bulgarian question in an English workspace no longer
  gets an English reply. A spoken reply no longer reads out the runtime's
  bounds ("I can't make any more tool calls now", "I'm done for now")
  (SER8 DEV-18).
- `tavi tasks list` lists the tasks instead of looking for a task named
  "list"; `tavi display list` names a pairing code still waiting to be typed
  on a screen; `tavi ui --listen` on the address of an interface that is
  down (docker0 with no container) says so and lists the addresses that are
  up; `tavi sensor review` with nothing learned no longer tells a person to
  turn on learning that is already on (SER8 DEV-18).
- `tavi config set sensor.os` on a device's owner warns that it saves the
  setting but reads no desktop signals there, and `tavi doctor` on a device
  profile shows video on without FFmpeg as a note with how to turn it off,
  not as a failure (SER8 DEV-18).
- On a setup where every model connection is local only, Welcome's web
  search step offers SearXNG first and says where search queries go: the
  chosen provider receives each one, so they leave the computer even though
  the models do not. Plugins marks a built-in that sends what it is asked to
  outside services, such as flight search's "reaches kiwi.com, google.com"
  (SER8 UI-11, UI-28).
- Welcome's **Keep Tavi running** step, and the Setup checklist on Home,
  give the command for the owner that is running: `tavi setup service
  --data-dir <dir>` when it uses a data directory other than the default,
  and on WSL2 the note on keeping the distribution running (SER8 UI-12).
- An idea on Welcome's last step that uses the web says when no web search
  provider is set up: Tavi can open pages it is given but cannot search for
  them until one is added in Settings → Web search (SER8 UI-14).
- Welcome's last step, and its done page, name the steps not set up yet and
  where to finish them later: the Setup checklist on Home, or `tavi setup`
  in a terminal. Before, *Try it* left Welcome without a word on what was
  skipped (SER8 UI-15).
- A chat's running turn says whether it is waiting for the model ("Waiting
  for the model…") or writing ("Writing…"), not only "Working…": a busy
  local server can hold a turn for minutes before its first word, and the
  page now shows that wait apart from the reply streaming. The person's saved
  name stays one line of at most 80 characters, and is quoted as data where
  it reaches the model (UI-23).
- Opening or reloading the web UI draws the app's frame — header, sidebar and
  main column — at once, with "Connecting to the owner…" inside it, instead
  of a bare line on an empty page (UI-30).
- The chats list says a finished chat is working as soon as its next message
  is sent, and how that turn ended once it does, instead of keeping
  "completed" until the list is read again (UI-32).
- A message's attached files stay on it after a reload or when the chat is
  opened again: the owner keeps their names with the message and its saved
  turn, and the chat shows them as it did when sent (UI-36).
- On Linux, a `sandbox.run` whose output lists the sandbox's placeholders for
  protected names (`HEAD`, `mise.toml`, `lefthook.yml`, …) that are not on
  disk says so in its result's `placeholders`, so a listing is not read as
  files the folder has. The protection itself is unchanged.
- A device says the first turn it starts in Home after the owner restarts.
  The turn ran and was saved, but the device was told nothing of it and
  `tavi device simulate` waited out `--within`.
- The time zone picker (Welcome, and Settings → General) opens on its
  search box, so typing a city filters the list at once.
- Settings → Models role dialogs count in their search box the models
  they list ("Search 1 model"), not every model the connections found.
- A chat's retry after its conversation was folded says "Retried:" and the
  reason, not "Retried on another model" for the same model; and a request
  too long for the model's window because of a picture says so, and to use
  a model with a larger context or send a smaller picture, not /compact.
- The note "Only this chat runs …" after picking a model in a chat's
  composer stays under that chat; other chats and New chat no longer show it.
- "Read aloud" under a reply reads its words, not its Markdown: no
  asterisks, backticks, code fences, link addresses or heading marks.
- The Vision role picker in Settings → Models lists only models that read
  images, each marked "image", not the text-only chat models.
- `tavi config set voice.hints` names the hint it refused and why (an
  everyday word as a mishearing, words that give orders, a phrase given
  twice), instead of the format's message for a list that is well formed.
- `tavi models set-role` checks the model against the role as the web UI
  does: the embedding role refuses a chat model and any `--fallback`, the
  other roles refuse an embedding model, and `vision` warns on a model with
  no sign it reads images.
- `tavi device simulate` waits as long as the workspace's local chat model
  may take to begin a reply (its connection's first-byte wait), not 60 s,
  when no `--within` is given; Ctrl-C ends it with the transcript written.
- An approval card in a chat that read untrusted content says where it came
  from: "from what the device's camera read" for a camera picture, not "from
  the web or a document"; the untrusted mark itself is unchanged.
- `tavi device status` counts fast intents apart from the model's turns, with
  how long their answers took.
- `tavi service unit --model-server` warns when something already listens on
  the server's port; a device owner's unit rendered with `--device-dir` and
  no `--user` says why it is a system unit running as `tavi`.
- DEVICE.md lists `decide` among the checks an unattended `check-sidecar`
  run against `tavi device simulate` skips.
- `tavi doctor` over SSH on Windows names the OpenSSH logon as the reason it
  cannot reach the owner, as `tavi run` does.
- `tavi serve` with a data folder (or `TAVI_DEVICE_DIR`) whose socket path is
  too long exits 2 before writing anything into it.
- A `tavi run` with no owner running writes its info log lines to the data
  folder's log file (`tavi logs`); only warnings and errors reach the
  terminal, as readable lines.
- `tavi plugins available`: core's size on disk is measured, noise is judged
  per measurement, and every machine shows the same tool-schema tokens.
- `tavi channels types` with no channel pack says so; `tavi mcp list` without
  the mcp pack says how to install it; `tavi --help` marks the commands that
  need a pack.
- Memory's *Search quality* and its *Index now* sit in view on the Center →
  Soul & memory settings card, no longer folded under *More*; Settings →
  Models and Welcome name that place.
- Attaching a photo to a chat whose local model reads no pictures, with no
  model set for the vision role, says the model won't see it and links to
  Settings → Models.
- The Trajectory view says what it shows in plain words ("This turn took
  1m 05s", "3 steps, 12.4s") instead of "known tool time" and "Emphasis marks
  at least 50% or 75%".
- Welcome's "Understand voice messages" step works on Linux again: its seven
  setup commands no longer fail the owner's answer (which allowed four), so the
  page lists them instead of "The owner's models answer could not be read".
- `tavi setup` run again after its model check timed out or the provider
  failed reuses the connection it made, instead of adding `custom-2` beside it;
  the timeout it reports is the connection's own first-byte wait (15 s when you
  set 15), not 20 s.
- `tavi setup voice` on Linux, with FFmpeg and whisper.cpp already there, asks
  only to fetch the speech model: no more "Homebrew installs what is missing".
- A reply that is not an event stream (an HTML page, bytes) is reported as
  unreadable, naming how it began, instead of "the model returned nothing,
  which usually means it declined"; a stream that sends its headers and then
  nothing ends with "accepted the request and then sent nothing until the
  connection timed out" instead of "Failed to process successful response".
- A `sandbox.run` card names a credential file the command reads (Tavi's own
  `credentials/`, `~/.ssh`, `~/.aws/credentials`, `~/.netrc` and the like)
  beside "reaches the network".
- llama.cpp calls report their reasoning tokens (counted from the streamed
  reasoning, which llama-server reports no count of); they were always 0.
- A local embedding model's first memory recall after the owner starts waits
  up to 20 s for the model to load, instead of falling back to words at 5 s.
- Ideas word their cards on the default model when Fast is left on "Uses
  default", as Settings says, instead of "Until a fast model is set…".
- A picture sent to a model on this machine is shrunk to 1,024 px on its longer
  side by the owner (turned upright from its EXIF orientation), wherever it was
  stored from: a full photo no longer overflows a small local vision model's
  context. A larger GIF or WebP the owner cannot shrink is not sent to it.
- The Vision role's description no longer comes back empty with a thinking
  model such as Qwen3.5-2B: `tavi setup vision`'s server, and llama.cpp written
  as `127.0.0.1` rather than `localhost`, are asked not to think, as the
  llama.cpp preset was. When the bound model still gives nothing, the chat says
  that model answered nothing instead of asking you to bind one.
- A device camera's picture is described as "taken by this look", with a note
  that an earlier look's picture is not shown again, instead of "now": a few
  looks later a small model read the old "now" as a picture it could not see.
- A model no longer names itself in replies nobody asked about ("I'm
  GPT‑OSS‑20B."): each call's note of which model it runs is now a fact to look
  up when asked, and a spoken turn is not given it at all.
- Under Bun, `tavi serve --low-memory` (and `--profile device`) no longer
  refuses a data directory that was served before as "already owned by
  another process": the `bun:sqlite` adapter finalizes its statements before
  closing, so a released ownership lock is let go.
- `tavi service unit` run as a normal user (not root, not under `sudo`) with
  no `--user` renders a user unit that runs as you, and says so, instead of a
  system unit for a `tavi` account whose set-up comment would hand your data
  directory to it. A system unit whose data directory, Node.js or tavi lies in
  another account's home warns instead; a user unit's `--after-unit` warns that
  it cannot wait for the model server's system unit; `--model-server llama`
  refuses a `--server-arg` of `--port` or `--host`, and warns of a model in a
  home folder; the `.wslconfig` hint of `tavi doctor` and `tavi service unit`
  is left out when the file already keeps WSL2 running.
- On Windows over SSH, `tavi serve` says at start that no client in that
  session can reach its pipe (it denies network logons), and a client refused
  with `EPERM` names that cause. `sandbox.run` refused in Session 0 says
  nothing ran, and its Windows description no longer suggests POSIX `mktemp`.
- A data directory or device folder whose socket path is too long is refused
  before the owner starts anything, naming the socket path.
- `tavi serve --help` no longer says the owner refuses to start on Windows;
  docs/WINDOWS.md says the `device` install profile is `core` only.
- Device: "mute yourself" mutes the owner too, so the next utterance is
  refused even when the sidecar does not report `mute.on`; "unmute yourself"
  says the microphone is already on rather than "I'm listening.".
- Device: after a barge-in or a stop, the screen and the head no longer go
  back to speaking for a chunk of the stopped turn, and each turn's chunk ids
  differ (Home's task never changes).
- Device: `/display/` is served to a browser or board that sends no Fetch
  Metadata; `simulated-clock.json` lives in `<data-dir>/device-state`, not the
  device folder, and `tavi device simulate-clock --reset` goes back to real time.
- Device: `tavi device status` shows the mute switch, the board's load (and
  whether a test forced it) and the controller's taps, tilts and pickups; a
  sensor reading whose data its kind does not carry is `bad-data`, apart from
  an `unknown-kind`; speech ignored for its direction is counted once per
  thing said; a turn's logged end is never before its first words, and a
  "Still working on it." phrase is not taken for them.
- Device: a motion approval says the move ("Turn 30° to the right"), not
  "Run motion.turn"; what the camera reads (a QR code) is labelled as the
  device's, not "a download"; no empty chunk is sent; arrivals read "the
  device's sensors noticed", whichever sensor it was.
- Device: recognition-hint updates reach a sidecar at device protocol 10 again
  (the push carried a field its schema refuses).
- `tavi chat --private` (and `--no-memory`, `--draft`) no longer opens on Home:
  Home's history is not shown, and the first message starts the private chat at
  once rather than waiting behind Home's running turn.
- A `tavi run` (or any new chat from the canvas or `tavi chat`) whose message
  opens with `@name` runs as that agent, the mention taken off, as a channel's
  message does. A model that may start workers is told the workspace's agent
  ids, and the card for the built-in worker reads "Start a worker".
- Pasting a document-sized block into `tavi chat` is taken in about a second
  rather than minutes: the prompt line draws only its tail.
- Text-mode `tavi run` prints an answer the runtime gave in place of the
  model's (a turn out of steps, a reply that held nothing) instead of ending on
  a blank line. `tavi abort` and Esc are documented as ending the turn
  `stopped`.
- On Linux, docs/SANDBOX.md says that a protected name a folder lacks shows as
  an empty read-only placeholder while a command runs. (`sandbox.run`'s
  description does not: on Linux the extra sentence took it past a tool
  description's 2,000 characters, and the owner would not start.)
- Web UI: a failed chat is listed under "Failed · day", not "Completed"; the
  Model retirements (Rhumb) card is hidden when every connection is local; the
  Plugins page shows no "Built in · 0" while it loads, and `tavi.sensors` no
  longer reads "loads at next start"; Welcome's time zone is a searchable
  picker; the trajectory counts a running turn's time; the page shows the mark
  before its bundle has run; a chat that read an attached file says a file you
  attach counts as untrusted too.
- A task summary the model wrote as broken JSON no longer shows `\"` for a
  quote in Activity.

## 0.6.0 — 2026-12-15

Tavi runs natively on Windows 11 (x64 and ARM64) without WSL2, ships
installable capability packs with rollback, and adds board/device sensors
and model-server units.

### Upgrading

- An install from before packs keeps everything: the installer counts an
  install without `$TAVI_HOME/app/.tavi-install.json` as full, so its first
  upgrade installs every pack, and the data directory (settings, channels,
  which plugins are on) is not touched. To slim it, `tavi plugins available`
  lists the packs with their size and measured cost, and `tavi plugins remove
  <pack>` takes one out (with `tavi serve` stopped, or `--restart` under its
  service unit); a removed pack's plugin shows as `not installed` and keeps
  its saved settings. Rerunning the installer with
  `TAVI_INSTALL_PROFILE=device TAVI_PACKS=…` starts again from core and the
  packs named, and `tavi plugins install --rollback` undoes the last change.
  See [Upgrading to packs](docs/OPERATIONS.md#upgrading-to-packs-and-slimming-an-install).
- An upgrade keeps the install it replaced in `$TAVI_HOME/app.old`, and the
  first start of a release that migrates the database copies it first to
  `<data-dir>/backups/pre-migration-<id>/`. Running the installer with
  `TAVI_ROLLBACK=1` puts the install before back, downloading nothing. See
  [Going back to the release before](docs/OPERATIONS.md#going-back-to-the-release-before).
  Owner units stop restarting a release that fails five times in ten minutes
  (`StartLimitBurst=5`, `StartLimitIntervalSec=600`).
- A device owner keeps its mute switch, what it learned and its logs in
  `<data-dir>/device-state` instead of the device folder, which may be in
  `/run` and emptied at boot; it moves them there at its first start. A
  device muted before a reboot is now still muted after it, and a switch
  file that cannot be read counts as muted.
- The CLI no longer carries a copy of the web canvas (`ui-dist/`): `tavi ui`
  serves the `web-ui` pack's `@tavi/canvas` only. The prebuilt installer
  installs it with a full install, so nothing changes there. A core-only
  install has no web UI until `tavi plugins install web-ui`; one made with
  `npm` from the CLI's tarball alone has none until `@tavi/canvas` is
  installed beside it (`tavi plugins install web-ui` prints the command).

### Added

- Native Windows 11 support (24H2 build 26100.9278+, 25H2 26200.9278+, or
  26H2 26300.9550+; x64 and ARM64), with no WSL2 or Ubuntu required:
  - One-line PowerShell installer (`install.ps1`) that verifies every file
    against `SHA256SUMS`, installs into `%LOCALAPPDATA%\Programs\tavi\app`,
    writes `%LOCALAPPDATA%\Programs\tavi\bin\tavi.cmd`, and supports
    `TAVI_INSTALL_PROFILE`, `TAVI_PACKS`, `TAVI_ROLLBACK=1`, and offline
    installs (`tavi plugins install/remove`).
  - Microsoft MXC BaseContainer sandbox (`@tavi/sandbox-windows`) for shell
    commands, local MCP servers, plugin workers, and PDF/video children in
    interactive desktop sessions (Session 1+), failing closed on unsupported
    builds, Windows Server, Session 0, and brokered credential injection.
  - Private named-pipe IPC for `tavi serve` proven against a second Windows
    account in CI, owner-only NTFS ACLs, Windows Credential Manager key
    storage, Job Object containment, and Task Scheduler logon tasks
    (`tavi service unit --kind task`).
  - PowerShell shell execution (`pwsh.exe` or Windows PowerShell 5.1) behind a
    fail-closed approval reader with `pwsh:` subject isolation and
    `-EncodedCommand` hard-deny. See [docs/WINDOWS.md](docs/WINDOWS.md).
- `tavi service unit --model-server <llama|ollama>` renders a unit for the
  board's model server: its own account, on loopback at the port the setup
  preset reads, `Restart=always` (until 5 failed starts in 10 minutes), the
  default OOM score (killed before the owner and the sidecar), and ordered
  before the owner's unit, which names it with `--after-unit`. See [CLI.md](docs/CLI.md#tavi-service).
- Sensor kinds for the parts real boards carry: `range.distance` and
  `range.cliff` (time-of-flight, ultrasonic and lidar rangers, cliff
  sensors), `motion.tilt`, `motion.tap` and `motion.fall` (an IMU),
  `presence.targets` (a radar's tracked people, as distances and angles), and
  `power.battery` (the board's own fuel gauge); `env.reading` takes
  `pressureHpa`. They inform the world state and `sensors.snapshot`, and
  `tavi config set sensor.onTap "<instruction>"` lets a tap start a turn as a
  wave does. A motion controller's `tap` and `tilt` telemetry, dropped
  before, now count, and the controller's obstacle, tilt, tap, pickup and
  battery are read into the same facts as the sidecar's kinds.
  `tavi device simulate-controller --tap-after <ms> --tilt-after <ms>`
  simulates them, and `tavi device check-sidecar` advises when a ranger or a
  radar sends faster than it should. The schemas and vectors in
  `docs/schemas/` carry the new kinds; no protocol version changes. See
  [DEVICE.md](docs/DEVICE.md#what-the-device-sees).
- `tavi inspect` shows what the running owner is doing, as ids and numbers:
  each run as it opens, what each model call was given and what it cost, the
  memory a turn used and proposed, a turn's label changing, heartbeat ticks,
  routine runs, and on a device its sensor decisions, spoken turns' timings
  and load. `--task`, `--kinds`, `--count` and `--format json` (one event per
  line) narrow it; `tavi inspect snapshot` answers what can be read without
  having watched. The feed carries no words a person or a model wrote, names
  by id only the memory your own memory page shows, opens on the owner's own
  socket only (the device socket and the `tavi ui` bridge refuse it), and
  costs nothing while nobody watches. Exit `4` with no owner running. See
  [INSPECT.md](docs/INSPECT.md).
- A device kit for implementations outside this repository:
  - the device, motion and display contracts as JSON Schema in
    `docs/schemas/`, with accept and reject vectors that Zod and a second
    validator (ajv) agree on, wire vectors for the motion line and
    `device.sock`, and the framing, limits and handshake written down;
  - the motion realiser as a reference in `@tavi/contracts`, with its vectors
    written by a script;
  - `tavi device check-sidecar`, which checks a sidecar against the device
    endpoint from the owner's side and exits `4` when it does not conform
    ([DEVICE.md](docs/DEVICE.md#conformance)), and `--partials` on `tavi
    device simulate`;
  - a release archive, `tavi-schemas-<version>.tgz`, listed in `SHA256SUMS`,
    with the schemas and the motion and display vectors.
- `tavi serve --simulate` (or `TAVI_SIMULATE=1`) under `--profile device` lets
  a test force the board's load with `tavi device simulate-qos <level>`;
  `tavi doctor` and `tavi device status` say when it is on.
- Under `--simulate`, `tavi device simulate-clock --set <time> | --advance
  <ms>` steps the owner's clock: the prompt's local time, quiet hours,
  debounce, caps and relearning follow it, and `tavi sensor review` stamps a
  reset in the same time. The device endpoint refuses it.
- The due-work planner waits at most the longest timer Node keeps, and plans
  its ticks again when the wall clock goes back.
- `tavi sensor review --relearn` learns again now, with no owner needed, and
  prints the replay gate's scores for the lessons in use and the candidate;
  `--dry-run` adopts nothing, and `--adopt <file>` judges shifts from elsewhere
  through the same gate, refusing one for an alarm.
- `tavi config set sensor.learn frozen` keeps using what the decision model
  learned and stops learning in the background; `tavi sensor review
  --relearn` still learns on request.
- The replay that judges a lesson leaves out the answers before a reset, as
  learning does; guardrails are still checked on every decision.
- `device.sock` has a protocol version of its own, taken in a range (today 9
  to 9), and the discovery file names both ends of it.
- Two owners can run on one computer, each with a data directory and a device
  folder of its own: an owner started on a folder another owner is serving is
  refused before it touches anything there, and a socket path too long for a
  unix socket is refused at start with its length.
- A built-in plugin whose package is not installed is shown as `not
  installed`: in `tavi plugins list` and `show`, in `tavi doctor` (which lists
  the missing packages and says how to install each), and in the web UI's
  plugin settings, which offers no setup for it. `tavi plugins enable` refuses
  it, onboarding and `tavi channels add` do not offer its channel, and the
  router reports it as not installed. A full install has every package, so
  nothing changes there yet.
- Plugin authoring is a pack of its own: the bundler `tavi plugins validate`
  runs a plugin's `register` with (rolldown) is now an optional package of the
  CLI. Without it, `validate` prints `Plugin authoring is not installed.
  Install it with: tavi plugins install authoring` and exits `4`. The
  prebuilt installer adds it, so a full install is unchanged.
- The terminal UI is a pack of its own: Ink and React, which `tavi chat` and
  onboarding's prompts at a terminal use, are now optional packages of the
  CLI. Without them, `tavi chat` prints `The terminal UI is not installed.
  Install it with: tavi plugins install terminal-ui` and exits `4`, and
  onboarding asks its questions as plain lines. The prebuilt installer adds
  them, so a full install is unchanged.
- Home sensors are a pack of their own: `@tavi/plugin-sensors`, the Home
  Assistant, MQTT and Matter sources behind `tavi.sensors`, is no longer a
  dependency of the CLI. Without it, `tavi plugins list` shows `tavi.sensors`
  as `not installed`, `tavi plugins enable tavi.sensors` says how to install
  it, and the owner keeps the home systems and listed cameras saved but reads
  none of them. The prebuilt installer installs every packed package, so a
  full install is unchanged.
- Model routing is a pack of its own: `@tavi/plugin-router`, the Jev provider
  behind `tavi.router`, is no longer a dependency of the CLI. Without it,
  `tavi plugins list` shows `tavi.router` as `not installed`, enabling it or
  selecting it with `tavi router set-provider` says how to install it, and
  `tavi router status` reports the provider `not-installed`; chats run on their
  own models as with routing off, and the routing settings stay saved. The
  prebuilt installer installs every packed package, so a full install is
  unchanged.
- The guard mod is a pack of its own: `@tavi/plugin-guard`, the check behind
  `tavi.guard`, is no longer a dependency of the CLI. Without it,
  `tavi plugins list` shows `tavi.guard` as `not installed` and
  `tavi plugins enable tavi.guard` says how to install it. A guard turned on
  before its pack was removed fails closed: every shell command asks first,
  or is refused where nobody can approve, saying how to install the pack or
  turn the guard off, and `tavi doctor` warns that it is on but not
  installed. The prebuilt installer installs every packed package, so a full
  install is unchanged.
- MCP servers and flight search are packs of their own: the MCP SDK, AJV and
  undici (the `mcp` pack) are now optional packages of the CLI, and
  `@tavi/plugin-flights` (the `flights` pack, which needs `mcp`) is no longer
  a dependency of it. Without `mcp`, adding, importing, probing, reviewing
  or signing in to a server prints `MCP servers are not installed. Install it
  with: tavi plugins install mcp` (`tavi mcp` exits `4`); the owner starts no
  server and offers no MCP tool, keeps every saved server, and lists each as
  `unavailable` with that reason, as `tavi mcp list` and `tavi doctor` do.
  Listing, logs, `on`/`off`, signing out and removing still work: the
  sign-in is deleted here without asking the server to revoke it, and the
  command says so. Without either pack, `tavi plugins list` shows
  `tavi.flights` as `not installed`, and `tavi plugins enable tavi.flights`
  says what to install (the `mcp` pack, when only it is missing). The
  prebuilt installer adds them, so a full install is unchanged.
- The Telegram channel is a pack of its own: `@tavi/plugin-telegram` (with
  `@tavi/channel-kit`, which the channels share) is no longer a dependency of
  the CLI; its descriptor is built in. Without it, `tavi plugins list` shows
  `tavi.telegram` as `not installed`, enabling it says how to install it,
  `tavi channels types` does not offer Telegram, and `tavi channels add
  telegram`, and changing a saved bot's settings or secrets, testing or
  pairing it, print `tavi.telegram is not installed. Install it with: tavi
  plugins install tavi.telegram` and exit `4`. A saved bot stays saved,
  listed as stopped with that reason (and in Connected apps), can be turned
  off and on, and can still be removed; no channel plugin can take the
  `telegram` provider id meanwhile. The owner starts and serves chats
  without it, and `tavi doctor` names the saved connections that stay
  closed. The prebuilt installer installs every packed package, so a full
  install is unchanged.
- The Gmail channel is a pack of its own too: `@tavi/plugin-gmail` is no
  longer a dependency of the CLI; its descriptor is built in. Without it,
  `tavi.gmail` is `not installed` and Gmail is gone from `tavi channels
  types` and Connected apps' Discover, as Telegram is without its pack.
  `tavi channels add gmail`, and signing a saved account in (`connect`, or
  **Connect with Google**), changing its settings, its OAuth client, testing
  or probing it, print `tavi.gmail is not installed. Install it with: tavi
  plugins install tavi.gmail` and exit `4`. A saved account keeps its
  settings, its Google sign-in and its place in Google's shared grant (signing
  another Google app out does not revoke it at Google meanwhile); it is
  listed as stopped with that reason, can be turned off and on, and
  `disconnect` and `remove` still work, deleting its token here only and
  saying it was not revoked at Google (Settings → Channels says so too).
  Changing Google's OAuth client meanwhile signs it out here, to be connected
  again once the pack is back, and says so. An email trigger on it can still
  be turned on but does not fire, which turning it on, `tavi schedules show`,
  the schedule's page and `tavi doctor` say.
- The Mailgun channel is a pack of its own as well: `@tavi/plugin-mailgun` is
  no longer a dependency of the CLI; its descriptor is built in, and no
  package the CLI installs reaches `@tavi/channel-kit` any more, so the
  prebuilt installer installs it beside the CLI with the channels' packs.
  Without the pack, `tavi.mailgun` is `not installed`, Mailgun is gone from
  `tavi channels types`, and `tavi channels add mailgun`, changing a saved
  connection's settings, its API key or signing key, testing or probing it,
  print `tavi.mailgun is not installed. Install it with: tavi plugins install
  tavi.mailgun` and exit `4`. A saved connection keeps its settings and both
  keys, is listed as stopped with that reason, can be turned off and on, and
  can still be removed; no channel plugin can take the `mailgun` provider id
  meanwhile. Its webhook is not served: the ingress does not listen for it,
  and when it listens for something else a delivery to it is answered `404`
  without its body being read, as for an unknown connection, while the
  owner's log says why, at most once an hour per connection. An email trigger
  on it does not fire, which turning it on, `tavi schedules show` and
  `tavi doctor` say.
- Turning a saved connection of a built-in channel whose pack is missing off
  or on is no longer refused when the client sends a setting's default (a
  Mailgun connection's region) that the saved connection left out.
- Desktop control is a pack of its own: `@tavi/plugin-desktop`, the macOS
  helper's bridge behind `tavi.desktop`, is no longer a dependency of the
  CLI. Without it, `tavi plugins list` shows `tavi.desktop` as
  `not installed` and `tavi plugins enable tavi.desktop` says how to install
  it. One turned on before its pack was left out is not composed, no
  `desktop.*` tool is offered, the workspaces' granted apps stay saved, and
  `tavi doctor` warns that it is on but not installed. The prebuilt installer
  installs every packed package, so a full install is unchanged.
- The daily brief is a pack of its own: `@tavi/plugin-collectors`, the
  collectors and report tools behind `tavi.collectors`, is no longer a
  dependency of the CLI. Without it, `tavi plugins list` shows
  `tavi.collectors` as `not installed` and `tavi plugins enable
  tavi.collectors` says how to install it. On, as it is by default, it is not
  composed, none of `projects.get`, the per-source collectors,
  `collect.daily`, `reports.generate` or `reports.history` is offered, the
  projects and the report history stay saved (`tavi projects`,
  `tavi reports` still read them), and `tavi doctor` lists the pack as
  missing, without a warning, since an install may leave it out by choice. A
  full install is unchanged.
- Video understanding is a pack of its own: `@tavi/plugin-video`, the decoder
  and analysers behind `tavi.video`, is no longer a dependency of the CLI, and
  the owner loads it only while `tavi.video` is on. Without it,
  `tavi plugins list` shows `tavi.video` as `not installed` and
  `tavi plugins enable tavi.video` says how to install it. On, as it is by
  default, it is not composed and no `video.*` tool is offered;
  `audio.transcribe` still answers a voice message, saying the audio arrived
  and how to install the pack, as do voice setup (`tavi setup voice`) and
  `tavi models probe --video`; and `tavi doctor` lists the pack as missing,
  without a warning, since an install may leave it out by choice. With
  `tavi.video` turned off, voice setup (`tavi setup voice`) now refuses and
  says how to turn it on, instead of installing FFmpeg and whisper.cpp. A
  full install is unchanged.
- PDF reading and writing is a pack of its own: `@tavi/plugin-pdf`, the
  engine behind `tavi.pdf` and the OCR add-on, is no longer a dependency of
  the CLI, and the owner loads it only while `tavi.pdf` or `tavi.video` is on,
  or when a picture's text is first read. Without it, `tavi plugins list`
  shows `tavi.pdf` as `not installed` and `tavi plugins enable tavi.pdf` says
  how to install it. On, as it is by default, it is not composed and no
  `pdf.*` tool is offered; video's contact sheets are drawn without their
  time labels; reading a picture's text (desktop control's Bulgarian screen
  text, a camera's) and video's `pdf-ocr` analyser say how to install it; and
  `tavi doctor` lists the pack as missing, without a warning, since an install
  may leave it out by choice. A full install is unchanged.
- Web browsing is a pack of its own: `@tavi/plugin-browser`,
  `@tavi/plugin-browser-view` and `@tavi/plugin-site-skills`, behind
  `tavi.browser`, `tavi.browserview` and `tavi.siteskills`, are no longer
  dependencies of the CLI, and the owner loads them through the same check
  as the other packs. Without them, `tavi plugins list` shows the three as
  `not installed` and `tavi plugins enable` says how to install them. On, as
  they are by default, none is composed: no `browser.*` tool or browser
  worker is offered, while `web_fetch` still is (unsigned, with a warning in
  the log when an agent signature is configured); the canvas has no live
  view; `reports.generate` stores the daily brief as Markdown, saying a
  rendered (PDF) copy needs the browser and how to install it, and a
  routine's run keeps its in-app report and says why it has no PDF; clearing
  the browser profile on a running owner says how to install it; and
  `tavi doctor` lists the pack as missing, without a warning, since an
  install may leave it out by choice. A full install is unchanged, but for a
  routine whose PDF could not be rendered because Playwright or its Chromium
  is missing: its run's note now says which, and how to install it.
- Nothing names a tool of a pack that is not installed. The agent's runtime
  notes and tool descriptions, `tools.search`'s list of what waits behind it,
  and what a tool says when it points elsewhere (`artifacts.read` and
  `fs.read` on a PDF or a video, `audio.transcribe` on a video, `web_search`'s
  pointer to `news.search`, `findings.*` on `browser.extract`) are read from
  the tools registered, so a missing pack's tools are simply not named. A
  routine whose research tools name one is refused when it is saved and when
  it is run, and its setup check says the same: `This routine researches with
  news.search, which needs the collectors pack, which is not installed.
  Install it with: tavi plugins install collectors`. A skill whose `allowed-tools`
  name one is refused at `tavi skills import`, and `skills.read` tells the
  agent which pack it needs rather than loading it. `tavi browser live`
  without the browser pack says how to install it, rather than finding no
  sessions, and a missing Chromium's hint is the browser pack's own
  (`npx playwright install chromium`).
- The web canvas is a package of its own: `@tavi/canvas` (the `web-ui`
  pack, renamed from `@tavi/ui`) packs the canvas's build and is installed
  beside the CLI, which serves it from there. Without it, `tavi ui` prints
  `The web UI is not installed. Install it with: tavi plugins install
  web-ui` and exits `4`; `tavi serve` still starts, says once in its log
  that the canvas is not installed, and offers no plugin's UI. The prebuilt installer installs every packed package, so a
  full install is unchanged.
- A release lists its packs: `packs.json`, beside the tarballs and checked in
  `SHA256SUMS`, names each capability pack's title, kind, tarballs (file,
  version, SHA-256, packed and unpacked size), the third-party packages it
  alone brings with their ranges and installed size, what it needs and uses,
  the platforms it runs on, and the `device` and `full` install profiles. Its
  run-time cost (memory, start-up, first-turn tool-schema tokens) is copied
  from the committed capability ledger, per platform measured, and is empty
  where nothing was measured. The CLI carries its own copy in
  `dist/packs.json`, without tarball names or digests, so it knows the packs
  offline. The schema is `PackManifestSchema` in `@tavi/contracts`.
- The prebuilt installer installs the packs you choose:
  `TAVI_INSTALL_PROFILE=device` is Tavi's core alone, `full` (the default)
  every pack, and `TAVI_PACKS` (such as `pdf,telegram`) adds packs, each
  installed with the packs it needs and core always; on a first install,
  `TAVI_PACKS` alone is core and those packs. A pack the release does not
  have is refused with the list of the ones it has, and a pack that does not
  run on this platform is left out. It downloads only those packs' packages,
  checks `packs.json` against `SHA256SUMS` and each package against both, and
  runs no package's install script (`npm install --ignore-scripts`;
  better-sqlite3 and koffi ship prebuilt). It records what it installed in
  `$TAVI_HOME/app/.tavi-install.json`, and an upgrade installs the same packs,
  all at the new version, plus any `TAVI_PACKS` names (an install from before
  the file is counted as full; a file that cannot be read stops the upgrade).
  `TAVI_PROFILE`, the runtime's device preset, does not choose packs. One
  install into a home runs at a time, and one stopped between its two renames
  is finished or undone by the next run. Playwright and Chromium come only
  with the `browser` pack. A release without `packs.json` is refused: install
  it with its own installer.
- Packs are added and removed from the command line, in an install the
  prebuilt installer made. `tavi plugins available` lists every pack of this
  release: installed or not, enabled or not, its size on disk, its measured
  cost with the platform and date (`not measured` when there is none, never
  zero) and the packs it needs (`--format json`, `--from` for another
  release's). `tavi plugins install <pack>` (or a built-in plugin's id, such
  as `tavi.pdf`) installs the pack with every pack it needs and `tavi plugins
  remove <pack>` takes one out (never core, nor a pack another installed pack
  needs), by the installer's steps: the release's `packs.json` checked against
  `SHA256SUMS` and each package against both, the packages installed into a
  copy of the app with no install script, the copy checked to run (`tavi
  --version`), then synced to disk and swapped in; a failure leaves the app
  as it was. `tavi plugins install
  --rollback` brings the install before back. `--from <dir|url>` and
  `--offline` install from a release folder or the cache (offline, a pack
  that pulls packages from npm's registry needs them in npm's cache); a
  release of another version is refused. Neither runs while a `tavi serve`
  runs from the install, checked again just before the swap, nor when the
  processes cannot be listed, unless `--restart`, which stops one run by a unit
  from `tavi service unit` (`TAVI_SERVICE=1`) after the change for its service
  manager to start again. A source checkout answers that every pack
  is present (and refuses an id it does not name), a package manager's
  install which command to use, an install from before the installer's
  marker to run the installer again. On Windows the same commands change
  packs. The installer now keeps the
  packages it installed in `$TAVI_HOME/cache`, by digest, with the release's
  `packs.json` and `SHA256SUMS`, always the copy it just verified. A plugin
  folder named like a pack, here in the current directory, is installed as
  that folder.
- The installer and `tavi plugins install|remove|--rollback` no longer run
  `sync`, which flushes every mounted filesystem and can hang on one stuck
  mount: they fsync only the new install, and go on with a warning if that
  has not finished after 120 s.
- The release gate (`pnpm run test:release`) installs both shapes of a
  release: the full install, every plugin ready as before, and a core-only
  install (`TAVI_INSTALL_PROFILE=device`). On the core-only one the device
  tests run with every `@tavi` package resolved from the install
  (`TAVI_TEST_INSTALL_ROOT`), `tavi doctor` lists each left-out pack's
  plugins as missing with nothing failed, and `tavi serve --profile device`
  starts with every composed plugin ready and the left-out ones not composed.
  CI's `release` job runs both.
- Every pack's run-time cost is measured on two machines: the capability
  ledger (`scripts/capability-ledger.mjs`) now takes heap, RSS and start-up
  for every capability, the web UI included, against an owner without it
  installed (its packages marked missing by a resolve hook,
  `scripts/profile/missing-packages.mjs`, which both sides run under), and
  writes
  `reports/tier0/ledger-<machine>.json`: `ledger-mac.json` and, through
  `scripts/profile-linux.sh docker --ledger`, `ledger-docker-arm64.json`. A
  release's `packs.json` gives each pack a `cost` per machine, now with its
  `machine` and whether that machine was busy (`noisy`), leaving out a
  machine whose platform the pack does not run on. `tavi plugins available`
  names the machine (`cost on docker-arm64 (linux-arm64), …`) and marks a
  busy machine's figures `(noisy)`.
  The ledger's shape is `CapabilityLedgerSchema` in `@tavi/contracts`, and
  every committed ledger is checked against it. The Node 22 ledger of the
  baseline is kept as `00-baseline-ledger-mac.json`.
- The owner installed core-only, measured: `TAVI_INSTALL_PROFILE=device`
  from a packed release holds 255.4 MB after collection with 71.0 MB of heap
  in the Linux arm64 container (262.0 and 76.1 MB with every package at the
  0.2 gate) and 265.0 and 71.6 MB on the Mac (277.3 and 77.0 MB), its
  start-up unchanged (`reports/tier0/08-core-only-*.json`, compared in
  `docs/LOW-MEMORY.md`). `scripts/profile-linux.sh docker --release <folder>`
  profiles a packed release installed in the container, passing
  `TAVI_INSTALL_PROFILE` and `TAVI_PACKS` through, as board mode now does
  too; both name the install's load listing
  `serve-loads-<label>-<machine>.json`.
- The owner's memory and start-up, measured the same way every time:
  `scripts/profile-serve.mjs` records the machine's load, whether the compile
  cache was warm or cold, the service unit's flags (`--unit-flags`) and the
  memory left after two collections (`--gc`), and on Linux the proportional
  and anonymous share; `--heap-snapshot` attributes the heap's strings to the
  packages whose source they are. `scripts/serve-loads.mjs` lists every module
  `tavi serve` loads, `scripts/capability-ledger.mjs` what each capability
  costs on disk, in memory and in the first turn's prompt, and
  `scripts/profile-linux.sh` takes the profile on Linux arm64 in a container
  or on a board. The baseline is in `reports/tier0/` and
  [docs/LOW-MEMORY.md](docs/LOW-MEMORY.md#the-baseline); a CI job records the
  profile on a hosted arm64 runner.
- `voice.moodTag` (off by default): a spoken turn's model begins its reply
  with a mood tag such as `[sad]`, which the device never says, and the face
  and head show that mood while the reply is said. The chat keeps the reply as
  the model wrote it.
- A face can shape its mouth to the words. A sidecar whose voice engine
  times its phonemes may add the mouth's shape each frame to the loudness it
  measures (`device spoken`'s `track.shapes`: Rhubarb's seven shapes, `A`–`F`
  and `X`), and a screen that says `mouthShapes` in its hello is sent them; the
  reference face (`faceStep`) opens and widens or rounds the mouth by them, and
  the face's test vectors have a scenario for it. Without shapes the mouth
  moves with the loudness as before.

- Screens for a spoken device: a screen process attaches to the device's
  socket (`device display`) and is sent the agent's face, captions (the
  reply's as each sentence sounds, yours as you speak), the approval the
  device was asked as a card, and marks for mute, quiet hours and a timer. A
  touch answers the approval as the confirm button does, through one gate
  that refuses a stale or unarmed touch, a hold card held under 800 ms and
  anything an untrusted screen sends. What you say is never shown while
  someone else is in the room. `tavi device simulate --display
  <panel|round|mono|eink>` tries it, with `--approve tap|hold|stale-tap` and
  `touch:wake`. The owner beats each screen on the socket every second, so a
  screen shows that it lost the owner when it hangs, not only when it closes.
- The agent's cue carries a mood from what happened, for a face and a head
  alike: sad after a turn that failed, happy as a long one ends, surprised
  when the device is lifted, each for a few seconds, and relaxed in quiet
  hours; neutral otherwise. Nothing from the model's words sets it.
- `tavi service unit --display` renders a board's screen unit (`tavi-display`):
  its own account in the device folder's group, with the panel and the touch
  screen only (udev rules in its header), no sound, no camera, no network.
- `tavi doctor` on a board with a display account checks its panel and touch
  screen, and names the fix when either is missing or not open to it.
- `tavi device check-display <path>` checks a screen on its line against the
  rules every screen keeps (a stale frame, arming, a hold, expiry, silence, a
  reconnect), asking you to touch it as it goes.
- A version 4 board on `--motion-controller` that names a screen in its hello
  is a screen at the device: it is sent the scene on its line, and a touch on
  it answers what the device was asked as the confirm button does. A board
  with a screen and no limits is offered no motion tools.
- The face as a page a tablet opens: `/display/` on the web canvas's address
  draws the agent's face from the reference numbers, with the captions and
  questions it is allowed, under 10 kB gzipped and still with reduced motion.
- A screen on your network: a tablet's page or a Wi-Fi board connects to the
  web canvas's `/display/socket`, is paired once with a code from
  `tavi display pair <name>`, and is sent the face and the state (captions and
  cards as `tavi display set` allows); it may wake, stop and answer a question,
  never an approval. `tavi display list` and `remove` manage them.
- A plugin can be a screen (`provides: ["display"]`): an e-ink frame or an LED
  matrix is sent the scene fitted to what its manifest declares, never an
  approval or what is private, and only shows unless its manifest asks for
  input and you approve that version. `tavi plugins show` says which.
  `examples/plugins/acme-eink` is one: an e-ink frame that polls
  `/frame.svg` for the state, the mood and the last caption it may show.
- `tavi device check-display` checks that each touch names the `rev` its card
  was shown at, times a reconnect against 300 ms from the hello, and fails a
  screen that never shows it lost the owner while a person answers its cards.
- A face, a head and every screen go idle once the device has said the reply's
  last words, rather than as the turn's text ends, when its sidecar reports when
  each chunk begins to sound.
- A screen on the network is sent a beat every second while it is attached;
  the tablet's page shows it lost the owner after three seconds of silence,
  and no longer shows a dismiss button a paired screen could not use.
- `display.show` and `display.ask`: while a screen that can show them is
  attached, the agent may show a short message, or ask a question with two to
  four choices, answered by a tap or by saying the choice, whichever comes
  first and only once. Neither is ever an approval.
- `tavi device simulate-controller --display <profile>` stands in for a
  version 4 board with a screen (`--screen-only` for one with no head,
  `--touch` for a simulated person at it), and `tavi device check-display`
  passes against it.
- `tavi serve --display-controller <path>` (and `--display-baud`) holds a
  screen's board on a port of its own, beside the motion controller's line;
  `tavi doctor` checks its port as it checks the motion controller's.
- A how-to guide, [Give Tavi a screen](docs/use-cases/run-and-maintain/give-tavi-a-screen.md),
  and two sections of [DEVICE.md](docs/DEVICE.md#a-screen): what a screen
  shows and who may touch what, and what a renderer must do (the frames, the
  rules, the face's sixteen numbers and their test vectors).
- `tavi device check-controller <path>`: checks a motion controller's firmware
  on the board against the protocol and prints what it measured: the
  handshake, a beat's round trip, a stop's round trip, garbage refused, a goal
  replaced mid-move and the real deadman, and with `--reboot` a reset
  mid-goal. DEVICE.md gains the firmware's specification.
- A version 3 head breathes: a slow tilt once nothing has moved it for 0.3 s,
  all that remains while muted. A controller's `fault` (a stall, overheating,
  too little voltage) is said aloud once ("Something is holding my head."), a
  controller is sent only the cues its `hello` lists, and `device wake` lets
  the sidecar show the agent listening the moment it hears the wake word. A
  voice's elevation (`audio.direction`'s `elevationDeg`) reaches the head.

- The device endpoint takes protocol 9 to 10. Version 10's fields (a speech
  source, below) go only to a sidecar that said hello in 10 or later, and a
  sidecar built for 9 keeps working. `vectors/device-wire.json` gains an
  `oldestSession` that opens in 9.

- A spoken device does not act on speech from where the television is. A
  sidecar at device protocol 10 says where speech came from (`source`: its
  direction, the array's beam, how sure), and `voice.ignoreDirections` (such as
  `130..160:tv`), `voice.ignoreBeams` and `voice.directionMinConfidence` mark
  what to ignore: the wake word, a partial, talking over the reply and the
  utterance from there start nothing, not even "stop", and nothing is kept.
  Speech with no direction, or an unsure one, is heard as before. Speech acted
  on turns the head toward it. `tavi device status`, the inspector's
  `device.state` and `stages.jsonl` count what was ignored, by direction, never
  its words; `tavi device simulate --script` takes a step's `from`, and
  `tavi device check-sidecar` checks the source (`source`). A `source` from a
  sidecar at 9 is refused. The exported schemas mark what 10 added with
  `x-tavi-since`.

- A spoken device's recogniser can be told the names to expect. `voice.hints`
  (`tavi config set voice.hints 'Zlatina~Slatina,Пирин@bg'`: a phrase, its
  mishearings, its language) and approved preference memories under
  `voice.hint.*` are compiled into recognition hints, at most 64 and 4 KiB, and
  sent in `device settings` (`hints`); a sidecar at device protocol 10 that
  says it takes them (`capabilities.hints`) is sent `device.hints` within about
  a second of each change, such as a memory approved or forgotten. Only the
  phrases leave the owner. `tavi device status` says how many were sent, and
  `tavi device check-sidecar` checks a sidecar keeps the line through the event
  (`hints`).

- A spoken device learns where the television is. "I wasn't talking to you"
  (or "stop") soon after a request it acted on marks that request dismissed,
  and `directions.jsonl` keeps where requests came from, as numbers. Five
  dismissals within 30 days in one 30° sector, 60% of the requests from
  there, propose a `voice.ignoreDirection.<from>..<to>` preference memory;
  approved, its sector is ignored like `voice.ignoreDirections`, within a
  floor in code (`DEVICE_PREFERENCE_KEYS`: at most 60° wide, after the
  person's own, four in all). A rejected one is not proposed again for 30
  days, and setting `voice.ignoreDirections` by hand revokes the learned
  ones.

### Changed

- `sensor.learn` learns only what your answers bear out. A part of the day is
  shifted only when its answers rule out the target of four in five let stand
  (by three standard errors, since every part of the day is tested again at
  each relearn), and the estimate is smoothed toward that target rather
  than toward a half, which read a part of the day let stand exactly as often
  as wanted as one to quieten. A new set of lessons is used only when the
  replay scores it better than the one in use, or as well while moving the
  model less (a tie used to adopt it); shifts brought with `--adopt` need
  only score no worse. When a part of the day's recent answers
  differ sharply from the ones before, only the recent ones are learned from.
  One in four of the decisions a lesson alone stopped is acted on anyway, so a
  lesson can be unlearned when you change your mind; `tavi device decisions`
  marks those. `tavi sensor review --reset all` also forgets the answers of
  parts of the day nothing was learned of yet, and `--relearn --format json`
  gives `changes`.
- A release ships `tavi-lock.json`, npm's lockfile for every pack resolved
  when the release was packed, listed in `SHA256SUMS`. The installer installs
  from it, so every install of one release gets the same third-party
  versions, whatever day it runs and whichever packs it installs (Playwright,
  added after it for the browser tools, still takes the newest version its
  range allows).
- Under a service unit with `--log-dir`, the owner empties `tavi-serve.log`
  or `tavi-serve.err` once it passes 16 MiB (at start and hourly), leaving a
  line that says so: neither systemd nor launchd rotates them, and on a board
  they filled the card. The device's stage log no longer reads itself back
  after every turn.
- A device's screen renderer may say `client: "display"` in its hello on the
  device socket (device protocol 10): the owner then lets that connection
  send only `device display`, `device input` and `unsubscribe` from its first
  request, so it can never speak as the sidecar. `tavi device simulate
  --display` says it. See [DEVICE.md](docs/DEVICE.md).
- The owner's memory on a small device, measured step by step
  ([docs/LOW-MEMORY.md](docs/LOW-MEMORY.md#after-the-core-work)): with the
  device profile under the low-memory unit, on Linux arm64 it holds 262 MB
  after collection (280 MB before) with 76 MB of heap (95 MB), and is ready in
  912 ms with a warm cache (1,234 ms). The build writes one-byte output without
  doc comments, only the owner's languages, MCP and the browser load when
  first used.
- The low-memory service unit (`tavi service unit --low-memory`, and every
  device-profile unit) adds `--max-semi-space-size=2` to `NODE_OPTIONS`. On
  Node 24 the owner then holds about 270 MB after collection instead of about
  430 MB, and says its first sentence sooner. A systemd unit also sets
  `MALLOC_ARENA_MAX=2`, about 9 MB less again on Linux. Render the unit again
  to pick them up.
- The owner loads the built-in browser's engine, live view and page renderer
  only when they are first used: one whose browser is off or idle starts with
  about 290 KB less code loaded.
- A disabled `tavi.collectors` or `tavi.siteskills` loads none of its code
  (about 65 KB less at start with both off), and `tavi plugins` no longer
  loads the video engine.
- Tavi needs Node.js 24.15.0 or later (it needed 22.22.2). On Node.js 23 or
  older every command prints an upgrade message and exits `4`; on 24.0 to
  24.14, `tavi serve`, `run`, `chat` and `ui` do, and the other commands run.
  The installer checks the new floor, the packages are built for Node 24, and
  CI tests on the floor, the newest 24 and 26. `tavi doctor`'s MCP section no
  longer warns about a Node too old for a server's proxy: every supported Node
  uses it.
- LangSmith tracing can no longer be turned on from the environment:
  `LANGSMITH_TRACING`, `LANGCHAIN_TRACING_V2` and their like, set for another
  program, used to send each turn to LangSmith when a key was set too. The
  owner now clears them before every run.

- **A local thinking model answers a spoken turn.** On `llama-server`, a
  spoken turn's calls tell the model not to think (`enable_thinking: false`):
  a Qwen3.5 model on a board spent the spoken reply's whole 512 tokens
  thinking and said nothing. So does any call there that asks for little
  reasoning (a summary, an extraction, a heartbeat check). Every other
  endpoint is sent spoken turns as before.

- **A version 3 motion controller's head now moves on its own.** The new
  `expressive` reflex, on by default, lets a head that declares an envelope nod
  as you finish speaking, glance away while Tavi thinks and look toward your
  voice: head only, within ±20° pan, ±10° tilt and 30° a second (or the
  controller's own envelope when smaller), never after a "stop" or a barge-in
  until the next turn, while lifted, in quiet hours, asleep or at `minimal`
  board load, and never from the model's text. `tavi config set
  motion.reflexes stopOnPickup` turns it off. A version 1 or 2 controller moves
  exactly as before. Protocol version 3 also numbers and answers beats (the
  round trip and the controller's deadman are in `tavi device status`, and a
  hung controller is dropped after a second), and carries where to attend, so
  `faceVoice` works with a sidecar's microphone array.
- **The head sways with Tavi's voice**, a small tilt that follows its loudness
  from the moment each chunk begins to sound. Unless the sidecar sends the
  loudness it measured, it is guessed from the words, syllable by syllable, in
  English and Bulgarian; a sidecar that can says when each chunk begins (`device spoken`'s
  `started`) and sends the loudness it measured (`track`), and the owner
  otherwise estimates the start from the last turns. The sidecar is a body too:
  its watch carries the agent's cue (`device.cue`) for a light ring or a head
  it drives itself, and `device settings` gives it the reflexes even with no
  motion controller. `tavi device simulate` says when each chunk begins,
  `--measured-track` sends the measured loudness, and `--cues` prints the cues
  in its transcript.
- `tavi setup vision`: the small vision model for this machine's memory
  (Qwen3.5 0.8B, Qwen3.5 2B, Gemma 4 E2B or Qwen3.5 4B, all Apache-2.0), each
  file pinned by size and SHA-256, with the commands that fetch, check, serve
  and connect it; it downloads and starts nothing. `--connection` then benches
  the connection, which sizes a device's glance. Every tier is provisional until
  measured on a board. `evals/vision` measures one call against two, image
  tokens per glance size, English and Bulgarian reading and thinking blocks on a
  local `llama-server`; the injection suite gains text read by the camera.
- What a device notices without being asked: the visual kinds `visual.objects`
  (everyday objects from a fixed list, each with a count and a zone; never a
  person), `visual.scene_changed` and `gesture.point` (a zone, not an angle).
  They only inform: they reach the world state, the step note's line,
  `sensors.snapshot` and a device look's result (`seen`), and start no turn. "Is
  anyone there?" and "is the door open?" are new command classes (EN and BG,
  retrained), answered from the world state with no model when a sensor knows.
  A sensor kind's name may now carry `_`. `docs/DEVICE.md` specifies the
  sidecar's grey-difference gate, detector, AI Camera tier and rates.
- The web chat's message box has a camera button (**Take a picture**): a preview,
  one picture on **Take**, shrunk to the photo budget and attached as a photo,
  and the camera off at once after it, on **Cancel** and on an error. Without a
  secure context (the UI opened over HTTP by LAN address) or once the camera is
  refused, it opens the phone's own camera through a file input.
- Reading text and codes, locally: the OCR add-on reads Bulgarian with English
  when `workspace.locale` is `bg` (scanned PDFs, and the camera's text); a
  device's `camera.look` takes `read: "text"` (OCR on the owner, the text
  instead of the picture) or `read: "code"` (the sidecar's decoded barcodes and
  QR codes, the new `codes` answer); `desktop.observe` takes `read: "text"` or
  `"codes"`, read by Apple's Vision framework on the Mac. What is read is
  labelled untrusted. `tavi device simulate --camera-code <text>` tries it.
- "What do you see?" on a spoken device asks the model once: when Home's model
  is local and reads images, the owner takes the picture before the model is
  asked, and the device says "Let me look." while it does. A photo you attach
  in the web UI, or send in a chat app, is looked at the same way when the
  chat's model reads images. `tavi device status` shows how long the camera
  and the model took to read a look.
- `tavi models bench --vision` measures how long a local model takes to read a
  picture, and a device's camera asks for the largest picture that reads within
  `camera.glanceBudgetMs` (4 s unless set; 448 pixels with no measurement),
  smaller while the board is pressed. `tavi doctor` has a Vision line.
- The web UI draws a photo upright and shrinks it to 1,568 pixels on its longer
  side before it is uploaded, so a phone's full-size photo is no longer refused,
  and it takes WebP. Under `--profile device` a request shows at most two
  images, and on another local connection four, so a follow-up about the same
  picture is not read again. `tavi models discover` records that a
  `llama-server` with a projector loaded reads images, whatever the model is
  called.
- A device's `camera.look` takes `closer` (a larger picture, refused while the
  board is pressed) and `zone` (`center`, `left`, `right`, `top`, `bottom`). A
  sidecar may name up to four cameras when it watches, and says each frame's
  size and age; a picture over two seconds old is not shown. `tavi device
  simulate` takes `--camera-delay` and `--camera-age`.
- `tavi camera add home-assistant --entity camera.<id> --name <name>` (and
  `list`, `remove`) lists a home camera by hand: `camera.look` then takes
  `camera` and fetches one snapshot through Home Assistant's camera proxy, on
  any owner with a local vision model, kept in memory only and labelled
  untrusted. Listed cameras are off while the sensors are paused.
- Acting by sight, in the browser and on the desktop, no longer sends a
  screenshot when an action left the screen as it was: the model reads "The
  screen did not change after that action", and nothing is stored. On the Mac
  a changed screen says which part changed (`changedRegion`), and Claude's
  `zoom` on the desktop now takes the region again at the display's own
  pixels. The browser draws ref badges only for a local model that is not a
  pointing model and lists the elements beside a clean screenshot for any
  other; `browser.visionMarks` (`auto`, `on`, `off`) decides it.

### Fixed

- A turn on Gemini through OpenRouter could fail with "The model server read
  only … tokens of a prompt of about …K" when the provider's prompt cache hit:
  it reports the cached part apart from the prompt's count. A provider that
  reports more cache reads than input now has both counted as read.
- On macOS with Node 24, every `sandbox.run` granted a domain failed with
  `listen EINVAL`: its proxy's socket path, under the user's temporary folder
  (`/var/folders/…/T/`), was longer than the 104 bytes a socket path holds,
  which Node 22 let pass. A run's proxy folder is now in
  `/private/tmp/tavi-srt-<uid>`, a folder of the user's own (mode 0700, never a
  link) that no sandboxed command reads or writes. A runtime directory too
  deep for the proxy's sockets is refused (`UNAVAILABLE`) on macOS as on Linux;
  on Linux the limit is now 72 bytes, where it was 64 characters.
- A device that once read outside text (a page, a message, a label) could
  never again learn a display preference by voice: `display.prefer` refused
  whenever the conversation had ever held such text, and Home is one
  conversation for life. It now refuses only in a turn that read outside text
  since the person's latest message; a wish spoken in a later clean turn is
  proposed for the person to approve. Tool handlers are handed this turn's
  label as `turnLabel`, beside the conversation's `contextLabel`, which is
  unchanged.
  While the conversation still holds that text, the proposal carries its
  provenance, as `memory.propose` stamps it, the tool answers
  `followsRead: true`, and the card says the change follows text the device
  read.

## 0.5.0 — 2026-11-23

Tavi speaks Bulgarian: choose the language once, and the canvas, the
terminal, chat apps, the agent's replies and plugins follow it.

### Added

- A language for the workspace, `workspace.locale` (`en` or `bg`). `tavi
  onboard` asks for it first (Enter keeps English), Welcome has the picker on
  every step, and Settings → General has it as **Language**. A Welcome with
  no language set yet picks Bulgarian when it is the browser's first language
  Tavi speaks. `tavi config set workspace.locale bg` changes it any time, and
  an open canvas page or `tavi chat` follows within seconds. See
  docs/LANGUAGES.md.
- The canvas in Bulgarian: every view, dates, counts and status words, with
  Onest for Cyrillic titles. Notices, schedule history, approval cards and the
  words Tavi stored itself are said in the language you read them in, and
  keyed errors are shown in it; an error with no key is framed in your language
  around its English. Bulgarian loads as its own chunk, only when chosen.
- The terminal in Bulgarian: `tavi chat`'s status row, cards, panes and forms,
  onboarding, the `[Д/н]` confirms with Bulgarian keys beside the English
  ones, and the text output of `tavi tasks`, `reports`, `heartbeat`, `doctor`,
  `needs`, `reminders`, `schedules`, `ideas`, `plugins list` and `show`, and
  `channels pair`, measured in terminal cells to fit 80 and 120 columns.
  `--help`, usage errors, stderr and `--format json` stay English.
- Chat apps in Bulgarian: approval requests and their buttons, questions,
  memory cards, the heartbeat, reminders, digests, alerts, room introductions
  and the approval link and sign-in pages a phone opens. What you type back is
  read in English and Bulgarian alike (`одобри`, `/memory запази всички`,
  `/heartbeat пауза 2ч`), and Discord's `/tavi` commands carry Bulgarian
  descriptions.
- The agent replies in the workspace's language unless you write in another,
  reads the local time with that language's day and month names, and writes
  ideas and new routines' reports in it; a built-in idea switches language as
  soon as the workspace does. Its own instructions stay English.
  Memory recall understands Bulgarian dates, and automatic capture recognises
  Bulgarian passwords and sensitive topics.
- Language packs for plugins: `locales/<lang>.json`, declared under `locales`
  in a `schemaVersion: 3` manifest, translate what a person reads in the
  manifest and carry the plugin's messages for `ctx.t`; `ctx.locale` is the
  owner's default workspace's language. Canvas panels get the language and
  their words in `init` and a `locale` message. Packs are reviewed files of
  the version, and a pack that translates what the model reads is refused.
  The built-in plugins speak Bulgarian, and Discord, Jobs, Trends, Places,
  Places: health, the browser view and the example plugins ship Bulgarian
  packs.
- `tavi plugins validate` checks every language pack as install does and
  counts how many of the manifest's words and messages each translates
  (`locales` in `--format json`). See "Translating your plugin" in
  docs/PLUGINS.md.

## 0.4.3 — 2026-11-22

Return trips without a SerpApi key get Google Flights' one-way fares each way.

### Changed

- A return trip without a SerpApi key now gets Google Flights' one-way fares
  each way beside Kiwi's round trips, marked as one-way fares and never added
  up as a round-trip price. Where none of the fares is Google Flights', Tavi
  gives you its link first, as where to see the airlines' own prices.

## 0.4.2 — 2026-11-22

Flight search asks Google Flights beside Kiwi.com.

### Changed

- Flight search asks Google Flights beside Kiwi.com. Kiwi resells tickets,
  and on the big airlines its fares often run well above the airline's own
  (Sofia to Tampa: €1,404 on Kiwi against €947 on Google Flights). Each fare
  now names its source, each source says whether it answered, and an answer
  with Kiwi's fares says they are a reseller's. Tavi always gives you the
  Google Flights link with the fares.
- Without a key, Google Flights is read from its own search page, which lists
  fares for one-way trips only. Paste a free SerpApi key in Settings → General
  → Flight search (or `tavi credentials set serpapi`; 250 searches a month)
  to search round trips on Google Flights too. A Google Flights source that
  cannot be read is reported as unavailable, never as "no flights".
  `travel.googleFlights off` leaves Google Flights out.

## 0.4.1 — 2026-11-22

A layout fix found on a fresh 0.4.0 install.

### Fixed

- Setup's "You're set up" and "Tavi is off" cards keep a gutter from the
  window's edges in a narrow window, instead of touching them.

## 0.4.0 — 2026-11-22

Voice messages are transcribed on this computer, with a setup step that
installs what they need; plus fixes and layout polish from a fresh install.

### Added

- Voice messages: a voice message sent to Tavi from a chat app (Telegram's
  Ogg voice notes, or MP3, WAV, M4A and AAC audio) is read with the new
  `audio.transcribe` tool, on this machine — your FFmpeg and whisper.cpp on
  your own ggml model, the same path `video.transcribe` takes. The words are
  the attachment's, untrusted, never your own message. Where FFmpeg or a
  transcription model is missing, the reply says which and how to install it
  (`brew install whisper-cpp ffmpeg` and a model in `<data>/video/models`;
  see docs/VIDEO.md).
- Setup has a **Voice messages** step (Welcome, Home's checklist and
  `tavi setup voice`): it shows which of FFmpeg, whisper.cpp and a speech
  model are here and, on your yes, has the owner install the tools with
  Homebrew as your user (never `sudo`), download Whisper's base model (about
  148 MB, MIT; kept only when its checksum matches) and name it in
  `analyzers.json`, then reload: no restart. Without Homebrew it gives the
  commands. A dismissed setup checklist comes back once with it.
- The canvas's message box attaches audio (Ogg, Opus, MP3, M4A, WAV, AAC,
  up to 50 MiB, as a video): it is uploaded when you send and read with
  `audio.transcribe`. The box and the owner each check the file's bytes, so
  a file merely renamed `.mp3` is refused; the video tools must be on.
- `tavi doctor` has a **Transcription** line for videos and voice messages:
  ready, or what is missing.

### Changed

- `/new` in a chat no longer shows the earlier conversation's task id: it
  says the earlier one can still be read in the Tavi app, and mentions a
  cancellation only when something was still going.
- Approval cards in a chat with buttons say to press one, or to reply
  "approve" or "reject" with a reason, instead of a round code and a
  `<reason>` placeholder (the code stays where a typed answer needs it: a
  worker's round, or a group's shown to you privately), and still says what
  Session and Always allow. A button press and the reason prompt no longer
  name the round's code either. A decided card says "Approved for this chat by Ana
  via Telegram at 05:24 EET": no round code, the person's name rather than
  `operator`, and the workspace's time zone rather than UTC, as is the
  deadline a card is rejected by.
- An approval card in a chat says why a call is HIGH risk when reading
  outside content is the only reason ("HIGH risk, as the chat read outside
  content"), so a reminder or a site you named no longer looks dangerous for no reason.
  The rating rule itself is unchanged.
- A card asking to open a site reads "smart.example.org is not one of your
  allowed sites yet", once, in place of an awkward line that repeated the
  card's own note that another site asks again.
- Welcome's channel step says once, not three times, that strangers are
  never answered; a channel form's Back button says where it goes ("Back to
  channels") beside Welcome's own Back; and on a phone the Settings and
  Center tab strips snap each tab whole into view.
- The canvas marks a chat from a chat app with the app's name ("Telegram DM"
  for a conversation's Home, "Telegram" for any other); a chat ended by `/new`
  says so in the canvas; and a reminder sent to a chat app shows in that
  conversation's chat in the canvas too.

### Fixed

- An attachment — a file you upload, or a voice message, photo or video a
  channel's message carries — now belongs to the chat its message started or
  joined: `audio.transcribe`, the video and PDF tools,
  `artifacts.view_image` and `artifacts.read` no longer read another chat's
  attachment in the same workspace, and say nothing of what it is.
- Homebrew in setup's Voice messages step never waits on a prompt: when it
  needs something first (Xcode's command-line tools, a password), the step
  fails at once with Homebrew's own words.
- A voice message sent over a channel is now offered `audio.transcribe` on
  its turn: the router reads the host's attachment lines, not only the
  person's words.
- Voice messages and other audio are deleted with videos after
  `video.keepDays` (30 days), instead of kept for ever.
- With the video plugin or `video.enabled` turned off, a voice message is
  still said to have arrived, with how to turn transcription on.
- An MPEG-2/4 AAC (ADTS) file is no longer taken for MP3 and then refused.
- A voice message is no longer answered as if it never arrived: reading an
  audio (or video) attachment with `artifacts.read` now points to the tool
  that reads it instead of saying there is no such artifact in the chat.
- An approval card no longer breaks the link of a site you sent the chat
  yourself ("after reading example[.]com" after you wrote
  https://example.com). Any other host, including one a page linked, is
  still disarmed.
- The Home chat's offers (the heartbeat offer, setup's checklist and Ideas)
  keep their words and buttons inside the card's border, with room between
  the heartbeat's list and its buttons.
- Welcome's model step shows a found key or a running Ollama as a shortcut on
  the text's edge above the providers, not centred against the buttons, and
  only while you choose: OpenRouter's sign-in has its own Back. Its key field
  and About you's fields leave room under their labels, and a field's hint
  is in a hint's smaller, quieter type.
- In any form laid out top to bottom, a field's box no longer touches what
  follows it: the form's buttons (Settings → Models' Store key) and the next
  field's label stand a step clear. Forms that sit on one line keep their
  buttons beside the field.

## 0.3.1 — 2026-11-21

Fixes from testing 0.3.0 on a fresh install.

### Fixed

- A chat run on a Claude model through OpenRouter gets its title and summary
  in the activity list: the short summary call turns Claude's thinking off,
  which could spend the call's whole answer on some chats (a sum, a date).
- Started from a folder that was moved to the Trash or deleted, `tavi` says
  so and suggests `cd ~`, instead of failing with "could not resolve the model
  target: INTERNAL: EPERM … uv_cwd". `--help` and `--version` still answer.

## 0.3.0 — 2026-11-21

Tavi now checks the models it uses against Rhumb's catalog: it warns before
one retires or is redirected, suggests a replacement, and `tavi models
replace` moves every use of it in one step.

### Added

- `tavi models sync` asks Rhumb (with `RHUMB_KEY` set) which of the models
  tavi uses are retired, redirected to another model, retiring, deprecated
  or changing price, stores it per connection, and prints the warnings with
  every place each model is used (defaults, roles and their fallbacks,
  routines, heartbeats, chats). `tavi serve` does the same at start and every
  24 hours and logs one line, and `tavi doctor` shows what was stored as a
  "Model lifecycle" line (`modelConfiguration.lifecycle`). Only provider
  names are sent, and no model is ever changed for you. The key may also be
  stored as the credential `rhumb`: `tavi setup` offers it once a cloud model
  works, and Settings → Models has a **Model retirements** card for it.
  Settings → Models shows a banner for the roles' models that retire or are
  redirected, the chat's model picker marks them, and the TUI's `/models`
  ends with them. Setup no longer proposes a model the last sync says is
  retired, deprecated, closed to new users, or retiring or redirected within
  30 days. A model in use that is retired, redirected, or retiring or redirected within
  30 days now comes with what could replace it: the provider's redirect target and Rhumb's pick on the
  same provider for each kind of use (with tools, cheaper background work,
  embeddings, video), asked once per catalog version (kept by the running
  owner) and shown in
  `tavi models sync`, `tavi doctor`, `/models` and the Settings → Models
  banner. Nothing is switched for you: `tavi models replace
  <connection>/<model> --with <model>` (and a **Replace with …** button on
  that banner) lists every place a model is used in the workspace, asks, then
  moves the default, roles and fallbacks, routines (once their quality check
  passes), heartbeats, activity summaries and chats to the new one.
- `tavi serve` (at start) and `tavi doctor` (`mcp.weakerSandbox`) name each
  approved MCP server that runs unsandboxed or in the nested sandbox while
  this host's sandbox now confines more, with the way to move it: add the
  server again with a new `--version`, which probes in the sandbox, and
  approve that version. Nothing is moved for you: the server might not run
  under the stronger sandbox.
- `pnpm test:coverage` measures test coverage per package (lines,
  statements, branches, functions) and sums it into a table; a weekly and
  on-demand CI workflow (`coverage.yml`) posts it to the job summary and
  uploads each package's HTML report. Report-only: no floor is enforced yet.
- The sandbox runtime's bumps get the full sandbox matrix: Dependabot raises
  `@anthropic-ai/sandbox-runtime` in a pull request of its own, `sandbox.yml`
  runs the matrix on any pull request that changes its pin (no label needed)
  and weekly, and `SECURITY.md` has a "Critical dependencies" section on what
  a bump must pass. A repository test fails once an ignored audit advisory no
  longer matches an installed package.
- On a headless Linux service the credential key can be kept as a systemd
  credential, encrypted by `systemd-creds` and handed decrypted to the service
  alone, rather than in the clear in `credentials.key` beside the data.
  `tavi credentials key --export` pipes the key to `systemd-creds encrypt`,
  `tavi service unit --credential-encrypted` adds the `LoadCredentialEncrypted=`
  line, and `tavi credentials key --to-systemd`, run against the started
  service, makes the credential the key's home once it holds the same key
  (`--to-file` moves it back). A page cannot move the key.

### Changed

- A routine's models count as in use (doctor, `tavi models sync`, Settings →
  Models) from the revision it runs, not an edit still waiting for its check,
  and an archived routine's not at all; they are read in one request.
- A model whose end a catalog claimed, but its provider never confirmed, is
  still noticed once that day has passed: "may have retired on …".
- `tavi models suggest` uses a Rhumb key stored as the credential `rhumb`
  (the setup offer, Settings → Models or `tavi credentials set rhumb`), as
  `tavi models sync` does; `RHUMB_KEY` still wins when both are there.
- Once a chat has read content Tavi does not trust, opening a browser session
  on the workspace's signed-in profile asks first, whatever the page, unless
  you approved a signed-in session earlier in that task; a signed-out session
  (`profile: "ephemeral"`) does not. A run nobody attends is refused and told
  to open a signed-out one.
- A new data directory is encrypted at rest from its first open even where
  there is no OS keychain (Linux without a Secret Service, or
  `TAVI_CREDENTIAL_KEYCHAIN=off`): the key is written to `credentials.key`
  (0600), as `tavi credentials encrypt` does. A directory from before is left
  as it is, and the startup and doctor warning still names a plain store that
  holds values.

### Fixed

- On an OpenRouter connection, a model's redirect target, and the provider's
  replacement drawn from it, is named as OpenRouter lists it
  (`google/gemini-3.5-flash-lite`, not `gemini-3.5-flash-lite`), so replacing
  a model with it finds the model.
- `tavi models suggest` asks Rhumb at `https://rhumbdata.com` by default:
  its old address, `https://models.nannertech.com`, no longer resolves, so
  every suggestion failed unless `RESOLVER_URL` was set. Its key is read
  from `RHUMB_KEY`, the name Rhumb's own docs use; `RESOLVER_KEY` still
  works when `RHUMB_KEY` is unset, and the hint names where to get a key.
- Setup's suggested models follow today's catalogs: on OpenAI it proposes
  GPT-6's sol tier as the main model and luna as the fast one (it proposed
  GPT-5.6 and GPT-5.4 mini), and on Gemini, Gemini 4 carbon or argon (it
  proposed the deprecated Gemini 2.5 Pro over the newer 3.1 Pro preview).
  The deprecated `o3` and GPT-5 nano are no longer proposed, an OpenRouter
  model's plain id comes before its `:free` variant, and a `:batch` variant
  is never proposed.
- Under a systemd unit, confined children (sandboxed commands, plugin
  workers, MCP servers, the PDF, video and browser children) could read the
  credentials systemd hands the owner (`$CREDENTIALS_DIRECTORY`, from
  `tavi service unit --credential`): they run as the unit's own user, and the
  folder was not on the owner's read-deny list. It is now.

## 0.2.0 — 2026-11-20

The first release with a prebuilt install, from the release's `install.sh`
([README](README.md#quick-install)).

### Added

- A prebuilt install for people who are not building Tavi: each GitHub
  Release carries the packed packages, `install.sh` and `SHA256SUMS`, and
  `curl -fsSL https://github.com/atanasster/tavi/releases/latest/download/install.sh | sh`
  checks Node, verifies every package, installs into `~/.tavi/app` with the
  browser tools, and links `tavi` into `~/.local/bin`. A `v<version>` tag
  publishes one after installing it on fresh Linux and macOS runners
  (`.github/workflows/release.yml`).
- `tavi remote connect <ssh-target>` lets the clients on this computer use a
  `tavi serve` on another one, such as a Mac mini on your network, over your
  own SSH sign-in. It keeps a mirror directory (`~/.tavi-remote/<host>`) that
  `tavi chat`, `tavi ui`, `tavi run` and the other commands name with
  `--data-dir`, follows the owner when it restarts, and signs in again when the
  connection drops. The canvas shows the remote owner's plugin pages too. Clients of a remote owner no longer send it folders of
  this computer, and the mirror is never opened as a data directory of its own.

### Changed

- Approving a plugin to run in-process (unsandboxed) is the terminal's alone,
  as an MCP server's weaker sandbox is: Settings → Plugins no longer offers
  **Approve in-process…**, names `tavi plugins approve <id> <version>
  --in-process` for a version that cannot be a worker, and the owner refuses an
  in-process approval from a page.
- An approval or question email that carries single-use links now says that
  anyone with the message can use them, and not to forward it.
- A credential store that holds values but is not encrypted at rest — where no
  OS keychain could keep a key, such as Linux without a Secret Service — is no
  longer silent: `tavi serve` warns at start and `tavi doctor` says so under
  `credentialStore`, naming `tavi credentials encrypt`.
- Each answer in the canvas says, on the line of its copy and read-aloud
  buttons, how long it worked, the model that answered and its tool calls
  (`2m 05s · gemma4-32k:latest · 3 tool calls`), and the memories it used are
  a memory icon with the count there. The figures strip along the bottom of
  the page is gone; its keyboard-shortcuts button is an icon at the right of
  the header. The "Enter to send · Shift+Enter for a new line" line under the
  message box is now the second line of its placeholder, and a chat being
  continued says **Continue this chat…** rather than repeating its title. On a
  phone the chat panel's button sits at the right of the row under the header
  instead of over the Send button.
- A run's notice in Home shows what the run said as it would in a chat — a
  list as a list, bold as bold — rather than its raw `**` and `*` marks, and
  its Open run and Reply in a side chat are both words, lined up with the
  notice's text.
- The Ideas tab: an idea's ⋯ menu is wider, so its longer items take a line
  or two rather than three; on a phone Refresh lines up with the text above
  it; and the brief's note in Tune sits as close under its box as it does in
  Settings.
- Settings → Ideas is easier to scan. What Ideas may read has its own card,
  apart from the switches and when Ideas look; a switch whose words wrap
  keeps them beside its box; the brief asks its question as its label, with
  how it is read as a note under the box; and Bring back, Unmute and Use
  again are drawn as every list row's ordinary action is.
- Settings → Permissions reads more cleanly. A rule's note starts as a
  sentence, without the "yours:" or "shipped with Tavi:" in front, and the
  shipped rules no longer each say "All workspaces" under a heading that
  already says where they come from; a rule from `serve --allow` is tagged so.
  A chat grant leads with the site it reaches, kept whole, before its tools,
  and the injection detector's note sits under its own field.
- A list row's buttons look the same on every page. An ordinary action
  (**Test**, **Disable**, **Settings**, **Replace**, **Set**, **Rediscover**,
  **Run now**, **Inspect**) is small words with no box. Only an action that
  removes, revokes or ends something (**Remove**, **Delete**, **Revoke**,
  **Disconnect**, **Forget**) has an outline, in red. The one action a row is
  waiting on (**Approve** a plugin version, **Set** a default model not yet
  chosen) is filled. Before, Plugins, Credentials, Models, an app's accounts and
  the Connected apps list drew their actions as outlined buttons while Channels
  and Web search used words, and Permissions and memory drew **Remove** and
  **Forget** as red words. On a phone, a row whose actions wrap under its name
  starts them on the name's edge.
- Settings → Plugins, walked at desktop and phone width. A plugin's
  **Settings** dialog names each field as its plugin labels it ("Your
  contact", "AFDC key") rather than by its key, and each field's explanation
  sits right under that field as one hint, read with it, instead of a separate
  paragraph as far from its field as from the next one. A row's state
  (**stopped**, **disabled**, **failed**) is toned as states are elsewhere, apart
  from the plain **worker** tag beside it, and a description's `commands`
  are set as code instead of showing their backticks. A greyed **Remove** says,
  on hover, to disable the plugin first. The Install dialog's placeholder, cut
  short on a phone, is now `/path/to/plugin`, with "The folder that holds its
  `tavi-plugin.json`" under the field.
- Settings → Allowed people, walked at desktop and phone width. **Person
  allowed** and **Access revoked** are the boxed note held in view a moment,
  as on the other settings pages, rather than a bare line above the list. The
  Display name field's placeholder, cut short on a phone, is now an example
  ("e.g. Sam"), with "Shown in Center; the person ID otherwise." under the
  field as the fields above it have. Revoking a person with no display name
  names them by their person ID as well as their number ("walktest
  (1000000001)"), as their row does, instead of the number alone.
- Settings → System prompt, walked at desktop and phone width. The prompt's
  box sits a little apart from its label instead of 2px under it, and
  **Saved.** or **Cleared.** is the boxed note held in view a moment, as on the
  other settings pages and the Command Center's prompt editor. The note on how
  **Restore default** works appears only when a custom prompt is saved, not
  while a first one is still being written.
- Settings → Web search, walked at desktop and phone width. A provider's
  **Test** and **Disable** are text buttons, as a channel's are, with only
  **Remove** outlined, and on a phone they start on the provider's name. A
  disabled provider shows a muted status rather than a pill that looked like
  a button, and a SearXNG provider's address follows a "·" like the other
  details. `web-providers.json` and `tavi serve` are set as code and no longer
  break at the hyphen, and the notes for a long or partly unreadable list show
  their commands as code instead of literal backticks. **Test** says "answered
  with 5 results" (also in `tavi search test`), the add dialog sets the key's
  credential name as code, and removing a provider says "The agent's web
  searches stop going to tavily" instead of naming the `web_search` tool.
- Settings dialogs and saved states, walked again. A page's note after a
  save (**Saved.**, a refusal) is a boxed note that stays on screen for a few
  seconds while you scroll, then settles in place; a refusal is said as an
  error, not as a quiet status. The notes of a dialog (the Rooms grant, a
  connection's settings, **Test**) sit above its Save and Cancel row instead
  of under it, where the sticky row hid them. Counts read "1 conversation",
  "1 heartbeat target", "Discovered 1 model" rather than "1 conversations".
  Pairing a person on a phone puts the `/link` command and its **Copy**
  button under the QR code instead of in a column one word wide, and closing a
  pairing no longer crashes the People dialog in newer browsers. Connecting
  Home Assistant asks for its address beside its token in the key step, where
  before it said it needed a url and showed only the token field; each field
  is named in words ("Its MCP address", "A long-lived access token"). An app
  whose tools are not listed yet says so in one sentence, and its connect
  sheet's **Cancel** is a plain text button.
- Settings → General, walked at desktop and phone width. A section's lone text
  button (**Clear browser profile…**, **Forget all recipes**, **Reset
  instance…**) starts on the page's edge with the paragraph above it instead of
  13px in, and Site recipes are hairline rows rather than a bulleted list. On a
  phone the timezone field fills the row beside **Save**, with **Use host zone**
  on the edge under them, and the video setting keeps "30 days" together
  instead of leaving "days" alone under its field.
- Settings → Channels, walked at desktop and phone width. In a channel's
  **People** dialog the **Pair with a code** / **Allow person** row lines up
  with the Allow a person fields above it; before, it started 24px to their
  left. On a phone a connection's buttons wrap under its name with the first
  button's word lined up with the name.
- Settings → Credentials, walked at desktop and phone width. A dialog whose
  title names something long (**Replace channels.6557…token**) wraps the title
  instead of scrolling the whole dialog sideways and losing its left padding;
  this holds for every dialog. "Not encrypted: run tavi credentials encrypt"
  is a boxed warning, and on a phone the page's description sits under its
  title, above **Set a credential**, rather than after the button.
- Settings → Connected apps, walked at desktop and phone width. Discover's
  cards keep their tags with their button at the foot, so the cards in a row
  line them up, and a card's description is spaced like its name rather than
  by a paragraph's margins too. An app's Recent activity is a hairline log
  instead of a bordered card per line, its state and time on one line under the
  chat it happened in and that chat's title held to two lines; on Places the
  section went from about 5,400px to 3,300px tall. An app's "← Connected apps"
  has its arrow on the page's left edge. In the MCP Registry's results, the
  name a server is added under has a visible **Name** label and a field wide
  enough for its longest (19 letters), so its default is read whole; a
  listing whose title is its registry name shows that name once.
- Settings → Models, walked at desktop and phone width. A connection's
  Rediscover and Manage sit level with its name instead of dropping to the
  middle of an opened Native video list, and on a phone a role's Clear and Set
  sit beside its name, not halfway down a description that wraps. In Manage,
  "Remove this connection…" starts on the dialog's text edge. The tiles in Add
  a model connection start their words at the top, so tiles in a row line up,
  and its intro says "Tavi's". On a phone the model picker wraps a model's name
  and details and puts its badges under them, rather than cutting every name to
  "AionLabs: Aion …".
- A chat's page, walked at desktop and phone width. A replayed turn that kept
  only its prompt no longer shows an empty **Tavi** heading under it. The
  chat panel's Hide button sits level with the chat's name rather than halfway
  down its name and status, without the grey fill of an open control. A long
  URL quoted in the panel (Schedule's "Runs …") breaks at the panel's edge
  instead of widening it. On a phone a block of tool calls keeps "Worked · 2
  steps" on one line, the calls' names giving way. A saved tool call that kept
  no input or answer shows no chevron that opens to nothing, and a chat's
  Agents view no longer starts with its own bare task id.
- Approvals, walked at desktop and phone width. A tool call's "after
  reading …" line is spaced by the card's gap, not a paragraph's margins on
  top of it, and starts as a sentence. A pick-several question's tick sits
  level with its number and words, not 4px above them.
- Activity, walked at desktop and phone width. A warning about the owner's
  own health (memory, open files, processes growing) is a boxed warning that
  starts as a sentence, not a loose lowercase line of colour. A row's
  "1 follow-up" and the follow-ups under it start on the title's edge, not
  6px in. A chat's title, when the owner hands it to a client, is cut with
  an ellipsis rather than mid-word.
- Browser, walked at desktop and phone width. Show visits sits at each
  card's foot, level across a row whatever the titles' lengths. A task's
  title is at most four lines, ending in an ellipsis. A session that opened
  no page is a short card with its task, not a "?" placeholder the size of a
  page's picture.
- Soul & memory, walked at desktop and phone width. Keep without asking
  says what may be kept under its name, before its ticks, rather than under
  Lessons as if it were that one's. A tick in Memory's settings stands 8px
  from its words, not one space. The limits under More show their numbers
  whole (8,000 read "800(" before). Keep all and Discard all sit under the
  suggestions card on its edges, not against it and past its right side.
  Chat notes and Skills start on the cards' edge, not 16px in.
- Schedule, walked at desktop and phone width. Pause all stays on the
  Recurring filter row, the name filter giving up width for it, rather than
  wrapping onto a line alone. Done / missed shows the chevron it opens with.
  A to-do's note starts under its words, not under its tick. Show the rest
  of the week starts on the section's edge.
- Heartbeat, walked at desktop and phone width. The day's limits are a row
  of four even fields with Save limits (now a button, not a ghost) under
  them; Signal sources tick in even columns; Where lists Home above the
  Channel and To fields, which fill the row; Forget heartbeat history is in
  red and sits on the Provider field's line; with no lines yet, Edit reads
  "Add a line", and it and History start on the text's edge. The rail's
  Heartbeat chip is as wide as its words. A fieldset among form fields no
  longer sits 2px in from them. An extra tool's description cut short ends
  in an ellipsis rather than mid-word. On a phone, a Command Center or
  Settings page opened directly now shows its own tab in the strip, also
  after the tabs' counts arrive and widen it.
- Buttons keep their size on a phone. An approval card's Allow once and
  Deny, the undo bar, Heartbeat's buttons and a recurring task's controls
  no longer grow to 44px tall on a narrow window or touch screen; the room a
  thumb needs is an invisible target around each button, as everywhere else.
  An app's Remove button now sits in its Advanced card beside Turn off,
  rather than against the card's edge below it, and Save limits in Soul &
  memory and Load older chats stand off what is above them.
- One scrollbar, never two. On a phone, Settings and the Command Center
  scrolled both the page and the area holding the section tabs; now only
  the page scrolls. Long text you open in Soul & memory, a skill, the chat
  panel's instructions or Settings → System prompt runs its full length
  instead of sitting in a scroll box inside the scrolling page.
- Settings: a paragraph under a page title keeps a readable width rather
  than the page's full width. Form help, legends and checkbox labels are
  the size of the labels around them. A checkbox's description stays under
  it when the field beside it is taller. Each model connection's status dot
  sits on its name's line. Credentials kept unencrypted are said in the
  warning colour. A plugin's Hook activity opens with a chevron like its
  Tools list, and Settings → Ideas' Save brief is the primary button.
- In a chat, the side panel's text actions ("Set up a schedule…", "… in the
  Command Center →") start on the same edge as the text above them, one a
  line, and the composer's model picker is as tall as Send.
- Command Center reads better beside the sidebar and the rail. Soul & memory
  stacks its two panes whenever the column is too narrow for both, rather
  than squeezing a memory proposal to a few words a line. The Approvals
  history keeps what was asked readable and wraps a long task title inside
  its column. A review waiting on you is labelled like the other cards. In
  Heartbeat, Add sits level with the field beside it, the sections have room
  between them, "Where" is a plain list at the form's size, and on a phone
  each Tell me choice's radio sits on its first line.
- The Ideas tab lays every section out two cards a row, so a section of one
  is as wide as a card in For you rather than a narrow third. A card's ⋯
  menu is drawn as the Center's row menus are, with each item tinted under
  the pointer and ringed when focused. The "Why this" line is as close to
  "Uses" as any two lines, card titles share the page's heading weight, and
  Tune's Save is the primary button. Row menus' items are now the size of
  other menu text.
- Controls are the size of the text around them. Buttons, fields, menus and
  tabs use 13px text, and a field is exactly as tall as the button beside it
  (it used to grow a few pixels taller). The actions in a list's row (Channels,
  Credentials, Plugins, Web search, Permissions, Allowed people) are small, and
  a row's Remove in Permissions is red text instead of a red box. Settings'
  text is 13px with a readable line length, and a section's heading is never
  larger than the page's title. Badges, switches and checkboxes are smaller;
  primary buttons are no longer bold; a reminder's Done is outlined instead of
  filled. Every fold opens with the same chevron. On a touch screen a field's
  text is 16px, so iOS no longer zooms in on it, and each button keeps a 44px
  target around its smaller look. On a phone the Settings and Command Center
  strips scroll to the page you are on. Fixed: a reminder's line in Coming up
  showed "· ·", and the Heartbeat day chips were underlined.
- Settings is simpler to scan. General and System prompt say "this
  workspace" instead of its id `default`, and the timezone explanation sits
  under **Timezone**. A model role's way back to the default says **Use
  default** (Embedding: **Clear**). Web search names a provider once.
  Credentials say what each stored key is for ("ollama API key", "Channel
  token"). Connected apps hides the search and filters while there are few
  apps that all work, and no longer badges each working app "Connected".
  Channels no longer repeats a connection's name under it; Allowed people
  lists who is allowed above the form to add someone. Plugins folds Tavi's
  built-in plugins and a long tool list under their counts, Permissions
  folds the rules shipped with Tavi under yours, Ideas says "Written by Tavi
  itself" and offers **Unmute every section** only while one is muted, and
  site recipes give their date as "Tue 17 Nov".
- The Command Center is easier to read. Long chat titles and answers end in
  "…" instead of stopping mid-word. Schedule's **Coming up** shows the next
  two days, with the rest of the week behind **Show the rest of the week**,
  separates "Added from" from a reminder's cadence, and says a to-do's due
  date as "Sat 21 Nov". Approvals no longer names a lone tool twice, ends the
  "after reading…" line with a full stop, and says "policy" once in History.
  Heartbeat shows only its switch while off, and no row of zeros before it
  has run. Browser folds sessions that never opened a page. Soul & memory
  and Settings → System prompt offer **Discard changes** only after an edit,
  and the new-routine form explains its first check in plain words.
- The chat panel on a phone can be dragged to any height between a quarter of
  the page and nearly all of it, and remembers it; a tap on its grip still
  moves between half and full. Its tabs are simpler: Schedule says which
  message **Set up a schedule…** would run again (it was **Repeat this…**,
  which did not say); Memory puts **Fresh context** and **Forget history…**
  under one **History**, and its link to the Command Center says **Review N
  proposals** when some wait; Activity no longer marks every turn
  "Follow-up", says a turn that asked you something was answered once you
  replied, and gives a run of decisions one time span; Instructions shows
  **Discard** only for an edit and **Clear** only for saved instructions;
  Details leads with turns, models (by name) and tokens, and folds the ids
  under **Technical details**.
- A chat's header is one line: its title and status, then its tools as icons
  at the far end — an amber shield for content it read that Tavi does not
  trust, a folder for its files, and its memory, raised while on. On a phone
  the status is a coloured dot.
- The canvas header no longer spells out the connection: Tavi's mark is in
  its colours when connected, grey when not, and breathes while it connects.
  At phone width the model picker sits between the attach and send buttons
  instead of across a row of its own, and its list is compact.
- Ideas are chosen for what Tavi knows of you, not only for words you
  happened to use: with a *Fast* model set, it first asks that model which
  ideas fit your interests (each resting on one thing you said), and those
  come first. Ideas now read your lessons and put your core facts and
  preferences ahead of newer passing details. They still never use your main
  chat model.
- A chat that was stuck answers your new message and stops there: it no longer
  goes back on its own to the earlier requests it never finished, each asking
  for approvals again. It says in a line which are not done and offers them.
- The Node.js floor is now 22.22.2 (it was 22.21.0): the test toolchain's
  jsdom needs it, and `pnpm install` refuses an older Node.

### Fixed

- Chatting with a local Ollama model works: its thinking, which Ollama streams
  in a field of its own, counts as output, so a model that thinks for minutes
  is no longer given up after 60 seconds, and a server on this computer gets
  ten minutes to read a long prompt before its first word. When a server reads
  far less of the prompt than was sent — Ollama runs at a 4,096-token context
  unless told otherwise, and silently cuts the rest — the turn fails with a
  note naming the setting to raise, instead of showing a reply to a question
  it never saw. The Ollama connection says the context it needs, and its
  **Manage** dialog no longer leads with an API key it does not take.
- The composer's model picker says which connection each model comes from
  when there are several, finds models by it, keeps naming the chat's model
  while a search hides it, and no longer jumps below the composer as a search
  narrows the list. A new chat started after a failed one offers **Send**, not
  the old chat's **Retry**, and the footer no longer shows the previous chat's
  elapsed time and tool calls.
- A model connection can be removed once it has discovered its models: its
  catalog goes with it (**Remove this connection…** and `tavi models remove`
  used to refuse any connection that had found a model). Removal is still
  refused while a role or the workspace default uses it, and the dialog now
  says so instead of promising a fallback.
- The canvas takes a photo (PNG or JPEG, up to 5 MB): it is uploaded when you
  send and the chat looks at it, as it does a photo from a messaging channel.
  A message shows its attached files as badges under your words; a text file
  no longer fills the bubble with its whole content: press its badge to read
  it in a dialog.
- A canvas tab whose `tavi ui` restarted can be signed in again: opening the
  new link in that same tab now loads the page with it, where it used to
  change only the address. Settings and other pages there say why they cannot
  load (open a new link) rather than "this client is closed".
- The **Chat folder** panel of a new chat no longer opens partly off the left
  edge of the window; a panel that opens by its button is moved back inside.
- Approvals in a chat that reads Bulgarian or Russian pages no longer all warn
  of "possible prompt injection (mixed-script)". The warning now needs Latin
  words forged with Cyrillic or Greek look-alike letters (such as a fake
  "paypal" or "google"). Cyrillic text that names Latin brands, has a Latin
  letter typed for a Cyrillic one, or runs two words together no longer
  triggers it.
- When your search provider answers "too many requests", Tavi stops asking it
  until the time it gives (a minute when it gives none, at most fifteen), and
  no longer asks you to approve searches that could only fail meanwhile. The
  model is told when it may search again, and answers from what it has.
- The built-in browser opens Google pages (Maps, Search, YouTube) again. Behind
  Tavi's egress proxy, every request on those sites stalled when Chromium sent
  it a second time with the client hints the site asked for, so the page never
  loaded and each browser call waited out the 2-minute tool timeout. A page
  that still does not answer now fails within seconds, saying so: a
  navigation with its own timeout, an observation when the page's scan gets no
  answer in 10 s, and a screenshot is skipped.
- The *keep in touch* idea asks which weekday or day of the month to remind
  you, the repeats a reminder can keep, instead of a free interval such as
  "every two weeks" that it then had to turn down.
- On a phone, an idea's **Try it** closes the chat's sheet, so the prompt it
  put in the box is in view instead of under the sheet. The Ideas tab's
  **For you** shows its four ideas two by two, not three and one alone.
- A message the model will not answer (it returns nothing, twice) is answered
  with a short note saying so and suggesting a rephrase or `/new`, instead of
  silence. On Telegram, a prompt injection and every message after it in that
  conversation had gone unanswered.
- A message the model declined is no longer sent to it with later messages:
  it stays in the chat's history, marked as declined, so the next message is
  answered normally rather than declined with it.
- A chat's **Held files** shows its files as cards: an approved screenshot or
  image as its picture, any other file with its type, size and review state in
  words, instead of a bulleted list of ids, MIME types and byte counts.
  Opening one shows the image in **Details**. `artifacts read` now also serves
  approved images (JPEG, PNG, WebP, up to 4 MiB) of the workspace.
- A chat no longer stops answering after a message arrives while it waits for
  you: a browser handoff (a captcha, a sign-in) or a call waiting for
  approval. The new message is answered, the waiting call is recorded as not
  run, and a handoff is cancelled with the page handed back. Before, the model
  was sent a call with no result, the provider refused it, and every later
  message in that chat failed. Chats already stuck this way answer again.
- Pairing or allowing someone on a channel now says plainly what changed:
  "You're paired: your messages on this channel now reach Tavi."
- The browser refuses a click on a captcha embedded in an ordinary page (a
  Turnstile or reCAPTCHA box beside a form), by element or by sight, as it
  already did on a page that is only a captcha; it is handed to you.
- A chat whose turn waited for a file's review (a browser screenshot) no
  longer stops answering: a new message goes on without the file, which stays
  waiting in **Held files**. On Telegram and other channels, the chat is told
  when a turn waits on a review and where to give it; before, it went silent.
- A Telegram approval keeps each line of a call's details (a form's fields)
  under that call, and says when it expires in words (`Wed 18 Nov, 09:39 UTC`)
  instead of a raw timestamp.
- After a chat has read web content, a page on a site it has seen or you
  allowed opens without asking when its path is one your message names
  (`/login`, `/dynamic_loading/2`) and it has no query or fragment. Before,
  only an exact full URL counted, so naming pages by path asked about each.
- An approval for a press says what that button can do ("can send or submit
  something" for a **Confirm**, "can pay, book or order" for **Place order**)
  instead of calling every such press a payment. An approval card with several
  calls says **Allow all** where it said **Allow the rest**.
- The folded sidebar (as on a phone) offers **New chat** beside **+**, so a
  clean chat, without the side chat's carried-over untrusted content, is a tap
  away; **+**'s tooltip says what a side chat carries on.
- On a phone, the page under the open chat panel scrolls its last rows (and
  buttons such as **Refresh**) clear of the panel instead of stopping behind
  it.

- A chat on Telegram (or any channel) can be sent back a file it asked for:
  `messaging.send` takes an approved artifact, such as a browser screenshot,
  with its text as the caption. Before, a screenshot asked for in a Telegram
  chat could not be sent at all.
- `messaging.send_to` that names no one, or a target the allowlist refuses, is
  refused before anyone is asked to approve it; it used to be approved and
  then fail.
- Telegram shows a picture in the chat as a photo, not a file to download;
  one too long to draw goes as a document, as before.

- `pnpm install` installs the Chromium the browser uses, and the newer one a
  Playwright update wants (the root `postinstall`; skipped in CI and with
  `TAVI_SKIP_CHROMIUM=1`). Chromium used to be a step of its own, so an
  update could leave the browser without one, and no chat was offered it.

- `tavi doctor` says whether the browser has a Chromium to launch
  (`browser.chromium`), and how to install one when it does not
  (`browser.install`). Without one, a chat is never offered the browser's
  tools, as after a Playwright update that wants a newer Chromium; until now
  nothing said why.
- Settings → Channels, from the Mac mini Telegram tests:
  - The page reads its connections again every 15 seconds, so a connection's
    state and its last message stay current while it is open.
  - "last message in" now reads "last message received".
  - Save webhooks is off until something is changed.
  - Pairing brings the code into view, and says Pair with a code waits on
    This is me or a Person ID.
  - The time a pairing was last checked is on the 24-hour clock, as its
    expiry is.

- A picture a model provider will not take, one over 8000 pixels on a side
  or one whose header is damaged (a PNG signature followed by text), passed
  `artifacts.view_image` and then failed the model call, and every later one
  in that chat. `view_image` now refuses such a picture and says why. A
  picture already in a chat's history is left out of the request instead of
  failing it, so a chat broken this way works again.
- A schedule or agent name could hold a tab, a line break or a terminal
  escape sequence, which `tavi schedules list` and `tavi agents list` printed
  raw. A new name must be one line of text; names already stored still read.
- `tavi agents add` accepted an id that differed from another only in case
  (`RESEARCHER` beside `researcher`) and a display name another agent had,
  so a chat could not tell the two apart. Both are now refused, as is
  renaming an agent to another's name. When `agents.spawn` refuses an agent
  it does not know, the list it gives now shows each agent's name beside
  its id.
- `tavi run --folder ""` ran in the current directory. An empty `--folder`
  is now a usage error.
- `tavi skills approve` said "no skill X@v here" where `reject` and
  `activate` said "Skill X@v does not exist"; all three now say the latter.
  A folder file over a tool's size cap no longer says the cap is "for a file
  sent out".
- Web UI:
  - The video retention form in Settings → General saved with a plain
    button that could be pressed before anything changed. Its Save is now
    the page's green button, enabled only for a new number in range.
  - Settings pages short enough not to scroll sat 4 px to the right of
    long ones, as did the Command Center, Ideas and the transcript. Each
    page now keeps its scrollbar's room.
  - A Plugins card with a long description dropped its Disable and Remove
    buttons under the text, at the left. The buttons now stay at the
    right, as on a short card, until the window is too narrow for both.
  - The Ideas brief in Settings was set in the code font, because a rule
    meant for the system prompt editor caught every text box in Settings.
  - A checkbox in a line of text sat 2–3 px above its words; it is now
    centred on them.
  - A reminder card in the Command Center opened with an emoji alarm
    clock, which the canvas draws nowhere else (the section already has its
    bell). Its Done button now has its own row with the two snoozes side by
    side under it; before, one snooze wrapped onto a line of its own.
  - Opening a Command Center section kept the scroll position of the one
    before it, so Soul & memory could open halfway down with its heading out
    of sight. Each section now opens at its top.
  - "Loading…" while a page's code arrives sat in the top-left corner; it
    is now spaced as the page's other notices are.
  - The "disconnected" line under the bar ran into the window's edge and
    into its own advice ("…finds one Press Enter…"). It is now in from the
    edge, and the owner's reason ends with a full stop.
- Tavi could not look at a picture in the chat's folder: `artifacts.view_image`
  opened only attachments, so "Look at lisbon.jpg" in a run under `--fs-root`
  ended in shell commands and no description. It now also takes a `path` in
  the chat's folders, read as `fs.read` reads it and typed by its bytes, and
  the copy it shows keeps the label `fs.read` would give the file.
- A schedule's prompt such as "Remind me to stand up and stretch." (the
  schedule guide's own example) set a one-off reminder for an hour later at
  every fire instead of reminding you. Every fire's run is now told it is the
  schedule doing its job, so the reminder is in its answer.
- A chat that started a worker as "Researcher" was refused with "No agent
  definition Researcher": `agents.spawn` now takes an agent's id in any case,
  or its name.
- `tavi skills approve <skill>`, `reject` and `activate` needed `--version`
  even when the skill had only the one version. Without it they now take the
  only proposed (or, for `activate`, approved) version, and list the versions
  when there are none or several.
- `tavi onboard`'s questions are drawn in a terminal where `CI` is set: Ink
  took that to mean "print only the last frame", so the prompt never showed.
- A plugin worker whose proxy CA came due for renewal while it was starting
  was stopped as soon as it was ready, failing the call that started it. That
  call is answered first, and the worker restarts after it.
- On Linux, a PDF read in the owner's first moments, before its sandbox check
  had answered, was tried in the sandbox: on a host without a working one it
  failed as a crash, the document was refused for a day, and
  `--pdf-allow-unconfined` had no effect. A PDF call now waits for that first
  answer.
- A tool call whose arguments were not JSON (a model writing a list without
  its brackets, say) was answered "expected object, received string". It is
  now told the arguments are not one JSON object, where they broke, and to send
  them again as one, so the model corrects the call on its retry.
- While Playwright's Chromium is not installed, the browser's tools are not
  offered: a chat asked to look something up went to the browser, asked you to
  approve it, and failed. It now goes to web search and `web_fetch`; install
  Chromium and the browser's tools are offered within half a minute.
- A browser call that failed because Chromium was missing marked the chat as
  having read a web page, though none opened, so later calls asked again.
- The card asking to open the browser names the page, not only its site
  ("Use the browser to open nodejs.org/en/download"), so two pages on one site
  no longer look like the same question asked twice.
- A call Tavi refused before it ran (a sandbox run asking for a domain it may
  not ask for, an unapproved call, a repeated one) had no line in the chat or
  its Trajectory, so a reply that said "the sandbox refused the fetch" looked
  made up. It now shows as a failed call, with what was asked. A call you denied
  keeps its approval card, marked denied, and no call line: nothing ran.
- A chat that handed a task to a worker could only name the browser worker,
  the one built-in agent, so a vowel count went to the browser while Chromium
  was missing. Every workspace now has a general `worker` agent, and the
  browser worker is offered only while the browser can open.
- On macOS every sandboxed `python3` (or `git`, `make`, …) printed
  "couldn't create cache file … xcrun_db" to stderr, which the model then had
  to explain. The owner fills xcrun's cache for these tools when it starts.
- At narrow widths the chat's tool lines broke words mid-way ("sandbox.r un",
  "faile d"): the tool name and its status keep whole, and the headline wraps.
- `tavi run --approval approve` printed a call a person must decide (a form
  fill, a forget) as "denied by --approval deny". It now says it was denied as
  a person must decide it and nobody attends the run.
- The skills list in Soul & memory showed a proposal twice, a skill's name
  twice, a review button that looked like grey text, and "(not yours)" with a
  raw `chat:task-…` id. A proposal shows once, under its skill, with a Review
  button, and its source reads "proposed by Tavi in a chat".
- A routine's run marked "degraded" said nowhere why: `routines.inspect` now
  answers the reasons (`publication.gaps`) and the report itself as text, so
  the chat can read it (it was refused as not found). A weekly or monthly
  routine's report looks back over its whole period (up to 8 days), not only
  the last 72 hours, so it no longer reports days it skipped as gaps.
- `tavi run` under `tavi serve` exited with code 7 ("waiting on worker task")
  while the chat waited on its worker, so the answer never showed. It now
  follows the task until the worker answers and the chat replies.
- `tavi tasks` and `tavi doctor` print text at a terminal (JSON in a pipe, or
  with `--format json`): a task a line, and a summary of each check. `tavi
  memory list` and `proposals` end each row with the record's title.
- A rate-limited web search (429) was reported to the model as a call that
  "may have run", so it checked and retried at once. A search the provider
  refused ran nothing: it is now said to be retryable after a wait.
- Desktop control without the Accessibility permission read every window as
  empty and failed each action as "could not be resolved". `desktop.observe`
  and `desktop.act` now refuse at once, saying to grant Accessibility to the
  terminal that started `tavi serve` and restart it, and the chat is not
  marked as having read an app's screen.
- `desktop.observe` of an app not in `desktop.grantedApps` (the app in front,
  when none was named) said only "is not granted. Do not retry.". It now names
  the granted apps, so the model can look at one of them or ask you to add it.
- Typing or pressing a key with `desktop.act` while the app it named was not
  in front was refused as "Target element or application could not be
  resolved". It now says where the keys would have gone (the app with focus,
  or the app in front when no focus can be read) and to bring the app forward.
- On macOS, typing into TextEdit with its document focused and in front was
  refused because the system-wide query for keyboard focus answered nothing.
  The desktop helper now asks the app in front for its focused element when
  that query is empty. Rebuild the helper (the refusal prints the commands)
  to pick it up.
- `desktop.act`'s report after typing or a key press read the field while the
  app was still taking the keys in, so "Hello from Tavi" came back as "Hello
  from". It now waits, briefly, for the field to settle before reading it.
- With an app granted by its bundle id (`desktop.grantedApps =
  com.apple.TextEdit`), a `desktop.act` that named it only as "TextEdit",
  before any `desktop.observe`, was refused as "not granted desktop control in
  this workspace". The name is now matched to the running app's bundle id.
- On macOS the desktop helper kept taking the app that was in front when it
  started (the Terminal that ran `tavi serve`) as the app in front, so keys
  for TextEdit were refused as "Keyboard focus is in Terminal" and
  `desktop.observe` reported TextEdit as not active. It now asks which app is
  in front at each call. Rebuild the helper to pick it up.
- In a freshly started owner, a `desktop.act` before any `desktop.observe` was
  refused as "not granted desktop control in this workspace" for a granted
  app: its card read the grants before they were loaded. They are loaded then,
  and the gate still refuses an app they do not grant before it acts.
- A desktop action the gate refused showed as "desktop.act done". It now shows
  as a failed call, with the gate's reason.
- A desktop action's card asked "Why am I asked?" with "changes something that
  lasts beyond this chat (a routine, a reminder, a rule, a file)", wrong for a
  keypress. It now says the call clicks, types or presses keys in an app on
  your computer.
- `sandbox.run` refused `echo` with the argument `rm -rf /` as deleting the
  root directory: an argument was read as if unquoted. It is read as the shell
  would read it, as `echo "rm -rf /"` already was; `rm -rf /` itself is still
  refused.
- `tavi run`'s `[approval]` lines and `tavi approvals show` did not say what
  flagged a call, such as a guard mod's reasons ("acme.guard: …"). Both now
  print a `Flagged:` line, as the terminal UI's card does.
- A chat's shell could not run the owner's own Node when it was installed by
  hand under your home folder (`~/.local/node`, say) rather than by a version
  manager. That install is now readable in the sandbox when its `bin` is on
  `PATH`.
- The Plugins settings page and the model's plugin authoring guide said an
  approved plugin runs inside the owner with its privileges. An approved
  plugin runs as a confined worker; only one approved `--in-process` runs in
  the owner's process.
- The refusal printed while the desktop helper is not built now says what to
  do when `swiftc` stops at "redefinition of module 'SwiftBridging'" with the
  Swift 6.1 Command Line Tools ([DESKTOP.md](docs/DESKTOP.md#build-the-helper-with-the-command-line-tools)).

## 0.1.0 — first release

The first release published under the MIT licence. Tavi runs from a clone of
this repository: there is no npm package.

### Added

- **A new look for the web canvas**: the Pine & Sun palette, Bricolage
  Grotesque as the display face, the sprout mark and wordmark, a floating
  composer, a greeting on a new chat, and small moments of motion.
- **Smarter schedules**: one cadence engine (several times a day, every N
  hours, monthly, yearly, once, until), cheap pre-checks that skip the model
  call when nothing changed, watchers, webhook triggers and email triggers,
  per-fire and monthly token budgets, retries for transient failures, a fire
  ledger, and notifications only when there is something to say. Schedules and
  routines can be created and changed from a chat, and "Repeat this…" turns a
  chat that worked into a draft.
- **To-dos** (`tavi todos`, the `todos.*` tools) that work with no setup and
  defer to a task app connected over MCP (`tasks.home`).
- **Skills**: importing Agent Skills packages, skills the agent proposes for
  review, on-demand loading (`skills.read`, `skills.search`), use counts, and
  `allowed-tools` as a ceiling, never a grant.
- **Experimental desktop control** on macOS (`tavi.desktop`, off until
  enabled).
- **Browser**: site recipes that can replay, site notes, long forms filled in
  one `browser.batch`, tabs, frames, downloads, page dialogs, an opt-in
  agent signature, and a model's own computer-use tool for acting by sight.
- **Memory**: forget and replace from a chat, past facts on request, recency
  and confirmation in recall ranking, and an always-in-context profile.
- **Models**: native Anthropic Messages connections, and provider failover
  when a stream stalls (`--first-byte-timeout`, `--idle-timeout`).
- **Tools**: `math.eval`, `artifacts.read`, paged `web_fetch`, a richer
  `http.request` and file tools, and `sandbox.run` lines approved command by
  command.
- The owner watches its own memory, descriptors and children; `tavi doctor`
  and the Activity view warn on sustained growth. Offline `tavi doctor` runs
  SQLite's quick integrity check, and the full one with `--deep`.
- A new data directory keeps its credential key in the OS keychain, so
  credentials are encrypted from the start; `tavi credentials key` moves it.

### Changed

- An idle owner sleeps until its next due work, and the Command Center updates
  on writes instead of polling.
- Image, document and video bodies sent to a model are kept between steps.
- Commands load their handlers only when they run; past-chat search, the
  database's hot queries and the web canvas's first load are faster.
- The lean tool layout is the default: rarely used families wait behind
  `tools.search` (`models.toolDeferral`).
- A Node.js older than 22 gets an upgrade message before the CLI loads, and
  `pnpm install` refuses it; the floor stays 22.21.0.
- **Settings** has its own grouped navigation (Workspace, Connections,
  Control) in the left column instead of a row of tabs.
- The Command Center shows "Coming up" once on Schedule; the heartbeat's
  on/off control is a switch.
- The chat composer grows with what you type; the footer strip names the model
  by its own name (`Model: gemini-3.8-flash`); a grouped approval offers
  **Allow once**, with its explanation behind "What does this allow?".
- Empty states say what is true: the chats list ("No chats yet", "No archived
  chats"), Connected apps, and Plugins, which folds its core built-ins under
  "Core (always on)".
- `tavi schedules agenda` and `tavi todos list` print aligned columns, the id
  last.
- Smaller fixes from the same review: a plugin nobody has approved says
  "awaits review" rather than "disabled" and "not composed"; a refused key,
  Welcome and Settings link to the provider's page for creating a key rather
  than its API reference; a chat's later turns no longer say "Continues chat"
  with an internal id; System prompt's Save says "use the shipped default"
  only when that is the change. A chat with no title and no prompt is
  "Untitled chat" (one replayed after a reload, "Earlier chat") in its header,
  the chats list and Activity, never its task id. A round `tavi run
  --approval deny` refused says "automatic denial (--approval deny)", in the
  terminal and the canvas, not "automatic approval".

### Fixed and hardened

- Turning a plugin off no longer leaves the model or the person pointed at it.
  `tavi.localmessaging` is core, since the terminal's and canvas's chats go
  through it. Flight search, `web_fetch`, `http.request`, site notes and
  desktop control name the browser's tools only while the browser is on.
  `tavi onboard` names no particular channel or app, and the built-in
  onboarding flow offers the installed channels when Telegram is not one of
  them. Settings → General and Settings → Models hide the browser, flight
  search and video settings while their plugin is off. A plugin tool can
  declare `requiresTools`, so a tool that needs the browser is offered only
  while the browser is on (jobs' `fill_plan`, trends' `profile` and `ingest`,
  places' `reconcile`).
- The shell approval reads command lines the way `/bin/sh` does, cross-checked
  by a second parser; home and root deletes are refused in every spelling.
- `http.request` dials only a pinned public address; the browser holds every
  approved call to its host, including frames on other sites.
- A Gmail sender is verified only by an aligned DKIM signature; channel
  ingress budgets are per address.
- Forgotten text leaves no bytes behind in the database or its write-ahead
  log.
- When the agent tried to close a browser session's last tab, the refusal named
  `browser.close_session`, a tool that does not exist; it names `browser.close`.
- `tavi projects --help` no longer offers `--google-service-account-ref`, which
  no action accepted; `projects.json` carries that setting.
- Routines work on models that wrap their JSON in a Markdown fence, such as
  gemini-3.8-flash: the activation check read every such answer as malformed,
  so the routine never activated. One dropped or retryable provider answer no
  longer fails the check, and a new routine's run may make 12 model calls
  instead of 5, so research that searches one query a turn finishes. A
  routine made before is raised to 12 once, on the owner's next start, by a
  revision Tavi saves (archived routines, and ones whose latest revision
  failed its check, keep 5). Research's last call within its budget writes up
  what it found instead of being refused, and a failed run's page says why.
- A turn that spent nearly all its steps on tool calls could end on the
  workflow engine's own recursion limit ("Recursion limit of 41 reached")
  before its last step, which answers with what it gathered.
- Settings → Models no longer says the Embedding role uses the default: it is
  unset until bound, and memory search matches words only until then.
- On a phone, the composer's model picker gets its own row and the footer
  strip no longer runs off the screen.
- Many browser, schedule and routine fixes.

### Documentation

- A guide to the daily brief ([REPORTS.md](docs/REPORTS.md)), the owner's IPC
  messages ([IPC.md](docs/IPC.md)), a catalogue of every built-in tool, an index
  of the docs ([docs/README.md](docs/README.md)) and of the examples.
- Screenshots of the web canvas and the terminal, diagrams of the main
  mechanisms, and a banner; `scripts/docs/` retakes them.
- CLI.md covers every command and flag `--help` offers, and a test keeps it so.

# The web canvas: `tavi ui`

This covers `tavi ui`, the browser front end to a running owner: starting it
and how it is secured, the page's layout (chats list, conversation, chat
panel), the chat itself, the Command Center, Settings, addresses, keys and
accessibility. The terminal front end is in [TERMINAL-UI.md](TERMINAL-UI.md);
the agent's browser and its live view are in [BROWSER.md](BROWSER.md). Every
flag is in [CLI.md](CLI.md#tavi-ui).

```bash
tavi ui [--print-url] [--port <n>] [--idle-exit <minutes>] [--data-dir <path>]
```

To keep it running with nobody at a terminal, install it as a service with
`tavi service unit --ui` ([Operations](OPERATIONS.md#running-the-owner)).

## Starting it

`tavi ui` serves the canvas on `http://127.0.0.1:<port>` (any free one, or the
hub's while that is on, unless `--port` names one) and bridges it to the running owner (exit `4` without
one). It opens a one-time link in your browser (`--print-url` prints it
instead); press **Enter** where `tavi ui` runs for another link (a new tab needs
its own, unless you are [signed in](#signing-in)), and Ctrl-C to stop it. The owner and its runs are untouched. A tab
whose sign-in has ended (`tavi ui` restarted, or 12 hours passed) says so; run `tavi start`, or open
a new link in that same tab and it loads again and signs in with it.

The canvas is the `web-ui` pack: the package `@tavi/canvas`, its built page,
installed beside the CLI (the prebuilt installer adds it). `tavi ui` serves it
from there, and only there: the CLI carries no copy, so a core-only install
has no web UI. Without it, `tavi ui` prints `The web UI is not installed.
Install it with: tavi plugins install web-ui` and exits `4`, owner or not;
`tavi serve` still starts, says once in its log that the canvas is not
installed, and offers no plugin's UI.

`--idle-exit <minutes>` stops `tavi ui` once no tab has been open that long;
asking for another link starts the wait again. On a device
(`TAVI_PROFILE=device`) it defaults to 15: the web UI is for setup and
approvals there, started when you need it rather than at boot, and it gives
its memory back to the voice loop once you close the tab
([LOW-MEMORY.md](LOW-MEMORY.md#the-device-profile)).

### From the rest of your home

[FAMILY-HUB.md](FAMILY-HUB.md) sets all of this up, start to end.

`tavi hub on` lets other people, and your own other devices, use this Tavi: it
asks for your name and a password, and Tavi's page (`tavi start`, or a running `tavi ui`) then answers at this
computer's addresses on the home network too, where each person signs in.
`tavi hub off` closes them. [`tavi hub tailscale on`](CLI.md#tavi-hub) adds
an HTTPS address for the devices in your tailnet, and a
[reverse proxy](CLI.md#behind-a-reverse-proxy) of your own can add another. The others are plain HTTP, so
turn the hub on only on a network you trust. See [CLI.md](CLI.md#tavi-hub).

### Signing in

While the hub is on, a browser nobody is signed in on opens a sign-in page, with
the name of your home if you gave it one. It
shows a tile for each name that signed in on that browser before (the last
eight; kept in the browser, never a password), or asks for a name where it knows
none. "Keep me signed in on this device" lasts thirty days from the last use;
without it the sign-in ends with the browser, or after twelve hours. The page
speaks the browser's language when Tavi has it, until somebody signs in. Once
it is connected it takes up the language that is set for the home before it draws
the conversation, so that nothing is shown first in another; it waits a second
for that at most.

The top bar then has your account button. **Your account**, there, opens Settings → **Account**,
which lists where you are signed in: each device's browser, where it connected from
and when it was last used. **Sign out** beside one ends it at once: its pages
leave for the sign-in page. Signing out, or another person signing in, clears
what the browser kept of your use of Tavi; the names on the sign-in page and the
language stay. Whoever forgets a password gets a link for a new one from an
admin (Settings → People); the main admin sets theirs with `tavi people password
<name>` on Tavi's computer. With the hub off none of this is shown.

**Sign in on another device**, in the account button's menu, spares you typing
the password on a phone. It shows a QR code, and eight letters to type on a
device that has no camera (its sign-in page has **Use a code from another
device**). Once the other device gave the code, the first one says what it is
and where it connected from, and asks: **Allow** signs it in as you, **Not mine**
turns it away. The code works once, for five minutes, and stops working after
five wrong ones, when you close the dialog, or when you make another.

Settings → **Account** is each person's own: the name they sign in with and
the others see, their password, their language and their time zone, and where
they are signed in. A language or a zone is
saved as you pick it, and its row says **Saved**; a name shows **Save** beside
it once you change it. What Tavi does not take is said on the row, and the
language or zone from before is put back. A language or zone left at "As the
household" is the one under Settings → People; one of your own
is what Tavi uses with you, on the page, in your chats and on your channels, and
your heartbeat's hours go by it. Schedules, reminders and to-dos made before a
change keep the zone they were made in. A name somebody else here has is refused.
**Change…** beside Password asks for the one you have now and a new one, which
signs you out on every other device. **Clear…** beside Browser profile forgets
the sign-ins and cookies the agent's browser keeps for you; nobody else's agent
uses them.

Everyone decides for their own chats: what waits for a yes is in your Command
Center and notifications if it is in your chat, and in nobody else's. What waits
in the chat of a [device of the household's](DEVICE.md#in-a-household) is in every
admin's, and the first answer counts. **Always
allow** makes a rule for your chats only, which you can remove in Settings →
**Permissions**. A member's agent cannot use the computer's screen, camera and
folders, or the device beside it ([SECURITY-MODEL.md](SECURITY-MODEL.md#in-a-household)).

### People

Settings → **People** is an admin's, and there while the hub is on: everyone who
signs in or writes to this Tavi. **At home** are those with an account and the
invites nobody answered yet; **Only on a channel** are those who write on a
messaging channel and have no account. Each person's row opens a page of their own.

- **Someone who lives here** → **Invite…** asks for a name and a role, and makes a
  link. Copy it, or let the person scan its QR code off your screen; it works once,
  for seven days. When this Tavi has an address at home and one over Tailscale,
  choose which the link carries: a Tailscale one opens only on a device that is in
  your Tailscale network. The link is shown once. **New link** on the list makes
  another in place of a lost one, which stops working.
- **Someone who only writes to Tavi** → **Pair with a code…** lets a person write on a
  channel, with no account here ([below](#who-writes-on-a-channel)). **Invite…** on
  their page makes their account later: they keep the chats and memory they have
  from that channel.
- Whoever opens the link says what they are called, chooses a password and is in
  their own Tavi. The link's token leaves the address bar before anything is
  asked for. A link already used, cancelled or past its time says so.
- A person's page (`/settings/people/<id>`) has:
  - **What they may do**: their role;
  - **How they reach Tavi**: the devices they are signed in on, each signed out from
    there, and the channels they write on, each with **Unlink…**; **Another channel**
    pairs one more;
  - **Account**: **Send a reset link…** for a new password (good once, for an hour),
    and **Remove**.

  A new role and a removal sign them out everywhere. The main admin, who set Tavi up,
  keeps their role and cannot be removed.
- Somebody taken out stays on the list with the day what they left here is
  erased, 30 days later. Until then `tavi people export` on Tavi's computer
  makes a copy for them ([PRIVACY.md](PRIVACY.md#somebody-who-leaves-the-household)).
- When you signed in more than fifteen minutes ago, a change of role, a removal, a
  password link, an invite of another admin and a channel sender allowed as
  somebody else's account ask for your password again. So does turning Tailscale on or
  off, and the home network off, in [Access](#access), and letting a board in,
  approving one, or taking one out in [Home devices](#hardware).
- A speaker or a screen beside Tavi answers as the household, whoever talks to it
  ([DEVICE.md](DEVICE.md#in-a-household)); the page says so under the list.
- With one admin only, the page suggests naming a second, who can help when the
  first is away or has lost their phone.

`tavi people` does the same in a terminal ([CLI.md](CLI.md#tavi-people)).

#### Who writes on a channel

A channel answers nobody until you let them write. **Pair with a code** spares
finding out their id there. It asks:
- **Where they write**, when there are two connections or more;
- **Who is this?**: **Me**, one of the people Tavi knows, or **Someone new**, with their
  name. The first ever to write is taken for you. What you write there joins your own
  chats (and Home, with `chat.home-dm`), and you approve what Tavi asks right in that
  chat.

**Get a code** then shows a one-time code to send on the channel
(`/link XXXX-XXXX`), and on Telegram also a QR code and an **Open in Telegram** link
(`https://t.me/<bot>?start=XXXX-XXXX`). Once it arrives, the page says who sent it, and
nobody is let in before you confirm. **Allow without a code**, folded, takes the
sender's id instead, if you know it.

Somebody new uses the workspace's tools and models and keeps a memory of their own. A
round of approvals in their task is shown to them as waiting for you, and only you
decide it (in the app, with `tavi approvals`, or by its token from your own chat). A
question the agent asks them, they answer in their chat, or you answer for them from
the inbox (or `tavi approvals answer`).

Where nobody signs in, the page is this list alone, **Who writes to Tavi**, with
**Somebody else** to pair the next one.

### Access

**Settings → Access**, for an admin while the hub is on, shows every place Tavi
can be opened from, each reaching further than the one before:

1. **This computer**, always.
2. **Home network**: the addresses other devices of the home open, and which of
   them answers now. They are plain HTTP: browsers switch the microphone and the
   camera off there, and anyone who can watch your Wi-Fi can read what is sent,
   a password typed on the sign-in page included. Turning it off signs everybody
   out, takes Tailscale down with it, and is undone with `tavi hub on` in a
   terminal.
3. **Tailscale**: turns on the HTTPS address at this computer's name in your
   tailnet, as [`tavi hub tailscale on`](CLI.md#tavi-hub) does. What is missing
   is said there, and nothing changes until it is mended.
4. **Your own address**, where a [reverse proxy](CLI.md#behind-a-reverse-proxy)
   of yours is named in a terminal.

At an HTTPS address a phone keeps Tavi on its home screen, with an icon and a
window of its own: **Add to home screen** or **Install app** in Chrome's menu,
**Share → Add to Home Screen** in Safari. On an iPhone that app keeps its own
sign-in, so it asks for one the first time. **Notify me** does nothing on a
phone, in the app either: what waits for you there reaches you by a messaging
channel. A desktop browser also offers to install Tavi at this computer's own
address. With the hub off that app cannot open by itself, since each window there
needs a link from `tavi ui`.

The home network has an address by number and one by name, such as
`http://study.local:8790`. The name is easier to type, and some phones and networks
cannot find it. **Show QR code** opens an address on a phone, the one by number
where there is one. An invite, a password link and a
pairing code carry the address that reaches furthest, and let you choose another.

<a id="hardware"></a>

### Home devices

**Settings → Home devices**, for an admin, is the home's own small devices and the
boards they are made of ([DEVICE.md](DEVICE.md#devices-by-name)). Those that wait
for you come first. A device whose program and this Tavi are of different
releases, so that Tavi cannot read what the device says it is, has **Needs an
update** on its line, and not that it waits for you: nothing of it can be
approved. Its page says that nothing that it does is used until one of the two
is updated. A setting that its maker gave no title is called by
its name in plain words (**Temperature offset**).

- **Find a new board** looks for boards on your network that say they can join
  ([DEVICE.md](DEVICE.md#a-unit-that-joins-with-a-ticket)), or asks the one at an
  address you give. Each is shown with its maker, whether it was built by hand, whether
  whoever holds it can read your Wi-Fi's password from it, and which device you approved
  the same for. **Join** opens the same window as **Add it** below, and asks for its setup code: type the eight digits, or scan the label
  with the camera. The picture is read in the page and goes nowhere; where the browser
  gives the page no camera, as over plain HTTP, a phone takes a photo instead. Only
  boards that are on the network already are found: a browser gives a page opened from
  Tavi's address no cable and no Bluetooth, so for one with no network yet the page names
  the command to run at the computer it is plugged into.
- The same page lists the serial ports of Tavi's own computer that nothing of yours is on,
  on macOS and Linux, for a board with no network of its own, such as an Arduino Uno.
  **See what it is** has Tavi listen there: that restarts many boards, so Tavi opens no port
  before you say which. The door's program must run: turn home devices on, or run `tavi door serve`. The board says what it is, which
  takes a few seconds, and then waits for you as any other does ([DEVICE.md](DEVICE.md#a-board-on-a-cable)).
- **Lights and plugs** has **Add**, for a light or a plug from any maker
  ([Add your lights and plugs](use-cases/get-started/add-your-lights.md)). The window asks one thing at a time: whether it is
  new, which app has it, its code (typed, or read off a photo in the page), and the Wi-Fi of one that is
  on none. Close it while one is being added and that goes on; **See how it goes** opens it again.
  Home Assistant is one of its choices, and has a line of its own here once it is connected, with how it
  is ([Connect Home Assistant](use-cases/run-and-maintain/connect-home-assistant.md)); **Check the list** has all that
  waits for a room, where that is several. **Other names of your rooms** are what else you call a room.
  Below, each room has its lights and plugs, each a line with how it is (**On · 40%**, **On · 2,000 W**,
  **Cannot be reached**) and its switch, and
  **All lights** where there are several; a strip has a switch for each outlet. A press at the switch of a light or plug says under its line what it did and when. A switch that is not yours to
  press stands still and says why. The arrow at the end of a line opens one, and so does the name of a light or a plug, as the card that a chat shows of it
  ([below](#what-an-answer-was-about-of-the-home)), in a window that is called by what it is (**Light**, **Plug**), or by its name where it has no card, as a sensor or a meter: its switch, how bright it is, a white's tone and its colour where it has them. Under the card are its name, its room, what is
  plugged in, **Blink it**, **Replace it with a new one** and **Remove**; and of one that measures, what
  it used today and in seven days, and **Remember what it uses**
  ([HOME.md](HOME.md#what-it-draws)). **Power**, under the rooms, says it of the whole home and by room.
  Where others have accounts, **Whose rooms are they?** says of each room whether it is one person's
  ([HOME.md](HOME.md#one-persons-room)).
- **A device that asks to be added** is at the top of the page, and Settings has a dot for as
  long as it asks. It asks because somebody picked this Tavi on its screen
  ([LINK.md](LINK.md#3-over-the-network-classes-w-and-l)). The name is what it
  calls itself. **Add it** shows three numbers: choose the one on the screen of the device in front
  of you, and once it was found press **Yes** there. A device that shows a code of eight digits
  is asked for that. The window then waits until the device has come, and goes on to its name and
  **Let it in**. A number that is not among the three, or a wrong one, adds nothing, and you
  choose this Tavi again on the device. **Not mine** takes it off the list for ten minutes. Every admin sees the same list,
  and one that somebody added or turned away is gone from all of them.
- **New devices list this Tavi as** says the name a device shows when it looks for one near it, and
  where it is then reached. **Change…** gives it another, which everybody on your network can read.
  The page also says when a device will not find this Tavi by looking, as in WSL2 without its
  mirrored network or in a container.
- A board that joined in another way, or whose window you closed, waits here. Look at what it says it is,
  say whether it is **a device by itself** or **a board of** one you have, in another
  board's place if you like, name it, and **Let it in**; or **Turn it away**.
- **Add a device** asks what the home calls it. Once you approve what it is, its chat is among yours, a
  sensor's too, unless it has nothing to be asked, as a box of buttons.
- **For the whole home** has what holds for every room and every screen at once: which readings are
  remembered and for how long, and from where to where a room is comfortable, until you say otherwise for one
  room, or that a room is outside. It asks before anything remembered is deleted.

Each device is one line of the list, with what it last measured and whether it is online, away or waits for
you. The line opens the device's own page, which has an address of its own (`/settings/hardware/kitchen`):

- **What waits for you** is at the top: what the device or a new board of it says it is, what it has and can
  do, every text its maker wrote, and what is different from the one you approved.
  **Approve** puts in force what you see, and nothing that came since. A text that
  reads like an instruction, or hid characters, is marked, and you say that you have
  read it first.
- **Whose it became**: a device nobody chose for answers as the household once people have accounts. The main admin is asked to
  **Make it mine** or **Keep it for everyone**. Reminders of yours that were set at it are listed, all ticked: untick
  what stays yours, and give the rest to the household, where everyone sees them.
- **Now**: how each door, window and alarm of it is, what each of its boards measured last and when, or that it
  is too old to go by, its last button press, its battery, and its signal while it is connected. A sensor that is
  not heard is never called closed or quiet
  ([DEVICE.md](DEVICE.md#doors-and-alarms-of-your-own-devices)), and what a sensor of whether somebody is there
  says is not shown.
- **Everyday**: its name, **Whose is it?** while people have accounts, or it is the household's (everyone at home, or one person;
  [DEVICE.md](DEVICE.md#in-a-household)), its **Room** (one there is or a new one, and each reading in its own where the device has
  two of one kind), its volume and its brightness. Each is saved as you change it. A place that is no room, as "By the window", stays
  when you choose a room, and has a line of its own.
- **When it is away**, for a device that [comes and goes](DEVICE.md#a-device-that-comes-and-goes), such as one in a car: after how many
  days away your [heartbeat](HEARTBEAT.md) tells you of it, or never, with a word where that is off, and whether what it last measured is kept. The page says since when it is away, and shows
  its last figures as those of that time. The switch is beside **Approve** as well, on at first.
- **Faults**, for a device that [says which it has](DEVICE.md#the-faults-a-device-has): for each of its lists the codes in it and when it
  was read, "None" where it looked and found none, that it has some it did not name, or that it was not read yet, with the times of each code, also of those that are
  gone, under **Details**. For each list you choose what a new one does: **Tell me soon**, **Tell me** or **Only when I ask**. Below
  are whether they are kept, and for how long one that is gone is. The page says that the times show when the device was in use.
- **Each door, window, leak, smoke or carbon monoxide sensor** has a group of its own, with its room and a name you
  give it ("Under the sink"). A sensor of whether somebody is there has a room.
- **Screen**, for a device that has one: for each kind of reading in your home, whether its screen shows it always,
  when somebody asks, or never.
- **Voice**: the language and the voice it speaks with ([DEVICE.md](DEVICE.md#how-it-speaks)).
- **Who can use it**: a table with a line for each admin and each other device, where you tick whether their chats
  know the device is there, read what it measures, have it say, show and do things without asking you first, look
  through its camera without asking you first (where it has one), change its preferences without asking you first
  (where it has settings), learn whether it senses somebody there, and be told its faults (where it says which it has). Each member of the household
  has a line there too, with that last one alone: the code and the day, never the hour
  ([DEVICE.md](DEVICE.md#which-chats-may-read-a-device)). Below it are the only tools its own chat may use, and which
  other devices, and which chats with a short name, that chat may tell or ask something
  ([DEVICE.md](DEVICE.md#a-devices-chat-and-the-others)).
- **Rules** has a button of it, somebody arriving, or a fall do one thing with no agent asked, such as stopping
  another device ([DEVICE.md](DEVICE.md#what-a-device-sets-off-by-itself)); what its maker suggests is listed to
  fill the form in.
- **All its settings** has every setting of the device: the value it says is in force, what was wanted where that is
  another, and a control to change it, also while the device is away: a switch, a slider for a number with a least and
  a most, a choice among its words or among the usual lengths of time, and a field to type any other number, or one
  that nobody has said yet. You can pin a value, so that it comes back when
  it is changed at the device, and say who may change it. What keeps somebody safe or unseen is only shown
  ([DEVICE.md](DEVICE.md#what-a-device-is-set-to)).
- **About this device** has what it is in your own words, kept beside its maker's sentence, its
  [properties](#a-devices-settings-and-properties), what its
  buttons ask (set at Tavi's computer, with `tavi device button`), its boards and what its maker says.
  **Correct…** beside a reading takes what an instrument you trust shows, has the device measure once more if it
  can, and sets its correction to the difference; one that cannot is corrected by its last report, and not twice by
  the same. What was remembered before is not changed, and **Back to uncorrected** takes the correction away
  ([DEVICE-MANIFEST.md](DEVICE-MANIFEST.md)).
  **Let a board in** gives a six-digit code for one board, says where the board connects and until when the code is
  good, and tells you when the board has joined. While boards cannot join yet the page says so, and **Turn on home
  devices** opens [the door](CLI.md#tavi-door) and keeps it open, also after a restart where Tavi itself starts then;
  **Turn off** in the same place closes it. Where Tavi cannot run it by itself, the page gives the command. **Replace** gives a new
  board the place of an old one, and taking a board out is behind **⋯**. A board on a cable says which port it is on.
  One that was reset says since when it is gone, and is offered its old place when it joins again. **Remove…** is last:
  its chat stays. While an alarm of the device sounds, the page names that sensor and asks once more before it takes
  the device or the board out.

Which devices may approve something on their own screen is not here: that is said at
Tavi's computer, with `tavi device approvals`. `tavi device` does the rest too
([CLI.md](CLI.md#tavi-device)).

### On a device

`tavi device ui` is `tavi ui --print-url --idle-exit 15`, for a board with no
screen: it prints the sign-in link. The canvas still listens on `127.0.0.1`
only, so from a phone or laptop forward its port over SSH and open the link
there:

```bash
tavi device ui --port 8790                     # on the board
ssh -L 8790:127.0.0.1:8790 tavi@board          # on the laptop, then open the link
```

`tavi device ui --listen 192.168.1.20` serves it on that one address of the
board instead, for a phone on the same network. It is refused unless the board
has that address, and never on `0.0.0.0`, `::` or a link-local address: the
page's one origin is that address, and the one-time link, the cookie and the
secret are checked as on `127.0.0.1`. But the page is plain HTTP: anyone who
can watch the network can read it, and take the link, the cookie and the
secret to use the page as you, approvals included; `tavi device ui` says so
when it starts. On a network you do not fully trust, use SSH.

To open the link, `tavi ui` hands it to your system's opener. On macOS that is
`osascript`, which reads the link on stdin, so it is never on a command line.
On Linux it is `xdg-open`, whose command line other accounts on the same
computer can see in the process list while it runs — and a browser started
that way keeps it there. After opening one there it says so on stderr. On a
Linux computer other people have accounts on, use `tavi ui --print-url` and
paste the link yourself: it is then never on a command line. On a computer
only you use, there is nothing to do. The OAuth sign-ins (`tavi mcp login`,
`tavi apps connect`, and the OpenRouter and ChatGPT sign-ins in
`tavi onboard`) open their sign-in page the same way, and say the same on
Linux. On a shared computer, `--no-open` on `tavi mcp login` and
`tavi apps connect` prints the sign-in address instead.

After updating Tavi, rebuild with `pnpm run build` and restart both `tavi serve`
and `tavi ui`, then reload open tabs, so the owner and the bundled web assets
match.

### Security

- With the hub off, the canvas binds `127.0.0.1` only, unless `tavi device ui --listen` names
  one address of a device ([On a device](#on-a-device)). With the hub on it also answers at this
  computer's addresses on the home network, over plain `http`, and there asks for a name and a
  password ([Signing in](#signing-in)). It announces those addresses there, for the phone app to find. To use an owner on another computer,
  run `tavi remote connect` and `tavi ui --data-dir ~/.tavi-remote/<host>` on
  this one ([OPERATIONS.md](OPERATIONS.md#using-the-owner-from-another-computer)).
- The link's token, in the URL's fragment, works once, within a minute, and is
  exchanged for a session cookie and a secret the tab keeps. Both are needed to
  reach the owner, and no other local server can obtain the secret.
- A session opened from a link lasts 12 hours; a new tab, or a session past that, needs a new
  link. A sign-in lasts 30 days from its last use, or 12 hours when "Keep me signed in" was left
  off, and opens any tab of its browser. The browser keeps the names that signed in on it, and no
  password.
- The page cannot stop the owner, recover tasks or run diagnostics (`shutdown`,
  `recover` and `doctor` are not bridged). Through the page, a stored model key
  cannot be moved to a new address.
- What a run shows, tool input and output included, reaches the page as it is:
  a browser extension with access to `127.0.0.1` can read it.
- The canvas acts as workspace `default`, principal `operator`.

## The page

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screens/chat-answer-dark.png">
  <img src="assets/screens/chat-answer.png" alt="The web canvas: the chats list on the left, the conversation in the middle under the chat's name and state, and the button that shows the chat's panel at the top right">
</picture>

The page is three zones: the chats down the left, the conversation in the
middle, and **this chat's panel** on the right. The header carries **Chat**,
**Ideas** (when the owner offers it), **Center** (the Command Center, when the
owner offers it) and **Settings**. Tavi's mark at its left says whether the
page is connected to the owner: in its own colours when it is, grey when it is
not, and breathing while it connects (its tooltip says which in words).

At phone width the composer keeps the model picker on the row between the
attach and send buttons, cutting a long name with an ellipsis. The picker's
list is compact, its rows at its search field's size.

### The chats list

The list is Home, what you pinned, and then five sections: **My chats**, **People**
(who writes to Tavi from a chat app, and groups there), **Shared** (chats you
are in with others at home), **Devices**, and **Automatic** (the chats of
schedules, reminders, routines and `tavi run`). An empty section is not
shown. Each has its name and how many it holds, shows its first rows, and ends in
**See all**, which opens the section [on a page of its own](#a-section-on-its-own-page).

<img src="assets/use-cases/chat/give-a-chat-a-purpose/03-open-the-menu-on-its-row.webp" alt="The chats list with Home and a chat under My chats, and the menu of the chat's row open: Pin, Rename, Mark as unread, Settings and Archive" width="900">

A row is a picture of what it is, its name, and one thing at the right: **Needs
you**, **Working…**, **Failed** until you have opened it, or when it was last
touched. A square is a chat with Tavi, a circle is people, and a device has a dot
that is filled while it is connected. A finished chat you send another message in
reads **Working…** as soon as it is sent.

- **What needs you** is counted in a strip on top. Pressing it leaves only
  those, from folded and hidden sections too, and pressing it again brings the
  rest back. A chat that needs you is always listed, though its section is folded
  or it is archived.
- **Devices** are listed by room, one row each whatever was said to it and
  when: opening it opens the chat it speaks in now. At the right it says that it is
  away and for how long, that its battery is low, or what it measures, or, while it is connected and none of these is to be said, when it was last spoken to. **Failed** is there before these when it could not
  answer the last time, until you open its chat. **Mine**
  marks a device that is yours alone. To an admin a row also says **To approve**, of a device that said what it is and
  waits for your yes, and **New version**, of one whose new firmware says something else; it counts as something that
  needs you. One nobody has talked to, or whose chat only admins read, opens a page of its own that says so, with its
  [settings and properties](#a-devices-settings-and-properties). When the owner cannot tell, nothing is said.
- **On a phone** the list has the whole page, in rows of two lines, and the chat is back once you pick one. Under the
  search, **All**, **Mine**, **People**, **Shared** and **Devices** leave one part of it, whole, though you folded or hid
  it; a part with nothing in it is not offered, and the next visit begins with all of them. **Settings…** and
  **Properties** open over the list as a page of their own, and closing it, or going back, leads to the row you opened it
  from; opened from a section's own page, it leaves you in that chat.
- **Your chats are now sorted by who is in them.** stands on top for whoever had chats before the list was sorted so,
  until they press **Got it**, on every screen of theirs.
- **Search** covers every chat, archived or not, by its name, its summary, its first
  words, its last answer and the name of anybody else in it, and devices by name and room, in capitals or not; what it finds stands in
  place of the list. It takes `status:` and `origin:` as well
  (`status:failed, origin:schedule`).
- The button beside the search has **Arrange the list…**, where sections are moved, hidden
  or shown and devices stand by room or not, **All devices** and **Archived chats**. How you
  arranged and folded the list is kept for you by the owner, so it is the same on
  every screen. With more than 12 devices you can fold each room on its own: press its name, which also says how many are in it.
- **⋯** on a row is everything it can do, in a menu: a right click on the row opens it
  too, and on a touch screen a finger held on it. At phone width it is a sheet at the
  foot. Beside most entries stands the letter that chooses it while the menu is open.
  The same menu is in the header of the open chat and on the sections' own pages. What
  you may not do is left out:

  | Row | What its menu has |
  | :-- | :-- |
  | A chat of yours | Pin, Rename, Mark as unread; Settings…, Share… (or People…, once shared), Start afresh; Archive, Delete chat… |
  | A person or a group | Pin, Rename, Mark as unread; Settings…, Start afresh; Archive |
  | A chat shared with you | Pin, Mark as unread; People…; Archive for me, Leave (unless it is shared with everyone at home) |
  | A device, for an admin | Pin, Rename; Settings…, Properties, Who can use it…, Start afresh; Hide from the list, Open device page |
  | A device, for a member | Pin; Properties; Hide from the list. For a device of their own, Settings… and Start afresh too |
  | Automatic | Pin; See its runs, Change the schedule…; Archive |
  | Home | Mark as unread; Settings…, Start afresh |

  **Rename** puts a field in the place of the name: Enter saves it, Escape leaves it. A
  chat given an empty name goes back to its own title, and a new name for a device is the
  device's. **Start afresh** has the next message begin with nothing said before it given
  to the model; the chat keeps all of it for you to read. While something runs or waits
  for an answer there, it is refused.
- Archiving a chat or hiding a device is done at once, with **Undo** for ten seconds. The
  **Devices** page has the hidden ones, and your
  earlier chats with devices, those you removed or gave away too. A chat's unread dot clears once you have looked at
  it. These marks are kept by the owner, each person's their own, and stay on the
  place: a pinned device or conversation stays pinned when a new chat begins there. The chat from before a `/new` leaves the
  list, unless it still needs you or you mark it as unread: it is on its section's own page.
- While Tavi cannot be reached, the list stays as it was, and says that it
  may be old.
- **New**, above the list, begins something new (press the letter shown to choose
  it): **New chat** is a chat of its own, with nothing of the chat you were in
  (nor its untrusted-content flag); **New chat with a purpose…** asks for its
  icon, name and purpose first (see [Setup](#this-chats-panel)); **Private chat** has no
  memory and is forgotten a day after its last message; **Side chat of this
  one**, with a chat open, carries on from it with what it read (and its flag).
  An admin also has **Add a device…**, which opens **Settings → Home devices** at
  its form. The canvas empties, the box says what your next message starts, and
  picking a chat again ends the empty canvas. The folded sidebar's rail, as on a
  phone, has **New** too. The keyboard sheet's entry is **New side chat** with
  Home on, and **New chat** with Home off. An empty canvas, this one or
  Home before its first message, greets you for the time of day in the
  workspace's time zone (**Good morning**, **Good afternoon** or **Good
  evening**, and plain **Hello** from midnight until five) above where the
  first prompt goes.
- The list folds from its own header: the control at its top-right collapses
  it to a rail, and the rail's control brings it back. On a phone, pulling the chat
  or the list down past its top does not reload the page; pulling from the header does. Picking a chat there
  opens it, whichever route you were on.
- A worker is never listed as a chat: the chat that delegated to it carries its
  need, and reads **Needs you**, Home too.

#### A section on its own page

**See all** opens a section whole (`/chats/mine`), with a search of its own. Older chats are read 50 at a time as you
scroll towards the foot, or with **Load older chats** there. They come **Latest activity first**, or **Newest chat first**.
**Archived** shows those you put away instead.

**Select** puts a box before each row, to do one thing with many: **Pin** or **Unpin**, **Archive** or **Unarchive** (with **Undo**), **Mark as
read**, **Mark as unread**, and **Delete…**. **Select all shown** takes every row on the page, not those a folded room
holds or that are still to be read. Deleting asks once and says how many of them are not yours to delete; those stay. It
then deletes one chat after another and shows how far it is. **Stop** ends it after the one it is at, and in the end you
are told which could not be deleted, and why.

The header, the panel and the chats list all use the owner's name for a chat:
your rename, its generated title, or **Home** for your Home.

### Home and side chats

With `chat.home` on (the default), `/` opens your Home chat; with none yet, the
first message you send makes it, or the first thing a schedule posts there. A message typed with nothing else open goes to
Home. **New → Side chat of this one** (and the keyboard sheet's **New side
chat**) makes the next message start a side chat of the chat on screen (Home or
another), which begins with background from it and reads its chat notes (see
[TERMINAL-UI.md](TERMINAL-UI.md#side-chats)).

- The chats list has Home on top, however many chats are newer, and lists a side
  chat under the chat it came from where that one is shown, unless it needs you.
  One begun from Home stands in **My chats** by itself. Before Home's first message it is
  listed there all the same, as **Home** with "No messages yet": choosing it
  opens an empty Home, and the message you send there starts it, whatever chat
  you had open before.
- A chat's notices are cards after its latest turn: the newest three, with
  **Show earlier notices** for the rest, each with **Open run** and **Reply in a
  side chat**, which opens a side chat of this chat that begins with the run's
  output quoted as background. A side chat's card offers **Open side chat**
  only, since a side chat is answered in itself, and a message another of your
  chats left offers **Open that chat**. The **Earlier chats** notice
  sits above Home's first turn, folded to one line, its list opened on a click.
- The prompt box says where a message goes: "Message Home…", "Message
  ‹chat›…", or "Queue a message for after this turn…" while a turn runs
  ("Queue a message for after the approval…" while it waits on your approval
  or review). A screen reader hears "Sent to Home" or "Queued after the
  current turn".
- A message the owner never got (it was busy past the page's wait, or refused
  it) leaves the chat and goes back in the box, under "Not sent: … Your
  message is back in the box: send it again."; the chat keeps its state.
- A busy Home keeps its rollover dividers however many notices arrive after
  them.

With `chat.home` off, the box says "Start a new chat…" on an empty canvas, and
Home is an ordinary chat pinned on top.

### Sharing a chat

While the hub is on and more than one person signs in, **Share** in a chat's
header adds people of your home to it, one by one or **Everyone at home**, now
and later. Everyone in a shared chat reads all of it and talks to Tavi there.
Adding people says that they will see everything already in the chat, and shares
it only once you press **Share it**. Home is never shared (the chats list marks
it **Only you**), nor is a chat from a messaging app, a schedule or a device. A
chat with a turn queued, running or waiting is first shared once that turn is
over.

- The chats list has a **Shared** section, whoever began the chat, with
  somebody else in it as its picture. One that
  waits for somebody else reads **needs ‹name›**.
- Each message carries its sender's name, and the box says who will see yours:
  "Message as Maya. Sam and Leo will see it."
- Each turn is its sender's. What Tavi asks during it, an approval, a question
  or a hand in the browser, is for them alone to answer: the others see
  **Waiting for Sam**, with what Tavi wants to do and no buttons.
- A message you send while somebody else's turn runs or waits is held ("Queued:
  sends after Sam's turn.") and becomes your own turn after it. One with files
  waits in the same way.
- Tavi leaves everyone's private memory out of a shared chat: it knows only what
  is said there. The memory switch, in the panel's **Setup** tab under
  **Memory**, is not offered while the chat is shared.
- The name, icon, purpose, model, notes, folders and saved history of the chat stay its
  owner's to change (**Setup** shows the others its name, purpose and model); so do **Rewind**, **Repeat this** and a fresh context.

**People in this chat** shows who is in it. Whoever began the chat takes people
out there, or presses **Stop sharing** and has it to themselves again. Anyone
added by name can **Leave this chat**; one who is in it because everyone at home
is cannot, and asks the chat's owner. What somebody wrote stays in the chat when
they are out of it, and their own turns still running or waiting there end. The
chat goes from their page within a few seconds, which says that it is not shared
with them any more.

### This chat's panel

Shut, the panel is one button at the top right of the chat, **Show this chat's
panel** (`Cmd+Shift+.`). It carries a badge: the count of what waits in the
panel's tabs, or a dot when something there changed. Open, the panel has three
tabs, named in words: **Activity**, **Files** and **Setup**, then any tab a
plugin adds.

- **Activity** counts what the chat is waiting on you for.
- **Files** counts the files waiting for your review.
- **Setup** counts the memory proposals that wait (the notes proposed for the
  chat and what it proposed for every chat). With none, it shows a dot when the
  chat's purpose changed since you last looked (saved in another tab, from
  the terminal or by someone else). Inside Setup, the **Memory** and
  **Purpose** headings carry the same marks.

Open, the panel is a column you can drag wider or narrower (double-click its
edge to reset it, drag it below 200px to close it). The page remembers, in this
browser, whether the panel was open, on which tab, with which of Setup's sections
open, and how wide. A tab
remembered from before the panel had three opens where its content is now:
Schedule opens **Activity**; Memory, Instructions and Details open **Setup**
with that section open.

When the panel would leave the conversation narrower than 480px, the chats list
folds to its rail first. Between 721px and 1279px the panel lies over the
conversation rather than beside it. On a phone it is a sheet over the bottom of
the page: drag its grip to make it as tall as you like (from a quarter of the
page to nearly all of it; dragged lower, it closes), tap the grip to move
between half and nearly full height, or step it with the arrow keys. The page
remembers the height in this browser. Shut, it is the same
one button, with the same badge. Opened from a row's **Settings…** or
**Properties**, it has the whole page there instead, until it is closed. A browser
handoff opens the panel by itself only beside the conversation: on a phone it
stays as you left it, so the sheet never covers the card's **Take control**. On a phone
the chats list starts folded to its rail, since open it has the whole page,
and folds again once you pick a chat from it. A window narrowed to 720px
or less folds it the same way, and widening brings back a list that was open.

The pencil beside the chat's name in the panel's header renames it (Enter
saves, Escape leaves it), and the new name shows in the chats list too; **Use
the generated name** goes back to the title the chat was given.

The open tab keeps up as the chat goes on: a turn finishing, or memory changing
anywhere in the workspace, reads its memory and instructions again (an edit you
have started is kept).

**Activity** starts with what the chat is waiting on you for (a round to
approve, outputs to review, a question) with **Go to it**, and answers its
question right there. Then the chat's timeline by day: each prompt it was given
and how that turn stands (a turn that stopped to ask you something says it was
answered once you sent the next message), each task it delegated, and where the chat's
instructions changed. A prompt scrolls the conversation to it (opening the
recorded prompts a reload folds away); a delegated task opens in the chat. The
task's plan (`plan.update`) shows as a checklist at the top.

At the foot of Activity, **Coming up** names the schedule or reminder that
started the chat, if one did (**Open** goes to its page: a plain schedule's, or
its routine's), and lists the reminders asked for in it, each opening its page
in the Command Center. **Remind me about this chat…** sets one from there
(delivered in the app, listed with the chat). A link goes to the Command
Center's Schedule.

**Set up a schedule…**, in Coming up's **Repeat on a schedule** (which
quotes the chat's opening message it would run again), and **Repeat this…**
among a message's actions open the **Create schedule** form filled from the
chat: its prompt (the chat's opening message, or the message the action is on), a name from the prompt's first line,
and as allowed tools the read-only ones the chat used that a schedule may list —
the owner's `schedules tools` answer, so scheduling writes (`schedules.*`,
`routines.*`), MCP tools not approved read-only, form fills and `*` are never
filled in; the form names the ones it left out. The chat's other listable tools
are offered under **Used in this chat — add**, one click each, and one that can
change or send things is named once added. **Deliver result to** starts at
**Home**, as a schedule made in a chat does. When the owner cannot list tools, the
form says so instead. A chat that searched or fetched the web and
used nothing but memory reads (`memory.search`, `memory.list`, `memory.get`) or a read-only tool
family opens **Create routine** instead, its objective the prompt, with **Repeat
it as a schedule instead** (and the schedule form offers **Make it a research
routine instead**). Neither a routine nor a schedule has memory, so a chat that
read yours is told to put what it needs in the objective or prompt. What you typed
— the name, the prompt or objective, the cadence — comes along when you switch. The chat's words
only fill an editable form: nothing is created until you save, through the same
checks as any new schedule or routine. When the chat read content Tavi does not
trust (or that could not be read), the form says so, fills in no tool (each is
offered to add) and asks you to check the prompt and tools first, since the
schedule runs unattended with them; a routine saved from such a chat carries
what it read as its provenance, even when you edited the objective before
saving (a later edit of its objective or instructions clears it). A prompt longer than the field takes is
shortened, and the form says so. It is
offered where the owner offers Schedule.

**Setup** is how the chat is set up. At its top are the chat's icon and name:
the icon's button offers 24 pictures in eight colours, and **Use the usual icon** goes
back to the one of its kind; the name is saved as you leave its field or press
Enter, and an empty one gives the chat its generated name back. The icon shows in
the chats list and in the chat's header. A device's chat is called as the device is.
In a new chat both go with your first message.

Below them are sections that fold: **Purpose**, **Model** (the one the chat uses, as beside
the box), **Memory**, **People** (who is in the chat, with **Share…** or
**People…**; for a group in a chat app, an admin's way to that app's rooms in Settings),
**Other chats** (only in a chat that can reach others) and
**Details**. One section is open at a time; choosing another's heading opens it
and folds the one that was open, and choosing the open one's heading folds it.
Setup opens on **Purpose**, unless a link named another section: a link to
"this chat's memory", such as a chat's notes in the Command Center's Memory &
skills, opens it on **Memory**.

Setup's **Memory** section starts with the chat's memory switch, a button that
says **Memory on** or **Memory off**: off, nothing is recalled into the chat
and nothing said in it is remembered, until you turn it back on. A private
chat has no switch: its memory stays off, and the section says **Private
chat**. A shared chat has none either. Below it the section lists the chat's **notes** (remembered for this chat only, for as
long as it lasts: add one, or let the model propose one), what the chat
**learned** for every chat, the memory **used in this chat** (each record its
answers were given, its scope, and when it was last used, most recent first;
a listing isn't a use, so what the model only looked through stays out),
its **History** — **Fresh context** (the chat's next message starts a new
epoch), **Forget history…** and **Delete chat…** — and the workspace's memory every chat
inherits, folded under its count. When proposals wait, the way to the Command
Center at the foot says **Review N proposals**. A note can be
made memory for every chat (**Remember everywhere**) and a lesson kept to this
chat (**Keep to this chat**); proposals are kept or discarded here. **Forget
history…** forgets the chat's saved history (see [Saved
history](#saved-history-rewind-and-forget)). An agent's task shows the notes of
the chat it works for, and says it runs under its agent's instructions rather
than the chat's, with a way to that chat. See [MEMORY.md](MEMORY.md).

Setup's **Purpose** section is where you say what one chat is for and how Tavi should work in it: tone, language, what to
focus on. An empty one offers three examples to start from. It is the top layer of that chat's system prompt, after the base
and any agent persona. A save applies from the chat's next message (never to a
turn already running), every save is kept as a revision you can take back from
**History**, and a save against a purpose changed elsewhere is refused with
your draft kept. **Discard** shows once you have edited it, **Clear** only
while a purpose is saved. In a new chat you can write it before the first message,
which carries it. In a chat somebody else shared you can read it; only they change it. Below, the section shows the prompt the chat's next turn gets
(the workspace's base as it is now, then its purpose) with about how many
tokens of the context budget it takes before memory and skills (warned when
close to it or over, when calls are refused), and sends you to Settings →
Instructions for the inherited layers. A chat's purpose
applies wherever the owner runs it: the web canvas, the terminal, Telegram or
email alike. `tavi tasks instructions <task-id> [show|history|set
"<text>"|reset]` reads and saves the same text from a terminal.

A device, and a person or a room in a chat app, begin a new chat now and then, on their own or with `/new`. What such a
chat is for **stays with its place**: you say it once, in the chat that goes on there now, and every later one has it. An
earlier chat has a purpose of its own. A person or a room you renamed keeps its name and icon too. The section says so where
it is so.

Setup's **Details** section says how many turns the chat took, the model it is set to and the
models that made its calls (by name; the full id on hover), its token totals,
any round waiting on a decision (only while one is), and folds the task, its
workspace and thread, its operation key and the full model target under
**Technical details**. It also shows how many artifacts the chat archived (with a way into
**Files**), and its open browser sessions (earlier ones are in the Command
Center's **Browser**). It shows the actual model identities and
provider-reported token totals once an execution reports them, covering the
latest execution's tool steps and fallback attempts; a running turn keeps the
previous turn's figures until its own arrive, and a first turn shows none. When
the event stream is no longer available, it shows this chat's totals recovered
from persisted provider calls. Missing usage is marked partial. A session whose
task has ended is marked **Ended**: it stays open, its pages and sign-ins kept,
for the chat's next turn to pick up, until you press **Close browser**.

In Setup's **Other chats** section, in a chat you opened yourself, you give it a **Short
name** that your other chats know it by, and say for each of those what this one
may do with it without asking you first: leave it a message, have the message
begin its turn at once, or ask it something. An admin's list has the home's
devices too: one that can says or shows its answer where it stands. Home is
always called `home`. A
chat that others are in writes to none of yours, and a private one has
no name. From a terminal it is [`tavi chats`](CLI.md#tavi-chats).

### A device's settings and properties

Beside a device's chat, **Setup** has two views, and **Settings…** and **Properties** in the menu of its row open
one or the other. A device with no chat to open has them on its own page. One you talk to opens on Settings, a sensor
or a box of buttons on Properties, until you choose the other.

- **Settings**: its name, its room, **Whose is it?** while people have accounts, its
  [purpose](DEVICE.md#what-a-device-is-for), and up to six
  settings of its own, its volume and brightness first. You see these as an admin; of a device of your own you always set
  its name and its purpose. Below are the ways to the rest, on its page in
  [Settings → **Home devices**](#home-devices): all its settings, its voice, who can use it and its rules.
  The sections that a chat has too are under them, with **Earlier chats** in the place of a chat's people.
- **Properties** only tells. **Now** is whether it is connected, what it measured last and when, its doors and alarms,
  and its battery or what it runs on; what is too old to go by is grey and says so. **What it can do** is what its
  maker says it hears, shows, measures (from where to where, and how often), notices and moves, and its tools.
  **Hardware** is its model, maker, **firmware**, until when its maker updates it, its Wi-Fi signal, how long it has
  been running, and since when it is in your home, for each of its boards.
- **What waits for you**, a new device's description or one that new firmware changed, is above both, with **Look at
  it…**.

<img src="assets/use-cases/run-and-maintain/put-small-devices-around-your-home/08-see-what-it-can-do-and-how-it-is.webp" alt="A device's Properties beside its chat: connected, the temperature it measured last, what it can do, and its model, maker and firmware" width="900">

These are an admin's, and yours for a device that is yours. Of the household's a member sees the
properties, and of **Now** only whether it is connected and what it runs on.

### Plugin contributions

UI plugins add to the chat panel: a contributed tab after the built-in three
(its address is `/tasks/<taskId>/plugin:<plugin-id>/<contribution-id>`), and a
strip between the panel's header and its tabs. A contribution placed in the
strip "while active" shows only while one of the chat's browser sessions (a
sub-agent's included) is open and the chat is running, then for 30 seconds
more; one placed "always" shows whatever the chat is doing. One placed both in
the strip and as a tab leaves the strip while its own tab is open. Each can be
collapsed, and its height dragged or set with the arrow keys on its handle,
remembered for this browser tab. On a phone it shows only with the panel's sheet
at full height. Hidden, collapsed or scrolled away in another browser tab, it is
told so and stops receiving frames. A plugin's page runs in a sandboxed frame:
it sees only what its manifest declares, and never the page around it.

The slots are `chat.panel.top`, `chat.panel.tab`, `overlay.takeover`,
`center.browser`, `center.heartbeat` and `onboarding.step`. `tavi plugins ui
list | set-role | place` chooses which plugin fills each role and where
contributions show ([CLI.md](CLI.md#tavi-plugins-ui), [MODS.md](MODS.md));
**Settings → Advanced → Plugins → Where plugins show** offers every place a person may put a
contribution (the chat panel's top and tabs, the Center's Browser and
heartbeat, a Welcome step), never the takeover overlay. A `while-active`
contribution in the top slot shows while what it shows is active: a
`browser-view` while the chat's browser session is open, any other while the
chat's task runs. Welcome's and the heartbeat panel's frames show without the
live view; only the Center's Browser needs it. The
built-in contribution is the **live browser view** (`tavi.browserview`), with
its **Browser** tab and strip; it and taking over the browser are described in
[BROWSER.md](BROWSER.md#the-live-view). Once the chat's turn has finished, the
**Browser** tab shows the page its session kept ("Tavi has finished; the page is
kept.") and still offers **Take control**. On a phone, the page you take is laid
out at the phone's width, so it shows at its real size.

![A chat using the browser: the panel's strip shows bbcgoodfood.com live, with Take control, Open in transcript and Expand, while the turn goes on after opening the page](assets/screens/chat-browser.png)

## The chat

The chat is the same conversation as `tavi chat`: prompts, streamed answers,
tool cards, **Allow once**/**Deny…** for a round (a file change's **Details**
show its diff, added and removed lines marked; a new file's starts at
`@@ -0,0`; a card's read-back in words, such as a schedule's when, where its
results go and what it runs, is on the card itself, and **Details** keeps the
exact command and the full input; a call that waited on you, such as a question or a **Connect** card, runs again once you answer and stays one card), **Stop** to abort a running turn. After a task finishes, the next prompt continues it, and the prompt box
names the chat it goes to. A finished chat started elsewhere (from Telegram, a
schedule, `tavi run`) is continued too. **Retry** after a failed turn sends the
prompt again in the same chat; a new chat started after it offers **Send**,
not the old chat's **Retry**. A turn you stop isn't a failure: it says "You
stopped this.", the chat and the chats list read **stopped** (Home reads
**ready**), there is no **Retry**, and the next prompt continues the chat, with
its history, whether you come back later or the owner has restarted since. Tavi
goes back to what you stopped only if you ask: not because you replied about
something else, and not because a worker reported after. A
cancel (`tavi cancel`) is final: the chat and the chats list read **cancelled**,
its last turn says "This was cancelled: <reason>.", and the prompt box closes,
with a stopped chat you cancel too; there is nothing to retry or reply to, and
**New** starts another chat.

### Queueing and sending into a running turn

While a task is still working, or waiting on your approval, the next prompt is
**queued**: it shows as "Queued: sends after this turn" ("Queued: sends after
you decide the approval above." while it waits on you) with **Cancel**, and goes
as the chat's next turn once this one ends (not if the task is cancelled).
**Send now** sends a queued prompt into the turn that is running instead (not
one waiting on your approval or a question): the model reads it before its next
step, and it shows in that turn as "You, during this turn". A turn takes at most
five such messages; one it ends before reading becomes the chat's next turn, so
nothing you send is lost.

### The composer and the model picker

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screens/chat-empty-dark.png">
  <img src="assets/screens/chat-empty.png" alt="A new chat: the greeting, three suggested prompts, and the floating composer with its model picker">
</picture>

The composer floats at the foot of the chat: a rounded card on a soft shadow,
whose edge takes the focus colour while you type. **Send**, **Stop** and
**Retry** are one button at its corner, with the small corners that every
button and chip of the page has.

The composer's model picker lists every model the connections have discovered
(the Models view's catalog) and shows the open chat's own model. A pick sets
that chat's model from its next turn (or, in a new chat, from its first
message), and that chat's alone: the workspace default, and every role that
follows it, stay as they are, and a note under the picker says so and where
the default is set (the Models view's **Default** row). In Home before its
first message, or on an owner with one model for every chat, a pick sets the
default; a note then shows only when role `main` or the owner's flags still
choose another model for new chats. Nothing needs a restart: the owner
reads its models at each turn. Each answer names the model that gave it. An
owner with no model configured refuses every run, so the composer holds Send,
keeping the prompt, until one is picked. The control beside it opens model
settings; with nothing discovered yet, the picker is that link. With more than
one connection, each model in the list says which it comes from (**Ollama**,
**OpenRouter**), and the search finds models by it; the list opens above the
composer and stays there as a search narrows it, and the picker keeps naming
the chat's model while the search hides it. After a lifecycle sync
(`tavi models sync`, or the owner's daily one, with a Rhumb key), a model that
is retired, redirected or retiring within 30 days says so in the list
(` · Retiring`, ` · Redirected`, ` · Retired`), and when the chat's own model
does, a line under the picker says what and when. Nothing is switched for you.

A new chat suggests up to three prompts (a chat to continue, your best ideas, or
what Tavi can do here), each filling the box, never sending; see
[IDEAS.md](IDEAS.md#suggestions-in-an-empty-chat).

### Attachments

Attach up to five files:

| Kind | Limit | How it is sent |
| :--- | :--- | :--- |
| UTF-8 text and code files | 48 KB each | Their content is included in the prompt, within the combined 64K-character prompt limit |
| PDFs | 20 MiB each | Uploaded when you send; see [PDF.md](PDF.md) |
| Photos (PNG, JPEG, WebP) | 5 MB each after shrinking | Drawn upright and shrunk to 1,568 pixels on the longer side in the browser (1,024 when the chat's model is on a local server, whose context a full photo would overflow), then uploaded when you send; the chat looks at it with `artifacts.view_image` |
| Videos (MP4, MOV, M4V, WebM) and GIFs | 50 MiB each | Uploaded when you send; see [VIDEO.md](VIDEO.md) |

The camera button (**Take a picture**) opens a preview from your device's
camera; **Take** attaches one picture as a photo, shrunk as above, and the
camera turns off at once after it, on **Cancel** and on an error. Where the
browser offers no camera (the UI opened over plain HTTP by its LAN address),
the button opens the phone's own camera through a file picker instead. If the
camera is refused or none is found, the dialog says so and offers **Choose a
photo**, and from then on the button opens the file picker. No picture is
taken until you press **Take**, or pick one yourself.

An uploaded file is checked by its bytes (a file merely renamed `.pdf` is
refused), kept as an untrusted attachment, and named in the message as a
channel attachment is, so the chat reads it with its tools. It goes when the
chat is erased. A message with an upload is its own turn, never merged into a
running one. A photo needs no PDF or video tools; one a model could not be
shown (too many pixels, a damaged header) is refused when it is sent. Other
binary files are refused with a note saying so. Your message shows its files as
badges under your words: an uploaded file by its name, and a text file by its
name too, which opens its whole content in a dialog when you press it. The
owner keeps an uploaded file's name with the message and its saved turn, so
the badge is still there after a reload or when the chat is opened again; a
turn saved before an update shows its words alone.
Remove a file chip before sending to exclude it. A completed PDF fill shows a
review panel: the filled pages on the left; on the right every value with its
source and check, what was left blank for you, and a Download button for the
filled copy.

### Messages

Your messages sit right-aligned in a bubble that holds only the words; their
actions show under it on hover. Prompts and responses have copy actions (the
icon shows a check for a moment once the text is on the clipboard); completed
responses can be read aloud using browser speech synthesis, with a Stop reading
control. On the same line, at its far end, a finished answer says quietly how
long it worked, the model that answered and its steps when it took any
(`2m 05s · gemma4-32k:latest · 3 steps`; pressing the count opens them); hovering the model shows the
full `connection/model`. The time is the turn's working time on the owner's own
timestamps: a round waiting on your approval or answer is not in it, and a
model reading a long prompt on a local server shows none until it answers. A
turn read back whose record kept no time or model leaves that one out. An
answer that used memory has a memory icon with the count beside its actions
(named **Used 2 memories**); it opens the memories on a line below.

Tokens, cost, context % and tokens per second are deliberately not there.
Provider-reported tokens, once a turn ends, are in the chat panel's
**Setup** tab, under **Details**; there is no price table to turn tokens into cost, and no model
connection reports a context window to be a percentage of.

The message box's placeholder says where a message goes (**Message Home…**,
**Start a new chat…**, **Continue this chat…**: the chat's title is in the header
above it). **Enter** sends, **Shift+Enter** starts a new line.

The chat's header is one line: its title, its status (a coloured dot on a
phone, the word read to a screen reader), and at the far end its tools as
icons — an amber shield once it has read content Tavi does not trust (it opens
what it read and **Start a fresh chat**), a folder for its working folder and
files, and its memory, raised while on and crossed out while off. Each icon's
tooltip and name say what it is.

**Rewind to here** takes the chat back to before that message: after you
confirm, the message, Tavi's answer and every later turn are removed from the
chat's history and from what the model is given from your next message on, and
the message returns to the composer to edit and send again. It is offered once
the chat's turn has ended, not while one runs, waits on an approval or a
question, or has a message queued behind it. A turn already folded into an
epoch summary is removed from the history, but the summary still remembers it.
Rewind never changes files: its confirmation says the chat's folder was not
changed.

**Repeat this…** on a sent message opens the schedule form filled from that
message and the chat's tools, as **Coming up** in the chat panel's Activity tab does; once saved,
the message's actions say what was created. The form says a schedule or routine
has no memory only when a chat's saved turn names a memory record it read or
listed, or called a memory tool on a turn with no such record; a search that
found nothing is not a read.

Answers are drawn as Markdown: headings, lists, GitHub tables and task lists,
links (opening in a new tab; `#heading` links scroll within the answer), code
highlighted by language with a copy button, and `$$…$$` math through KaTeX,
displayed when it stands on its own line and inline within a sentence, while a
lone `$` stays a price and a pair is math only around a backslash command KaTeX
reads (`$\times 10$`), with neither `$` against a word and none escaped. Raw HTML in an answer stays text, so a quoted `<script>`
never runs, but for a bare `<br>` in a table cell, which breaks the line; and because the canvas's Content Security Policy admits only its
own images and stylesheets, an image from another host is a link to it and a
Mermaid block shows its source. (The only inline styles it allows carry a
nonce that changes each time the page is served: the styles a list picker
adds to keep the page from scrolling behind it and to hide its own scroll bar.) The renderer loads beside the page rather than
in it, and until it arrives an answer shows as written. While an answer
streams, only the block a new piece of text lands in is parsed again, so a
long answer stays smooth to scroll and type beside; the result is the same page
one pass over the whole answer would draw.

In a turn that read untrusted content (a web page, an email, a search result:
the turn the taint gate marks tainted), a link in the answer that the
conversation does not already hold exactly shows its real host in brackets
beside the label, and clicking it (middle click included) first asks
"Open `<host>` from a turn that read untrusted content?". A `mailto:`, `xmpp:`
or `irc:` link shows its scheme and target instead (an email address whose
text already is the address, such as `ana@example.com`, gets no bracket), and
always asks. A page
the turn read can plant such a link to carry what the chat holds to a site (or
an address) of its choosing; the confirm makes that a decision rather than a
click. A yes covers that exact address for the page's life, not its host: a
later link to the same host with another path or query asks again, since that
is where the data would ride. Links the conversation already held as written (a URL you sent, a
page a tool returned) open as before; another page on a known host still asks,
since the page the turn read is on a known host and could plant one there. A
clean chat draws every link as it always did. It applies to an answer as it
streams and to one read back from the chat's history.

### Tool calls and long answers

Tool calls are collapsed, with what each one touched on its summary line (the
command it ran, the URL it fetched, the question it asked), and a run of them
folds into a single block saying how many there were and how many failed. A
block stays open or folded as you left it while its calls run. Each turn's own
prompt stays at the top of the transcript while its answer streams past, and the
view follows that answer while you are at the bottom, stopping the moment you
scroll up; scroll back down to near the bottom and it follows again. Only what
arrives moves the view, never your own scrolling, and never what your own press
wrote under a switch of a card of the home: the switch stays under your pointer. A message you send comes into
view wherever you were, and the view follows until it reaches the top, so a long answer is read from its start; with
more below the fold, **Jump to latest**, on a line of its own under the
conversation and over no text of it, takes you to the end and follows from
there. A round waiting on you is always scrolled into view, and so is a new
question, review, worker's ask or memory card. One entry the
page cannot draw says so in its own row and leaves the rest of the session
alone.

A very long answer keeps its first 20 and its last 200 entries on screen, with
**Expand N older** for the rest (one bound per prompt; **Collapse** puts it
back).

### A turn's steps

The conversation is the chat's only view. A turn's steps are in the turn
itself, folded into one line (**Worked · 3
steps**); the step count in the answer's footer opens them. Each step says how
long it took, and one that took half its turn or more says so (**half the
turn**, **most of the turn**). Opened, a step shows what the tool was given,
what it answered and the model that asked for it. A chat read back from its
record shows the same, from what the record kept; older calls may lack
durations.

The files a chat saved, and the folder it works in, are in the panel's
[**Files**](#files) tab.

### What an answer was about of the home

An answer that read or changed something of the home has it under the answer as
it is now, as controls that are pressed as on **Settings → Home devices**, and an
answer that told how a reading was earlier has that reading's last 24 hours drawn
under it. What is shown, to whom, and what the chart holds is in
[HOME.md](HOME.md#what-tavi-can-change). On this page:

- Each thing is a card. Its head is one line: its name and its room and, where
  the answer told of its switch, how it is in a few words (**On · 40%**,
  **Off**, **Cannot be reached**) and that switch. A strip's outlets and a
  board's settings are rows, and their head has no switch. Under the head is a
  row for each thing more that the answer told of it, such as how
  bright it is, a white's tone, a colour, what it draws or a board's setting:
  the name, the control, and the value at the end of the row. The foot says
  when it was read (**Now · 16:44**; **Last known · 16:52** of one that does
  not answer; **Could not be read**, with **Read again**), and **All of the
  home** opens Settings → Home devices. Under an answer that is not the chat's
  last it says **As it is now**, as the thing may have been
  changed by what was asked later; a message that still waits its turn has
  asked nothing yet.
- A card is drawn as soon as the home says how its things are. A reading's last
  24 hours come when they are read: until then their place says **Reading its
  last 24 hours…**, and **Nothing is kept of its last 24 hours yet. What is kept is drawn in steps of ten minutes.** where a
  reading is remembered and nothing of this day is there yet, as in its first ten minutes. A chart that stands stays while its day is read anew.
- A press says under its row what it did and when (**Switched on here, 16:47**,
  **Set to 50% here, 16:52**), until something else is so. A chat that follows
  its end is not moved by that line. What was not done is
  said there in red.
- A thing whose switch nobody has said anything of says **Not known**, and not
  that it is off; a strip's outlet says so beside its switch. A lamp in a
  colour says of its white that it is not in use. What is too old to go by is
  dimmed, with how long ago it was under it. Times are in the zone that the
  home writes its times in.
- Every control that can be pressed is come to with Tab, in the order it is
  drawn, and shows where the keys are: Space turns a switch, the arrow keys
  move a slider, Enter chooses a colour. A screen reader is given a switch with
  the name of its thing, and every other control by its row's name inside the
  card, which is a group called by the thing's name.
- The controls are there while the turn still runs, as soon as the step that
  read or changed the thing has ended.
- A card follows the home only while the card itself is in view and the tab is
  shown, every five seconds. All the cards in view are read in one request, and
  what is scrolled away is not read.
- Pointing at the chart, or stepping through it with the arrow keys, puts those
  ten minutes in the line under it: the average and the time, with the lowest
  and the highest where they differ.

### Workers in the conversation

An agent the chat handed work to shows as a card under the turn that started
it: its name, how it stands and for how long, what a running one did last (its
newest tool or a line of its newest text), an ended one's final answer
(clipped, with **Show all**), **Stop** for one still running, and **See what
it did**. An agent that started agents of its own has them set in under it,
two of the same agent are numbered, and a turn with more than four cards
shows its ended ones in one line each. While any is at work (not ended, not
waiting on you) the chat's header says how many (**2 agents working**), and
pressing that goes to the first still going. A read of the agents that fails
says so under the cards. The cards follow the Command Center's
change feed, so they update as workers move (an owner without the feed is read
every 30 s); a chat with no workers shows nothing and is read once.

![A worker's card under its turn: one worker the chat delegated to, with its age and Stop](assets/screens/chat-agents.png)

Opening a worker shows its transcript beside the chat (**Worker ‹name› — view
only**), its saved turns and, while it runs, the turn in progress, with no
composer: a worker is not a chat, so it takes no messages. **Close** (or Esc)
returns to the chat alone.

### Questions and workers' needs

A question the task asks is answered in the chat; in the web app any task's
question can be answered, whichever chat or schedule started it, and the chat
it was asked in then says where it was answered. A clicked option is sent after
four seconds, with **Undo** until then; from the keyboard, the option's number
moves to it, Enter sends it at once, `o` opens an answer in your own words and
⌘/Ctrl+Enter sends that. If someone answers elsewhere while your click is still
in its four seconds, your pick is not sent, and the chat says so when it
differs from theirs.

A worker's question, approval or browser handoff is a card in its chat's
transcript, after the latest turn, answered there; the answer goes to the
worker, and **Open the task** on its corner card opens that chat. An approval
card has the **Details** Center's does, its **In** link opens the worker's own
page, and the chat's header reads **needs you** while any of these waits.
Allowing a worker for the chat is allowing the chat: it and its other workers
aren't asked again. A
question and
a handoff are also in the chat panel's **Activity**. Once answered from the page it
becomes a one-line receipt. The composer says **Answer the question above…**
when exactly one question is open in the chat (its own or a worker's): what you
type then answers it. With two or more open, what you type is a message, and
each question is answered in its card.

A need that arrives while the page is open shows as a small card in the corner
when it is not the chat you are in (a question answerable right in it), and the
tab's icon gets a dot while anything waits. Browser notifications are off until
you turn them on: the first time something needs you while the tab is in the
background, the page asks once, and **Notify me** in Approvals turns them on or
off at any time. A burst of needs is one notification, naming the newest.

### Saved history, rewind and forget

Every turn is saved as it ends (its prompt, text and tool lines), so a chat
reopened after the owner restarted, or long after its stream was let go, shows
its history, with **Load earlier turns** for the rest. A turn whose save failed
(the owner stopped, a busy disk) comes back from its recorded prompt and
outcome, without its tool cards, before the chat's next turn is saved and when
`tavi serve` starts. A chat keeps only its newest 20 checkpoints once it rolls
over, so one that never ends does not grow without bound.

From a terminal:

```bash
tavi tasks history <task-id>                                   # export as Markdown
tavi tasks history <task-id> forget --before <time> [--with-memory]
tavi tasks history <task-id> forget --epoch <n> [--with-memory]
tavi tasks history <task-id> rewind --turn <n>
```

- **Export** prints the chat's latest epoch summary, then its turns, with the
  notices posted among them and the messages you sent into a running turn,
  oldest first.
- **Forget** (`--before <time>`, or `--epoch <n>` for everything before that
  epoch began) erases what the chat saved before then: its turns, notices and
  steers; the archives its summaries folded earlier turns into; the memory
  proposals it made then that still wait; the prompt and answer text of those
  turns' records (a retry of one is still recognised, never run again), so
  neither the task's record nor search shows them; the text of its messages in
  the messaging inbox and outbox; and, when nothing is left, the chat's last
  answer, generated title and summary (a name you gave it stays). What its
  workers sent it before then is marked read, and the owner's live stream no
  longer replays it. Approved memories the chat taught stay, and forget says how
  many, unless you add `--with-memory` (or tick **Also forget the N memories
  this chat taught** under **Forget history…** in the chat panel's **Setup** tab, under **Memory**,
  which forgets the whole history). Memory is only forgotten on a running owner,
  and only for your own chats.
- **What forget does not reach:** the chat's newest 20 checkpoints still hold
  the current epoch's conversation word for word (until the chat rolls over, or
  a fresh context starts one), and the summary of its earlier epochs a condensed
  account of it; side chats and workers begun from the chat keep their own copy
  of what they were given. Forget lists them, to forget each in turn.
- **Rewind** `--turn <n>` does what **Rewind to here** does: turn `n` (as export
  numbers it, `## Turn n`) and every later turn leave the saved history and what
  the model is given from the chat's next message on, and the turn's message is
  printed to send again.

### Deleting a chat

**Delete chat…** in the menu of a chat of yours, in the chats list or its header, and under the panel's **Memory**, erases a
chat for good. It asks first, by the chat's name, and this cannot be undone.

- **What goes:** everything said in it, its approvals and browser history, its notes and what it proposed that still
  waits, the files its tools saved, the folder Tavi made for it (its copy in the trash too), the rules that let devices
  write to it, and the tasks of its agents. **Also forget the N memories this chat taught** is ticked: clear it to keep them.
- **What stays:** reports published from it, its schedules and reminders, a folder of your computer that you attached, and
  backups made before. So does what others in a shared chat had Tavi remember. A reminder is still said where it was asked
  for, and one from a chat on a local model still runs on a local model only. Its side chats become chats of their own;
  one of a private chat stays private.
- A turn that is running is stopped first. When something of the chat is still finishing after ten seconds, nothing is
  deleted, but the chat has ended: it takes no more messages, and you can delete it again.
- **Home** has no such button: [forget its history](#saved-history-rewind-and-forget) instead. Nor has an agent's task,
  which goes with the chat it works for, or a chat somebody else shared with you. One you shared goes for everybody in it.
- The chat of a device, or of a messaging conversation, can be deleted too. The next thing said there begins a new one.

From the terminal, [`tavi tasks delete <task-id>`](CLI.md#tavi-tasks) does the same.

A page that has the chat open goes to Home (a new chat with Home off), and one open elsewhere says that the chat was deleted.

### Files

The panel's **Files** tab holds what the chat has, in two parts.

**Saved by Tavi** lists the files the chat's tools saved (screenshots,
downloads, outputs) and the ones its agents saved (the newest twelve agents',
each marked **from** its agent): an approved image (JPEG, PNG or WebP, up to
4 MiB) as its picture, any other file as a tile with its type, each with its
name or type, its size and whether it is approved, waiting for review or
rejected. A row opens to the file's facts under it (an approved image at full
width). A file still waiting has **Keep** and **Reject** beside it. One the
turn is waiting on is decided through the turn's own review, so deciding the
last one lets the turn go on, as the card in the conversation does; one left
behind by a new message is decided by itself, so it is never stuck waiting.
The tab's badge counts the files waiting. A file the chat wrote with
`fs.write` or `fs.edit` is not listed here: its diff is on the call's approval
card.

### Working folders

Under the saved files, the **Files** tab names where the open chat works:
**Chat files** for its own folder, the host folder's name otherwise (its path
is the tooltip). When the chat's folder is gone or no longer under a root, it
says so with **Reset** beside it, so a chat never needs a terminal to recover.

It lists the chat's folders (its own folder, a host folder
it works in, each attached folder with its mode) and their files, each with a
download. Files are read in chunks, checked against the hash the first chunk
named (a file that changed while it downloaded fails rather than arriving
spliced), capped at 32 MiB, and always saved as `application/octet-stream`, so
a folder's HTML file never opens on the canvas. **Attach a folder…** browses
the `--fs-root` folders (directories only; never the data directory, a
credential folder, a dev plugin's folder or a hidden folder) to attach one
read-only or read-write, or to work in it. There is no path to type: the canvas
sends only a token the owner issued for the folder it showed. On a phone it
only lists and downloads. See [WORKING-FOLDERS.md](WORKING-FOLDERS.md).

A chat that hasn't started (a new chat, or Home before its first message) shows
a chip in its header instead, as **Chat files** (**Chat files +2** once two are picked). Its
panel has the same **Attach a folder…** picker, read-only or read-write (not
**Work in this folder**), and a **Detach** beside each folder picked. Nothing
is attached yet: the page holds the picks, and the first message carries them,
so the chat starts with them attached and its first turn already sees them. A
folder that can no longer be attached then is named under that message.
Reloading the page, or the canvas reconnecting, drops the picks: pick again. A
message to a Home that has begun meanwhile attaches nothing, and says so.

The header's **Center** tab carries the number of things waiting on you across
the workspace: approvals, reviews, questions and memory proposals, from every
chat and channel, and unseen reminders. Against an owner without the Command
Center, the tab is absent and the header instead counts the sessions this page
is following that are waiting on you. The browser tab's title carries the same
count, and a screen reader hears it too, along with each reminder as it fires
("Reminder: Take your pills").

## The Command Center

![The Command Center's Schedule: reminders and a schedule in the order they run, with the rail of what is waiting and coming up](assets/screens/center-schedule.png)

**Center** is offered when the owner supports it. The chats column becomes its
section nav: **Activity**, **Approvals**, **Schedule**, **Heartbeat**, **Memory &
skills** and **Browser**, each with a live count. A section appears only when
the owner offers what it reads, and the address of one it does not offer opens
Activity.

A rail beside the section lists:

- fired reminders you have not seen yet, each a card with **Done**, **Snooze 10
  min** and **Snooze 1 h** (while one shows, the rail never says nothing is
  waiting);
- what is **Waiting on you**, each count opening its section: approvals,
  reviews and questions open Approvals at Waiting, and browser handoffs (tasks
  waiting for you to act in their browser) open Browser;
- what is **Coming up** next: the next three reminder, routine and schedule
  fires, in the workspace's time zone, opening Schedule (a plain schedule's
  opens its page) — not on Schedule itself, which lists the same in full;
- a few figures.

A channel whose OAuth sign-in has lapsed shows as **Reconnect …** in the
Command Center.

The page follows the owner's change feed, so counts and lists update on their
own without moving focus. Below 1280 px wide (the docked width) the rail moves under the section;
on a phone the nav becomes a scrolling bar under the header.

### Activity

![The Command Center's Activity section after two turns](assets/screens/center-activity.png)

Activity lists every top-level task in the workspace (started here, in the
terminal, over messaging or by a routine), newest first, under the day it was
asked in the workspace's time zone, so "Today" here is the same day Telegram
means. A strip of turns per day (a task started, or a chat taken up again) for
the last 14 days sits on top; a bar jumps to its day, and for a day the list
does not hold yet it lists back from the end of that day (**Back to the
newest** returns).

Each row shows the time, the task's title and a one-line summary of what it did
(generated when it finishes; until then, its first prompt line and last answer,
read as plain text), where it came from (**Web**, **Terminal**, **Telegram**,
**Email**, **Routine:** *name*, **Reminder** (hover for its text),
**Schedule:** *name* or **Agent**), the person when more than one uses the
workspace, its tool calls, and whether it is done, working, failed, cancelled or
waiting on you. A task from a channel is named, with its icon, as the channel
describes itself, a plugin's channel included.

- A task you sent more prompts to shows **N follow-ups**; expanding it lists
  them with their times, oldest first.
- A task that handed work to other agents shows **+N delegated** (nested under
  it, not listed separately); expanding it lists each worker with its status,
  and a worker's name opens its view-only transcript beside the task's chat.
- Filter by source or person (the owner is asked for just those tasks, so older
  pages hold them too), search prompts, answers, titles and summaries, and
  **Load older** for earlier days. A row opens the task in the chat; its panel
  icon, shown on hover or focus, opens it with the chat panel on Activity.

When the owner's own memory, open files or child processes have more than
doubled over the last 6 hours and stayed there, a warning above the day strip
says which and suggests restarting it (`tavi doctor` reports the same trend
under `health`).

### Schedule

Schedule is where reminders, routines and plain schedules live. The old
addresses `/routines` and `/settings/schedules` open it.

- **Coming up** lists every reminder, routine and schedule fire in the next
  seven days, under the day it falls on in the workspace's time zone: the time,
  whether it is a reminder (an amber square), a to-do with a due time (**To-do**,
  opening the to-do list rather than a reminder page), a routine or a schedule, its name
  (opening its page), its cadence ("Daily 21:00 ·
  Europe/Berlin", "Mon–Fri 07:00 · Europe/Berlin", "Once"; for a reminder
  "Mon–Fri 07:00, 19:00 · until 31 Dec", "Monthly on the 1st, 09:00", "Yearly
  on 29 Feb, 08:00", or an event's notice such as "Event Mon 5 Oct 10:00 · the
  evening before at 20:00"), the person it is for when more
  than one has reminders, "Added from ‹chat›" for one the agent created (opening
  that chat), and how soon ("in 14 h", moving each minute even on an idle
  page). A fire that is late but will still run
  says **Overdue — runs shortly**; the section says when more fires fall in the
  week than it lists, and names any schedule it could not read. The first two
  days with something in them show; **Show the rest of the week (N more)**
  lists the others.
- **Recurring** lists repeating reminders, routines, plain schedules and,
  where the owner has one, the heartbeat, as one kind of row sorted by next
  run (soonest first; anything paused or with nothing due last). Each row
  says what it is (Reminder, Routine, Schedule, Heartbeat), its name (opening
  its page; the heartbeat's opens Center → Heartbeat), a badge, its cadence
  and next run, and how the last run went, or "Not run yet."; then, in the
  same order for every kind, **Run now** (not for a reminder), a
  **Pause** / **Resume** switch and **More**. Visible labels stay short and the
  name is in each control's accessible name ("Run now: Brief", "Pause Brief",
  "More actions for Brief"). **More** is a menu opened by click, Enter, Space or
  the down arrow (the arrows, Home and End move through it; Escape closes it
  and returns focus to **More**):
  - a schedule: **Edit**, **Duplicate**, **Open last task** (once it ran) and
    **Delete**;
  - a routine: **Edit**, **Duplicate** and **Archive** (asked first; its runs
    and reports are kept);
  - a reminder: **Edit** (its form, filled in; saved as a change to it),
    **Duplicate** and **Delete**;
  - the heartbeat: **Edit**, which opens its section.

  **Delete** hides the row (and its Coming up and Later entries) at once and
  shows "‹name› deleted." with **Undo** at the foot of the page for 8 seconds,
  with focus on **Undo**. The wait stops while you move focus back to the
  toast or put the pointer on it (not for the focus it was given), at most 30
  seconds in all, and goes on once it has neither; should the toast close while it
  has focus, focus goes to the Recurring heading. Its page, opened meanwhile,
  says "‹name› is being deleted." with **Undo**. Only then is the owner asked,
  so **Undo** keeps the schedule or reminder whole (its id, fire history and
  task links). Leaving Schedule does not cut the wait short: back before it
  is over, the row is still hidden and **Undo** is there again, and a refusal
  that came meanwhile is said on return. A delete still waiting is made at
  once when another starts, when Schedule opens for another workspace, or
  when the page is closed. A refused delete brings the row back and says why.
  **Duplicate** opens the filled form: a schedule's settings under "‹name›
  (copy)", where its result goes and its run limit included; a routine's
  name, objective, triggers, researcher instructions (shown to read and edit,
  under the note when the agent changed them after reading untrusted content),
  report style, skills, models and first destination under "‹name› (copy)",
  the form naming what is not copied (its other destinations and delivery
  window); or a reminder's text, cadence, task prompt and chat, for the same
  person. The copy keeps where its words came from: a reminder made from
  untrusted content stays labelled as its source is, and a routine keeps its
  source's note until you change the objective or instructions it copied.

  A reminder's row says how its last fire went ("Last: Shown in the app Mon 28
  Sep 21:02", "Missed", "Failed"). A routine's switch is drawn in the warning
  colour while its research is blocked by a failing credential. A schedule's
  badge is **ok**, **failed**, **skipped**, **resumed** (resumed after failing:
  its failure count starts again, until its next run), **paused**, or **paused failures**
  once three failed fires in a row paused it, when the line under its name says
  "Paused after 3 failed runs in a row; resume it to run again" and **Resume**
  clears it, or **finished** once its once or until date has passed: its switch
  is disabled, with a hint to edit the date, and it is left out of **Failing**,
  **Paused** and **Pause all**; its last line says how the last fire went in a sentence, such as
  "Missed by 6 h 40 min, too late to catch up (6 hours at most).", with the
  failures in a row. The heartbeat's row says its active hours and days ("Daily
  every 30 min 08:00–22:00 · Europe/Berlin"), its next and last check, and its
  switch turns it on or off; its **Run now** checks at once, while it is on
  and `tavi serve` runs it.

  A watcher's row carries a **Watcher** badge and says what it watches in
  place of its cadence ("Watches the page https://example.com/status every
  hour; runs only when it changes").

  Above the rows, chips show **All**, **Reminders**, **Routines**,
  **Schedules**, **Watchers**, **Failing** or **Paused**, a field filters by name ("2 of 5
  shown"), and **Pause all** pauses every reminder, routine and schedule shown
  that is running (the heartbeat keeps its own pause), after a confirm that
  names them. It then says how each went ("Paused 2 of 3: Stretch, Brief. Not
  paused: LLM news (…)") and offers **Resume the N paused items**, which
  resumes exactly those. **New schedule** adds one;
  its form sets when it runs with the [cadence field](#the-cadence-field). **Allowed tool**
  suggests the tools this owner has that a schedule may name, by id first,
  then the `prefix.*` families whose every tool is read-only (an MCP tool only
  once approved read-only; nothing a schedule's list is refused for), and Enter adds the one typed rather than
  saving the form. **Alert target** picks a chat you added as a routine
  delivery target, or **No alerts**; an alert set from the terminal to a chat
  that list does not have stays a choice, named "(not among your delivery
  targets)", so saving another change keeps it. **Deliver result to** posts
  each run's result into **Home** (the first one starts your Home if you have
  none; with Home off it isn't posted, and its fire says so), or **Nowhere** (only what the run sends
  itself; the default). **Tell me** chooses **After every run**, **Only when there is
  something to tell** or **Only when the result changed** (failures are always
  told). **Run limit (minutes)** stops a run still working after that long
  (empty: 30), and **Token ceiling** stops a run, its workers included, once it
  uses more tokens than that (empty: none, but a run a webhook or email starts
  stops past 250,000, as the schedule's page says); it is checked between model
  calls, so a run can go past it by one call, as the form says; a ceiling below
  30,000 tokens is warned of as below one model call (a run's first call alone
  takes about 25,000 tokens). **Only run when** is **Always: no
  pre-check** (the default), **A page changed**, **A feed has new items** or
  **A file changed**, with its address or file (under one of the owner's
  `--fs-root` folders): before each scheduled run that is read, and when
  nothing is new nothing runs and no model is called. With one set, **Watch
  it** makes the schedule a watcher: **Yes: check every hour** (or every 2, 3,
  4, 6, 8 or 12 hours) replaces its times with that step, and it runs only
  when something changed; a file watcher is also checked about 30 seconds
  after its file changes while `tavi serve` runs (at most once a minute and 12
  times an hour). **No** keeps the pre-check at its own times. Editing sends only what changed.
  Under the heading, one line says what the workspace's schedules and
  routines spent this calendar month in its zone ("Scheduled work in October
  2026: 12,345 tokens (about $0.42)."), with the share of
  `scheduled.monthlyTokenBudget` when one is set and a **Near budget** badge
  from 80% of it.
  Its count, of every row the heartbeat's included (the same total the filter's "N of M shown" gives), shows once every list has been read. Each action says what it changed ("Morning brief paused."); a refusal shows
  as an error, in red, with the owner's reason.
- **Later** lists one-off reminders beyond the week (an event with the notices
  still to come: "Mon 5 Oct 10:00 · reminds Sun 4 Oct 20:00, Mon 5 Oct 09:00").
- **Done / missed**, collapsed at the end, lists the reminders that finished or
  were cancelled and the fires missed in the last 30 days.

**New reminder** in the header opens a form: the text; once, event or repeat;
the date and time in the workspace's time zone; an event's notices (the evening
before at 20:00 and one hour before unless you change them); a repeat's cadence,
set with the [cadence field](#the-cadence-field): its times, days of the week,
a day each month or year, an optional last day and its time zone; where to deliver it (**This app**, **Home** — a
notice there, and the result of the task it starts another when that task
settles; with Home off it is said in the app — or a chat you
added as a routine delivery target, enabled and still authorized; a chat that
cannot be reached for a while falls back to the app); and optionally a task
prompt to start on each fire. **Turn on notifications** asks the browser for
permission (only when clicked); once granted, each reminder fired in the app
while the canvas is open also shows one browser notification, never for fires
that were already waiting when the page opened.

A plain schedule opens as its own page (`/center/schedule/schedules/<id>`): its
name and badge, cadence (a watcher's says what it watches, as its row does) and next run, **Run now**, **Pause** / **Resume**,
**Edit**, **Duplicate** and **Delete** (back to the lists, where it waits
behind **Undo** as a row's delete does); its prompt; its policy (the tools it may use
unattended, what happens to a missed run, its run limit, its token ceiling, where its result goes,
when it tells you, what it watches if it is a watcher, its pre-check and when it last read, where alerts go (your Home when it has no alert target, as `schedules add` says), the agent it runs as, whether it may ask questions, its last
run (any run that started, Run now, a watcher, a webhook or an email included) and failures in a row); its **Webhook** — off ("nothing outside can start
it") with **Turn on**, or on since when, at which address, with **New secret** and
**Turn off** (each confirmed): turning it on or making a new secret shows the
secret, the signing key (or, with no encrypted credential store, that signed
calls need one) and how a call sends them once, each in a read-only field
with **Copy**, under "Copy it now", until **Done** or the page is left (see [AUTOMATION.md](AUTOMATION.md)); its **Email trigger** — off ("no email starts it")
with **Set up**, which lists the workspace's email connections that check their senders (Mailgun, Gmail; the only one is
chosen), a **From** field (addresses or `@domain`, comma-separated) and an optional **Subject holds**, under a warning that
email is where injected instructions come from most and that the run may only read — or on since when, on which connection,
from whom, with **Turn off** (confirmed); and its **Fires**, the last 30 from its ledger,
newest first: when each was for in the workspace's time zone, a badge, what
happened in a sentence ("Completed.", "Skipped: the previous run was still
going.", "Stopped after 30 minutes of work, its run limit.", "Stopped after 52,000
tokens, past its ceiling of 50,000 tokens.", "Completed with
nothing to report, so nothing was sent.", "Nothing new at its pre-check, so
nothing ran and no model was called.", "Failed on a provider error; trying
again at Tue 29 Sep 07:02 (retry 1 of 3).", "Webhook call (payload 312 bytes):
completed.", "Its file changed: completed.", "Email (from ann@example.com, 312 bytes): completed.", "Webhook refused 4 calls this hour (4 bad credentials)."), **Retry N** on a retried try's
row, and **Open its task** when one ran. A schedule a routine owns points to the routine's page.

A reminder opens as its own page: what it says, its cadence, next notices,
recent fires with late and missed marks, **Snooze 10 min** / **Snooze 1 h**
(once it has fired and you haven't seen it), **Pause** / **Resume**, **Delete** (back to the lists, where it waits behind
**Undo** as a row's delete does), and "Added from ‹chat›". A schedule's,
reminder's or routine's page is read again whenever the owner reports a change,
so a new fire or run shows without a refresh. With nothing
scheduled the section suggests asking "remind me to stretch every day at
15:00", and offers templates — **Morning inbox brief** and **End-of-day
wrap-up** (schedules delivered into Home, on weekdays), **Weekly research
digest** (a routine, Mondays) and, where reminders are offered, **Daily stretch
reminder** — each opening its form filled in, in the workspace's time zone;
nothing is created until you save it.

**New routine** opens the routine form: its name and objective (empty, with
examples as placeholders, so saving it as it opens creates nothing) and when it runs,
with the [cadence field](#the-cadence-field) (a plain daily time is set up as
before; any other cadence, or once on a date at one time, is the routine's
trigger). It, and **New schedule**, start in the workspace's time zone. On a
routine's page, **Edit routine** changes its name, objective and triggers
(each a cadence field; **Add a trigger**, up to ten, and **Remove trigger N**)
besides its report, delivery, questions and researcher instructions; only what
changed is sent. A routine opens as its own page inside Schedule
(overview, runs, health checks, researcher and settings, revisions), and a run
as a page beneath it. Its current settings read as one labelled value each
("Delivery › target ids", "Execution › timezone"), the raw configuration
behind **Raw configuration (JSON)**. A revision under **Changes** opens with
what restoring it would change against the newest revision, each setting it
differs in shown **Now** and as in that revision (its raw configuration again
behind a disclosure), before **Restore as a new revision**; the newest one says
it is the current revision and has nothing to restore. Each run under **Runs** shows how long it took, its
tokens and its report's headline; the overview's **Last 7 days** sums the
routine's runs, calls and tokens, and a run's summary adds its model and tool
calls, counting those of attempts a provider failure cut short (which its
budget does not). Neither shows a cost. A routine's page leads back to **Schedule**, and a
run's back to its routine; **Cancel run** on a live run asks first ("Stop this
run now?"), with **Keep running** beside it. **Run now** (from the page or the
row in Recurring, and **Preview latest revision**) opens the
run it started; an owner that does not name the run says "Run started." with
**See it under Runs**. A routine's status notice carries the fix beside it:
**Open credentials** when research is blocked by a credential, **Check
readiness** when setup is needed or it paused after repeated failures (Health
also checks readiness on its own for those three), and **Resume delivery** when
the owner paused its delivery target (as **Resume this delivery target** does
on a run's deliveries). An active `news-v1` routine that no run has yet
published a report for says **Not yet tried on its topic**, since its setup
check measured the models on a fixed test set, with **Preview** beside it (its
Overview says the setup check in plain words, "Passed its setup check on a fixed test set.", with the
scorer's measurements under **What it measured**); a
preview that publishes a report clears it, and never activates a routine. While a run is queued, running or interrupted, its page
reads itself again every few seconds while the tab is showing, timeline and
evidence included, and once more as it settles. A run's page lists its **Questions** with how each was
settled; **Always answer … for this routine** keeps your answer for later runs,
and **Edit routine** lists those answers, each with **Forget**. See
[AUTOMATION.md](AUTOMATION.md#agent-routines).

Against an owner without the Command Center that still offers routines and
schedules, the **Center** tab holds Schedule alone, with no rail and no live
updates: its lists are read when it opens, after each action, and every 30
seconds.

#### The cadence field

Every form that says when something runs (a schedule, a routine and each of
its triggers, a repeating reminder) uses one control, a group with its own
legend:

- **Repeats**: **On days of the week**, **Monthly**, **Yearly** or **Once**
  (what the form allows: a reminder's repeat has no **Once**, its own kind
  does; a routine's one-off trigger runs at one time). Days are chips,
  Monday first, each a toggle button named in full, with the presets **Every
  day**, **Weekdays** and **Weekends**; the last day chosen cannot be
  unchosen, so "nothing ticked" never means anything. **Monthly** is a day of
  the month, its nth weekday ("the last Friday") or its last day; **Yearly**
  a month and its day; **Once** a date.
- **Times of day**: **At set times**, one or several (at most six; **Add a
  time**, **Remove time HH:MM**), or **Every few hours** (1–12) within a
  window, its start and end.
- **Until (optional)**: the last date it runs on.
- **Time zone**: a combobox of the zones this browser knows, the
  your own first and marked "(your zone)"; another zone offers **Use
  your zone (…)** back.
- **Next 3 runs**: when it would run next, in its own zone, worked out by the
  owner's scheduler (`schedules preview`) a moment after you stop typing, so
  the preview and the fires cannot disagree; "It does not run again." for a
  cadence that has ended.

What is wrong is said under the group as you type ("The window must end after
it starts, within one day.", "That month has no such day.", "Choose a time zone
from the list."), the field it is about is marked invalid, and Save refuses
with the same words. Editing a schedule or routine sends its cadence only when
it changed, and then whole.

### Heartbeat

The Heartbeat section turns the heartbeat on and tunes it: its instructions,
cadence, active hours, days (the cadence field's day chips and presets; the
last day chosen stays), channels, limits, sources, model, provider and log. See
[HEARTBEAT.md](HEARTBEAT.md).

### Approvals

![The Approvals section: one browser call waiting, with Allow once, Allow until tomorrow, Always allow and Deny](assets/screens/center-approvals.png)

Approvals gathers what waits on you across every task, chat and schedule.

**Waiting** is one queue: the soonest deadline first, a task's needs kept
together under its name, with chips to show only questions, approvals, reviews
or what schedules raised.

- Each pending tool-call round is one card: the tool, a one-line summary of each
  call (the URL, query, path or command; a single call is titled in words, as
  "Write notes.txt"), the task (a link that opens it), the person
  when more than one uses the workspace, a stripe and label for its risk (none
  when no risk was recorded), a countdown when the round expires, and the chat
  it was asked in ("Asked in Telegram").
- It offers only the buttons every call of the round allows (**Allow once**,
  **Allow for this chat**, **Always allow**) and **Deny…**, which asks why,
  since the task reads the reason. A critical-risk call asks you to confirm in
  the card before it runs.
- A round of several calls can be decided per call: untick one and **Allow
  ticked, deny the rest**, with an optional reason for the unticked.
- **Details** shows each call's input, read only when opened (a very long one is
  cut, saying how much is left out).
- Text a model, page or sender wrote (title, command, URL, values, reasons)
  shows control, bidi and invisible characters as visible marks (`⟨U+202E⟩`),
  and the card says so
  ([SECURITY-MODEL.md](SECURITY-MODEL.md#hidden-characters-on-a-card)).
- A decision collapses the card to "Allowed once · just now"; a round already
  decided elsewhere (in Telegram, by an email link, or by expiry) collapses to
  "Already decided in Telegram by Ana, 14:02" instead of an error.
- A question is answered right there, with the same card the task's chat shows
  (why it is asked, its options, when it stops waiting and the chats it was also
  sent to); an answer that arrives after someone answered elsewhere says so.
- Reviews are listed with **Open**, since the results to review are kept or
  rejected where they were made.
- A question or review a delegated agent raises is listed once, under that
  agent's own task, not again under the task that delegated to it.
- What leaves the queue while you look (answered in a chat, decided by an email
  link, expired) folds under **Resolved just now**, saying who and how.

The queue works from the keyboard: `j`/`k` move between cards, the option's
number picks it on a question, `a` allows once, `s` allows for the chat, `r`
denies and `o` opens the card's chat (or agent). A screen reader hears once when
a question's last five minutes begin.

**History** is a table of earlier decisions (approvals, reviews and answered
questions), newest first, filtered by kind, decision, tool and person, showing
who decided and through which channel, how long a grant stands (Once, This chat,
Always; an **Always** row links to its rule in Settings → Permissions) and
when, with **Load more** for older ones. Both lists refresh as decisions arrive
from anywhere. Calls a rule allowed without asking are not listed; they are in
the task's transcript.

### Memory & skills

![Memory & skills: what Tavi remembers with its count, proposals and records, and the skills below](assets/screens/center-memory.png)

Memory & skills shows what the agent knows about you and the skills it follows,
and between them **Chat notes**: every chat's notes in one list, each under its
chat's name, which opens that chat with its panel on Memory. How memory works is
set in Settings → **Memory** (**Memory settings** goes there), and who the agent
is told to be in Settings → **Instructions**.

Where a device answers as [the household](DEVICE.md#in-a-household), **Mine** and **The household's** choose whose memory is
shown. Everybody at home reads what the household knows; admins agree to what waits there, change it and remove it. The Command
Center lists the household's reminders and to-dos too, and anybody at home ticks a to-do off.

**Memory** shows your records and the space they use against your quota, then
what the agent proposes to remember (**Keep** or **Discard** each, **Keep all** /
**Discard all**), then your memory grouped into Facts, Preferences, Lessons and
Summaries, with **Past**, search, **Reveal**, **Correct**, **Forget** and
**Remember**. Other people's memory is never listed, only counted per person.
Every control is described in [MEMORY.md](MEMORY.md).

**Skills** (when the owner offers them) lists what waits for review first, then
every skill with its versions, use count and last use. A version opens its text,
diffed against the version it follows, with **Approve**, **Reject**,
**Activate**, **Disable** and **Roll back to this**. **Approve** on a version you
did not write — an agent's proposal (`chat:…`, the dialog names its chat) or an
Agent Skills package imported as another author's (`archive:…`), the ones `tavi
skills approve` takes only with `--yes` — asks once before it approves: **Yes,
approve** or **Cancel**. A proposal the agent made
also shows **What the task did** (the tool calls of the task it came from, each
on one line), a warning naming what its turn read when that was untrusted
content, **Edit** (your text saved as a new version to review, following the
proposal, which is set aside) and **Regenerate with feedback** (your feedback
sent to the chat it came from as your message, for the agent to propose it
again). When a turn ends with a skill the agent offered on its own, the chat
shows a card after it: *Save how I did this as a skill?* with **Review** (opens
it here), **Not now** (it keeps waiting) and **Don't suggest this** (rejected,
so the topic is not offered again for 30 days). See [SKILLS.md](SKILLS.md).

### Browser

Browser shows the sites the agent is on or was on in the last 30 days, one card
per browser session: **Open now** for sessions still open, then **Earlier**,
newest first, with **Load older**; sessions that never reached a page are
folded under **N sessions that opened no page**. The two newest live cards show the page live,
with **Take control**; a session whose task ended (**Ended**) offers it too, for
the page it kept. The section is described in
[BROWSER.md](BROWSER.md#browser-history).

## Ideas and Welcome

The **Ideas** tab (when the owner offers it) shows things Tavi offers to do for
you; see [IDEAS.md](IDEAS.md). `/welcome` (and `/welcome/<stepId>`, `?all=1` for
every step) is setup's Welcome; see [ONBOARDING.md](ONBOARDING.md). Its rail,
under the steps, has the language picker on every step; on a workspace with
no language set yet, Welcome starts in Bulgarian when that is the first of the
browser's languages Tavi speaks. On a setup where every model connection is
local only, the web search step offers SearXNG first and says that the chosen
provider receives every search query. **Keep Tavi running** gives the command
for the owner that runs the page (`tavi setup service --data-dir <dir>` when
its data directory is not the default) and, on WSL2, the `.wslconfig` note.
The last step names the steps not set up yet and where to finish them later,
and an idea that uses the web says when no search provider is set up.

## Settings

![Settings: what needs you, then one line each on models, apps, home devices and people, beside the list of pages](assets/screens/settings-overview.png)

`/settings` is an overview: what needs you (no model chosen yet, an app to
repair, a device that asks to be added), and one line on how things are now,
each a link to its page. The pages are listed in the left column under a search,
in four groups — **You** (Account, Memory), **Home** (People, Home devices, and
Access while the hub is on), **Tavi** (Models, Instructions, Abilities, Apps) and
**Control** (Permissions, Advanced) — with a count on a page where something
waits. On a phone the overview is the list itself, and each page has a link back
to it.

**Search settings** finds a page or a setting by its name, its help or another
word for it ("api key" finds Stored keys, "bot" finds Find an app), in the page's
language, and opens the page with the setting marked. It finds your connected apps, home devices and people by
their names too, and opens the page of each.

A member's list has Account, Memory, Home devices and Permissions only: the address of any
other page opens Account, and a search finds nothing of the others. Their Home devices has the lights and
plugs of the rooms that are theirs or everybody's, to switch and to set as on their card, and nothing to add or change. The pages:

- **Account**: [your own](#signing-in) name, password, language, time zone and
  signed-in devices. Where nobody signs in it has the language Tavi speaks in the
  canvas, chats and channels (each named in its own language: English,
  Български), saved and switched to the moment you pick one
  ([LANGUAGES.md](LANGUAGES.md)), and the time zone the agent states the local
  time in, whose first entry is the zone of Tavi's own computer.
- **Memory**: whether Tavi remembers and learns from chats, and the way to what
  it remembers, in Center → Memory & skills. For whoever may change the
  workspace's settings, also what is kept without asking, how memories are
  found, the digest and tidy-ups, the limits, and who keeps them
  ([MEMORY.md](MEMORY.md#b3-the-memory-settings-section)).
- **People**: [who signs in](#people) and [who writes on a
  channel](#who-writes-on-a-channel), a page for each person, and what everyone starts
  with (the language and time zone of whoever chose none).
- **Home devices**, the small devices around the home ([below People](#access)), and **[Access](#access)**.
- **Models**: its jobs first (`tavi models` calls them roles), the default and each job, saying whether
  it has its own model, uses the default, or is not set. **Change…** opens one
  searchable picker for the primary model and up to three ordered fallbacks,
  with a test before saving. Its first choice, **Use the default**, returns a job
  to the default (Embedding, which never uses the default, has **No model**
  instead: memory search then matches words only). A chat job's picker leaves
  embedding models out; Embedding's lists only them and offers no fallbacks,
  since vectors from two models cannot be compared, and its **Test** sends one
  embedding rather than a chat; Vision names the model that describes pictures
  for a chat whose model reads none. Above the jobs, a banner
  names the models the default and the jobs (fallbacks too) use that the
  last lifecycle sync says are retired, redirected or retiring within 30 days,
  each with what may replace it: the provider's choice, then Rhumb's pick per
  kind of use, and a **Replace with …** button per model, saying what it was
  suggested for. Replace lists every place the model is used
  (jobs, fallbacks, routines, heartbeats, chats) and moves them only after
  **Replace** in that dialog, as `tavi models replace` does (chats that ran
  on a local connection are left where they are when the new model is
  remote, and listed with that reason); a place that
  failed or could not be read is said as a failure. Below the jobs, a row for each
  connection counts its models, and those of them that retire. **Add
  connection** picks a provider, takes its key, discovers its models and, when
  there is no default yet, asks for one. **Video analysers** checks FFmpeg and which pose, transcription and
  on-screen-text analysers can run here ([VIDEO.md](VIDEO.md)). **Model retirements** (shown unless every connection is local, which Rhumb does not cover)
  stores a free [Rhumb](https://rhumbdata.com/sign-up) key (as the
  credential `rhumb`), after which the owner checks daily which models in use
  retire, are redirected or change price; with one stored, **Check now** runs
  `tavi models sync` and says what it found.

  A connection's row opens **its page**: how many models it has, with **Rediscover**;
  its address; its key (**Replace…**, or another stored key from the row's menu);
  **Local only**, as `tavi models add --local-only` sets it; how long to wait for an
  answer to begin; and **Remove connection**. **Native video**, on a connection whose endpoint
  takes video, has a switch for each model that reads it, which sends it whole clips
  in an attended chat instead of frames once you confirm what leaves the
  machine, and **Test** for any other model. A connection that a plugin manages is only shown.
- **Instructions**: who the agent is told to be. **What you write** has three
  tabs: **Your prompt** (the base prompt of every chat, saved as a revision; if
  someone saved meanwhile your draft is kept, with **Reload saved** and **Copy
  draft**, and **Restore default** stages a reset), **Persona** (picks an agent
  and edits its persona the same way; for an agent a routine runs, it says the
  routine keeps its own pinned instructions, with the way to it) and **Shipped
  default**, read-only. **What a chat starts with** lists the layers in the order
  the model receives them, each with its length: the shipped default (struck
  through when your prompt replaces it), your prompt, an agent's persona, and the
  runtime facts and memory context, which are written per response (open **Sample
  facts** to see an example). **Layers for** shows them for a plain task or for
  one agent. Changes apply from the next message.

  ![Settings → Instructions: Your prompt with the shipped default in use, Shipped default beside it, and What a chat starts with below](assets/screens/settings-system-prompt.png)

- **Abilities**: what Tavi can do besides talking. Each row that leads to a page
  says how it is now. On the page itself are **Titles and summaries** (whether a
  finished task gets a title and a line about it) with **Who writes them** (by
  default the **Fast** role's model when one is bound, else the model the task
  itself used, and never a remote model for a task that ran on a local one);
  **Skill suggestions** (whether Tavi may offer, unasked, to save how it did
  something as a skill for your review: `skills.suggestions`); and **Your to-do
  list** (Tavi's own list, or a task app connected as an MCP server that this
  workspace allows and has enabled: `tasks.home`). The pages are:
  - **Web search**: the services a search asks, in the order it asks them, with
    **Move up**, **Test**, **Turn off** and **Remove…**; those that are on and not
    asked; and those that are off. A second service added beside the only one is
    asked last. Where several are on and nobody chose, Tavi searches with none, and
    the page says so and takes the choice. A service's own name, its address and
    the name of its key are behind **Details**. The order holds from the next
    search on.
  - **Web browser**: **Sites that leave no picture** (the hosts whose pages never
    get a thumbnail, comma-separated, `*.example.com` for a domain and its
    subdomains, `none` for no host), with the way back to the usual ones once you
    changed it; **Browser profile**, cleared here where nobody signs in and under
    Account otherwise; and the site recipes, each with **Save as a site note** (a
    proposed note in the data directory's `site-notes/`, shown off with the `tavi
    browser site-notes --on <id>` that turns it on), its steps behind **Details**,
    and **Forget** in its menu (see [BROWSER.md](BROWSER.md)).
  - **Flights**: whether Tavi searches for flights with Kiwi.com, whether it looks
    at Google Flights too, and the SerpApi key that prices return trips there.
  - **Share prices**: the Finnhub key they come from.
  - **Video**: whether Tavi reads videos, and how many days those from chats and
    uploads are kept ([VIDEO.md](VIDEO.md)).
  - **Ideas** (when the owner offers it): whether Tavi looks for ideas, what they
    may read, and all that you hid, to bring back. See [IDEAS.md](IDEAS.md).
- **Apps**: the apps and channels Tavi works with, those that need you first, each with
  a page of its own: its accounts, what each may be used for, its sites and what each
  tool may do. Below them **Find an app**, by kind, and the **Address for incoming
  messages**. See [APPS.md](APPS.md) and [MCP.md](MCP.md). A channel (Telegram, Mailgun
  email, Gmail, and any channel a plugin adds) is an app here too
  ([CHANNELS.md](CHANNELS.md#managing-connections)):
  - Its page says when it last took a message in and sent one, and what is wrong when
    something is. It has who may write there, its rooms, a form drawn from the channel's
    own description, **Test message** and **Remove…**. A save applies at once, with no
    restart. Settings are saved in the database and secrets in the credential store.
  - A channel that signs in with OAuth uses its plugin's OAuth app or one of your
    own, entered once per channel, and is signed in with **Connect with …** in a
    window of its own, once stored keys are encrypted (**Encrypt stored keys**
    in place). The owner refreshes its token; signing in again must be the same
    account, and changing the channel's OAuth app asks each of its connections
    to connect again.
  - **Test message** offers the people allowed on the connection, each reached in their
    own chat (a Telegram user's private chat is at their user ID), or a target
    typed in, and remembers the last one in this browser; a target it reached
    that is also a sender ID can be allowed as a person right there.
  - **Remove…** revokes the people allowed on the connection and settles a send
    left pending on it as uncertain.
  - While a message's turn runs, the channel shows the agent typing (Telegram,
    Discord).
- **Stored keys**, under **Advanced**: each key by what uses it ("OpenRouter",
  used by Models), with a word when that needs you, and its reference under
  **Details**. **Replace…** stores a new value through a masked form (sent once,
  never shown again), and **Delete…** says first what stops working without the
  key. One that says **No known use** may still be named by something outside
  Tavi. A sign-in is replaced by signing in again, in Apps or in Models. **Encryption** says
  whether the store is encrypted at rest and where its key is, as
  `tavi credentials key` does: "Encrypted; key in the macOS Keychain" (or the
  Secret Service keyring, or `credentials.key` in the data directory), or that
  it is not, with `tavi credentials encrypt` to do it. **Add a key by name** is
  for a plugin or a command that asks for a stored key.
- **Advanced**: things you rarely need. It leads to **Plugins** and to **Stored
  keys**, saying how many there are and what waits for a review. **Go through
  setup again** opens every setup step (the model, about you, apps, channels,
  search and first ideas), keeping what is set up unless you change it
  ([ONBOARDING.md](ONBOARDING.md)); **Rarely used tools** (automatic, always or
  never) wait behind `tools.search` (`models.toolDeferral`); and last, **Delete
  everything**: after you type `reset`, the owner deletes everything it keeps
  (every workspace's chats, tasks, memory, schedules and settings, artifacts,
  saved credentials, installed plugins and logs), starts again on the empty data
  directory, and the page reloads as on a new install.
- **Plugins**, under **Advanced**: what waits for you is first, under **To
  review**. **Review…** shows what a version adds, how it runs and what it asks
  you to set, beginning, for an update, with what is new since the version that
  runs; then **Approve** or **Reject**. A plugin that is on goes on with its
  version until you choose **Switch** beside the one you approved. **You added** has a switch for each
  plugin, and **Settings…** and **Remove…** in its **⋯** menu. **Add more**
  installs one from a folder on Tavi's computer. **Where plugins show** gives
  each canvas contribution its place. Tavi's own are folded under **Built in**,
  each by what it does, and those it cannot work without under **Always on**; a
  fold opens when one in it is not as it should be. Turning one off says first
  what stops. A built-in that sends what it is asked to outside services says
  which. A plugin that is on but not loaded yet is marked **starts with Tavi's
  next start**; one that only adds to the canvas applies at once. **Details** has
  each plugin's id and version, its tools and hooks, and **What its hooks did**:
  each decision's time in the workspace's zone, and each hook's median and worst
  time over its last calls. See [PLUGINS.md](PLUGINS.md).
- **Permissions**: what Tavi may do without asking you first, each rule a
  sentence ("Set a reminder", "Calendar: Create an event") with its pattern
  under **Details**. **You always allow** holds what *Always allow* on a request
  added, and **For one chat, or until tomorrow** what an approval allowed for a
  chat, which it names by title, as a link to it; **Ask again** takes either
  back. **Protection** (for admins) says what guards Tavi against orders hidden
  in what it reads. **Always asked, or never done** lists your ask and deny
  rules, which are loosened only on Tavi's computer, and what comes with Tavi is
  folded under **Rules Tavi comes with** and their count, opened when an
  approval points at one. A page never adds a rule. **Hide keys and passwords** masks keys and tokens a tool returns as
  `[redacted:<kind>]` before the model, the archive or the page sees them, and a
  write that would put such a mark back into a file is refused
  (`tools.redactResults`). See [SECURITY-MODEL.md](SECURITY-MODEL.md).

The forms these views open (a schedule, a provider, a credential, a routine) are
dialogs: the title and the Cancel/Save row stay put while a long form scrolls
between them. `Esc` or the **×** in the title closes one; a click on the page
behind it does not, so a half-filled form survives a stray click. Key and token
fields are masked but are not password fields, so the browser's password manager
does not offer saved logins in them or offer to save a key as a password.

## Routes

Each page has its own path, so a refresh, a bookmark or **Back** lands where you
were. While a fresh page connects, it draws its frame at once — the header,
the sidebar and the main column — and says **Connecting to the owner…** in
the main column until the chat or page is ready:

| Path | Page |
| :--- | :--- |
| `/` | The chat, on the session the page holds |
| `/tasks/<taskId>` | The chat, reading that session |
| `/tasks/<taskId>/<tab>` | The same, with the chat panel open on `activity`, `files` or `setup`. An address from before still opens: `schedule` opens Activity, and `memory`, `instructions` (now **Purpose**) and `details` open Setup with that section open; the address bar is corrected to `activity` or `setup` |
| `/tasks/<taskId>/plugin:<plugin-id>/<contribution-id>` | The same, on a plugin's tab |
| `/center`, `/center/<section>` | The Command Center at `activity` (the default), `approvals`, `schedule`, `heartbeat`, `identity` (Memory & skills) or `browser` |
| `/center/schedule/routines/<routineId>` | A routine's page; `/runs/<runId>` beneath it is one of its runs |
| `/center/schedule/reminders/<reminderId>` | A reminder's page |
| `/center/schedule/schedules/<scheduleId>` | A plain schedule's page |
| `/chats/<section>` | A section of the chats list whole: `mine`, `people`, `shared`, `devices`, `automatic`, or everything `archived` |
| `/devices/<deviceId>` | A device with no chat for you to open: its settings and [properties](#a-devices-settings-and-properties) |
| `/ideas` | The Ideas tab |
| `/welcome`, `/welcome/<stepId>` | Setup's Welcome, at that step (`?all=1` walks every step) |
| `/settings` | Settings' overview; an unknown page of Settings opens it too |
| `/settings/<page>[/<part>]` | A page of Settings (`account`, `memory`, `people`, `hardware`, `access`, `models`, `instructions`, `abilities`, `apps`, `permissions`, `advanced`) and a page under it (`abilities/web-search`, `abilities/browser`, `abilities/flights`, `abilities/prices`, `abilities/video`, `abilities/ideas`, `apps/discover`, `apps/incoming`, `advanced/plugins`, `advanced/keys`). The addresses from before (`general`, `system-prompt`, `search`, `credentials`, `messaging`, `plugins`, `ideas`, `household`, `devices`, `apps/channels`, `people/channels`) open the page that has their content now, and the address bar is corrected |
| `/settings/apps/<app>[/connect]` | A connected app's page, and its connect sheet |
| `/settings/apps/<app>/rooms` | The rooms of a channel, and what Tavi may do there |
| `/settings/models/<connection>` | A model connection's page |
| `/settings/hardware/<device>[/<part>]` | A home device's page, and one under it: `screen`, `voice`, `who`, `rules`, `settings` or `about` |
| `/settings/people/<id>` | A person's page |

`/routines`, `/routines/<routineId>[/runs/<runId>]` and `/settings/schedules`
open the same pages under Schedule, and the address bar is corrected to the new
path. A path the canvas does not know is the chat, and the address bar is
corrected to it. What is narrower than a page (which chat sub-view, whether the
chats are open) stays the page's own state and is not sent to anyone; the chat
panel's open state, tab and width are kept in this browser's local storage.

The chat is part of the canvas's first load; the Command Center, Schedule,
Ideas, Settings and Welcome pages are each fetched the first time you open
one, so that first visit shows "Loading…" briefly, and if the fetch fails the
page offers **Try again**. The same goes, inside a chat, for the side panel's **Files** tab,
**Coming up** in Activity and the sections of **Setup**,
"Repeat this", the takeover overlay and the connect sheet.

## Keyboard

![The keyboard sheet: every shortcut the canvas answers](assets/screens/keyboard.png)

| Key | What it does |
| :--- | :--- |
| `Enter` / `Shift+Enter` | Send / new line |
| `Esc` | Stop the running turn; with a popover or menu open, close only that |
| `Cmd+Alt+Enter` | Allow the waiting round: the card's first button, **Allow once**, or **Allow for this chat** on a browser card |
| `Cmd+Alt+Backspace` | Deny the waiting round |
| `Cmd+K` | Search chats |
| `Cmd+/` | The full sheet: a dialog over the dimmed page with each chord as keycaps (`Esc`, another `Cmd+/` or its **×** dismisses it) |
| `Cmd+Shift+S` | Hide or show the chats |
| `Cmd+Shift+.` | Hide or show this chat's panel |
| `Cmd+Alt+1` … `Cmd+Alt+3` | Open the chat panel on Activity, Files or Setup |

`Ctrl` stands in for `Cmd` where there is no Cmd key. The approve and deny
chords are deliberately awkward, and `Enter` alone never allows anything. These
chords are the browser's to overrule, so each also has a button (the keyboard
icon at the right end of the header, absent on a touch screen and at phone width; the fold
controls on the chats list and the chat panel) and none depends on the chord surviving. The rest (a new chat,
settings, the model picker) are buttons in that sheet rather than keys the page
pretends to own.

## Accessibility and look

<img src="assets/screens/chat-phone.png" alt="The canvas at phone width: the header, a row of buttons for the chats list, a new chat and the chat's panel, the greeting, the suggested prompts, and the composer with its model picker" width="320">

A screen reader hears the events, not the tokens: one region announces
responding, complete, a question, a permission request, a review, stopped and
failed, plus the connection and what your next prompt will do. Every turn is
labelled (`you:`, `assistant:`, `tool:`, `permission required:`) so the
transcript can be searched, focus stays in the prompt box while an answer
streams, and the page honours `prefers-reduced-motion`. While a turn runs, three
bouncing dots under its latest output say it is still working, and in what way:
**Waiting for the model…** until the model's first word (a busy local server
can hold a turn for minutes before it answers), **Writing…** while its reply
streams, and **Working…** while a tool runs.

Notes an action leaves ("Saved.", a model picked, what a chats search found)
are said through that same region, so none is missed for appearing at the same
moment as its line. The page's tab title names the view and, on a chat, its
title (for example `(2) Settings – Models – tavi`), after the count of what is
waiting. **Skip to content** is the first Tab stop, and while a notification is
up **Jump to notification** follows it. Dialogs, the takeover and the expanded
browser view keep focus inside them while open (the page behind is inert) and
give it back to what opened them; a form keeps your place while it saves. An
icon button that cannot be used yet stays focusable and says it is unavailable,
and a confirm reads its warning as it opens. Focus is drawn as an outline, so it
still shows in Windows High Contrast (forced colours), and a field that must be
filled says **Required** on its label line.

The look is Pine & Sun: white cards on a cool, faintly green ground with pine
ink, deep forest with mint when the system is dark (the page follows the
system's light or dark setting; it has no switch of its own), and one warm
accent, the
sun, kept for what waits on you (an approval's dot) and the dot on the
wordmark's i. The header shows Tavi's mark, a speech bubble with a sprout,
which is also the tab's icon and the face over each answer. Text is Inter;
the wordmark, Welcome's title, page titles and an empty canvas's greeting are
Bricolage Grotesque, all self-hosted. Bricolage has no Cyrillic, so a page in
Bulgarian sets those titles in Onest (the wordmark stays Bricolage). Edges are mostly tone, with hairlines
where a card meets a card, and there are no gradients. Motion is small (a
waiting approval settles in and its sun dot's halo breathes while it waits,
and the working dots breathe) and stops under reduced motion. Every colour is
a token, icons are drawn SVG (never an emoji or a glyph), and
`apps/ui/test/styles/design.test.ts` fails the build that breaks one. Text keeps a 4.5:1 contrast and control edges,
focus and selected states 3:1 in both themes, checked from the tokens by
`apps/ui/test/styles/contrast.test.ts`.

The layout has five breakpoints, named once in `apps/ui/src/styles/breakpoints.css`
as `@custom-media` and read by every stylesheet as `@media (--phone)`: `--phone`
(up to 720px), `--wide` (from 960px: Welcome's step
rail), `--overlay` (721–1279px: the chat panel over the transcript),
`--undocked` (below 1280px: the Command Center's rail under its section) and
`--short` (up to 500px tall, a phone on its side: the transcript keeps the
height, the box is one line beside its controls). The
build writes them out (Lightning CSS); `src/lib/breakpoints.ts` holds the same
numbers for the script, `design.test.ts` holds the two equal, and `lint:css`
refuses a width query anywhere else.

A page that fails to draw says so in its place, with **Try again**; the header
and the other pages keep working.

## Reloading

Reloading keeps your session, the page you were on and the page's last task
(its prompts and answers), and the next prompt continues it. The prompts come
from the task's record; when the owner no longer holds every turn, they are
listed apart under **Recorded prompts** rather than guessed onto the wrong
answer. **Earlier in this chat** marks where the turns read back from the
record begin. A turn read back keeps what its saved turn holds: the
memory chip (**Used N memories** or **Looked through N memories**) under its answer, and
what **Repeat this…** says of what the chat read.

A chat on screen shows a turn it takes without you as it happens — Home
reading a worker's answer or a schedule's result — without a reload: once the
chats list says the chat is working, or shows it updated since its last turn
settled (a short turn can start and end between two looks at the list), the
page follows it again.

## Architecture

`tavi ui` combines a loopback HTTP + WebSocket bridge in `@tavi/cli`, a browser transport client in `@tavi/client/browser`, and the React 19 + Vite single-page application in `@tavi/canvas`:

| Layer | Module / Path | Responsibility |
| :--- | :--- | :--- |
| **Loopback UI Bridge & Plugin Route** | `apps/cli/src/server/ui-bridge.ts`, `apps/cli/src/server/plugin-ui-route.ts` | Binds `127.0.0.1`, exchanges one-time fragment tokens for a 12-hour session cookie + tab secret, proxies authorized IPC commands and WebSocket event streams to the owner, and serves CSP-isolated plugin UI assets at `/plugin-ui/<plugin-id>/<content-hash>/<path>`. |
| **Browser Client (`@tavi/client/browser`)** | `packages/client/src/browser.ts`, `packages/client/src/browser/*`, `packages/client/src/reduce-run.ts` | Browser-safe HTTP + WebSocket client (`websocket.ts`), run-event state reducer, and cursor management. |
| **Shell, Startup & Welcome** | `apps/ui/src/features/shell/*`, `apps/ui/src/features/startup/*`, `apps/ui/src/features/welcome/*` | Top-level 3-zone layout, route handling, theme/token CSS enforcement, first-run `/welcome` setup wizard (`ConnectSteps.tsx`), and Home setup checklist. |
| **Chat, Sessions & Transcript** | `apps/ui/src/features/chat/*`, `apps/ui/src/features/chat-panel/*`, `apps/ui/src/features/sessions/*`, `apps/ui/src/features/transcript/*`, `apps/ui/src/features/workers/*` | Sidebar (Home, pinned, **My chats** / **People** / **Shared** / **Devices** / **Automatic**) and its *See all* pages, composer + model picker, Markdown/KaTeX transcript with each turn's steps, workers' cards and read-only view, and the right-hand chat panel (Activity with what is coming up, Files, and Setup: icon and name, purpose, model, memory, people, other chats, details) (`Activity`, `Files`, `Setup`, with `Schedule`, `Memory`, `Instructions`, `Reach` and `Details` inside them). |
| **Command Center, Ideas & Overlays** | `apps/ui/src/features/center/*`, `apps/ui/src/features/needs/*`, `apps/ui/src/features/routines/*`, `apps/ui/src/features/ideas/*`, `apps/ui/src/features/takeover/*`, `apps/ui/src/features/plugin-host/*` | Command Center sections (`activity`, `approvals`, `schedule`, `heartbeat`, `identity`, `browser`), routine/reminder/schedule detail pages, `/ideas` tab, interactive browser takeover modal, and sandboxed plugin iframe host (`tavi.ui/1`). |
| **Settings & Connected Apps** | `apps/ui/src/features/settings/*`, `apps/ui/src/features/apps/*`, `apps/ui/src/ui/QrCode.tsx` | Settings' overview, list and search (`SettingsOverview.tsx`, `SettingsList.tsx`, `settings-index.ts`), its pages (`SettingsPage.tsx`) and the people and their QR-code / deep-link channel pairing (`People.tsx`, `PersonPage.tsx`, `ChannelPeople.tsx`, `QrCode.tsx`); apps and channels, a page each (`ConnectedApps.tsx`, `AppDetail.tsx`, `ChannelAccount.tsx`). |

See [ARCHITECTURE.md](ARCHITECTURE.md) and [TERMINAL-UI.md#architecture](TERMINAL-UI.md#architecture) for how the web canvas and terminal UI share `@tavi/client`.

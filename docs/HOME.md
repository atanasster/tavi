# The lights and plugs of your home

Tavi knows the lights, plugs, switches and power meters of your home by the rooms they
are in and the names you give them, whoever made them. Ask for them in a chat or at a
device ("turn the living room lights off", "a bit brighter", "is the heater on?"), or
use [`tavi home`](CLI.md#tavi-home) in the terminal. The same list of rooms holds
[your home's sensors](DEVICE.md#the-homes-sensors-on-its-screen).

- [Adding a light or a plug](#adding-a-light-or-a-plug)
- [Rooms and names](#rooms-and-names)
- [What Tavi can change](#what-tavi-can-change)
- [Plain sentences, without a model](#plain-sentences-without-a-model)
- [When Tavi asks first](#when-tavi-asks-first)
- [What it draws](#what-it-draws)
- [Who may switch what](#who-may-switch-what)
- [Home Assistant](#home-assistant)
- [An MQTT broker](#an-mqtt-broker)
- [A Matter server you run already](#a-matter-server-you-run-already)
- [Its keys](#its-keys)

## Adding a light or a plug

Tavi adds lights, plugs, switches and sensors that speak Matter, from any maker, and
reaches them over your own network with no maker's account. A thing has a code of eleven
digits on it or in its box, and a QR code that says the same. One QR code on a pack of
several brings each of them, one after the other, and Tavi says how many did not come.
(Matter is a trademark of the Connectivity Standards Alliance. Tavi is not certified by or
affiliated with it.)

On the web page an admin opens Settings → **Home devices** and chooses **Add** under **Lights and
plugs**, and in the phone app **Add** → **A light or a plug**
([step by step](use-cases/get-started/add-your-lights.md)). Both ask whether it is new or in another app
already, show what to press in that app, and name each stage while it is added; that goes on
if you leave. Then the thing blinks, and you say where it is, what it is called and, of a
plug, what is plugged in. Where all your Tavi devices stand in one room, that room is
offered, and the name that its maker gave it is one press away. What is found waiting on your
network has **Add it** beside it, and asks for its code alone. Setup offers the same as **Add your lights**. In a terminal:

```bash
tavi home check                 # whether this computer can add one, and what to do if not
tavi home find                  # what waits to be added
tavi home add 1234-567-8901     # its digits, or what its QR code says (MT:…)
```

One that is in another app already is shared from there: that app shows a new code for
it, and both can switch it from then on. One that is on no network yet is reached by
Bluetooth, and needs your Wi-Fi: `--wifi <name>` asks for the password, gives it to the
thing, and forgets it. Only where you say so, with `--keep-wifi` or **Remember it for the next
one**, is it kept for the next, once this one came in by it: with Tavi's other secrets on its
computer, and shown to nobody. `--kept-wifi` uses it and `tavi home forget-wifi` deletes it. Tavi has
Bluetooth on Linux, through the system's own service. Elsewhere add a new thing with the phone app,
or in its maker's app first and share it from there.

The phone app can add a new one with no Bluetooth on Tavi's computer. It opens the phone's own
page, on an iPhone from iOS 17 on and on Android from 8.1 on with Google Play services: the phone
finds the thing, gives it the Wi-Fi that the phone is on, and hands it to Tavi, which never hears
the Wi-Fi's password. The phone has to be on your home's network.

A thing needs a network with IPv6, inside the home only, which also passes on what is said to
everybody on it. Tavi looks at both before it begins, and says the first that is missing.

`tavi home blink <id>` has one show which it is. `tavi home remove <id>` lets go of it, so
that another home can have it; what a bridge brings goes together, once you say
`--with-others`. `tavi home replace <id> <new id>` puts a new one in the place of one that died,
with its name, its room and what it holds; one that a bridge brings is replaced in the bridge's
own app.

An admin who signed in a while ago gives their password again before one is added, replaced or taken out.

Tavi puts no new firmware on what other makers made: most things are updated in their maker's
own app, so keep that app for those that have one.

**Other names of your rooms** on the same page gives a room the other words that you say for
it: "the lounge" for the living room, or its name in another language. "Lounge lights off"
then means that room.

A door sensor, a thermometer, a leak detector or a button that is added this way is one of
[your home's sensors](DEVICE.md#the-homes-sensors-on-its-screen) once it has a room.

What speaks to these things is a program of its own beside Tavi, the Open Home
Foundation's Matter server, with a service that Tavi starts the first time you look for a
thing or add one ([`tavi matter serve`](CLI.md#tavi-matter)). It answers Tavi alone, on this computer. It
comes with a full install (`tavi plugins install matter` adds it to a smaller one), and
runs on macOS and Linux; Tavi on Windows uses [a server that your home runs](#a-matter-server-you-run-already).
`tavi doctor` says whether it can be reached, and what is missing here for a new thing.

It asks one thing of the internet: the public list of makers, which tells a maker's thing from a
false one ([PRIVACY.md](PRIVACY.md)). `tavi service unit --matter --offline` writes a service that
does not ask, as `tavi matter serve --offline` does where you run it yourself; a thing that is
newer than your Tavi may then be refused.

## Rooms and names

What comes in waits until you say which room it is in:

```bash
tavi home
tavi home place <id> --room "Living room" --name "floor lamp"
```

A room alone means its lights: "kitchen off" leaves the kitchen's plugs as they are, and in a
room with no light it says so, and that anything else there goes by its name. A room that
`place` names and the home does not have is made, and said: an empty room is taken out with
`tavi sensor room <name> --remove`. At
a device that stands in a room, no room at all means that one. A room goes by any of its
names (`tavi sensor room <name> --also`), and by the word for it in a sentence. Where a
word fits two rooms or two lamps, Tavi asks which. On the command line, name it with
`--room`, as the two are listed (`"Kettle (Kitchen)"`), or by the id that `tavi home` prints.

The bulbs of one ceiling light can be one light: give them one name in one room, with
`--together`, or answer **They are one light** when the page asks. They are one line in every
list then, and switch and dim together.

The same rooms, with a switch for each thing and one for all the lights of a room, are on the page
under Settings → **Home devices**, and in the phone app. A switch there asks no model.

What a maker calls a thing is shown to you as its first name, and a model is not told it:
it is told what kind of thing it is until you name it.

## What Tavi can change

On and off, how bright (1 to 100%, or more and less), how warm a white, and a colour, as
far as each lamp has them. A lamp that is off is lit by the others. A room's lights are
told together, in one message where what they come by takes one. "A bit dimmer" leaves
alone what is off, and names a lamp that has not said yet how bright it is.

A thing counts as switched once it says so itself. One that says nothing within two
seconds is named: "the shelf lamp did not answer". It may be switched off at the wall.

"Undo that", within half a minute, puts back what that chat changed last, but for what
somebody changed since by hand.

On the web page an answer that told of or changed something of the home has it under the
answer: the lamp's switch and slider, the room's lights as one, a sensor's reading. They show
how things are now, and not how they were when the answer was written, and are pressed as on
Settings → Home devices: nothing is asked first, and nothing is written into the chat. A chat
read later shows them as they are then, and under an answer that is not the chat's last a
card says **As it is now** with the time it was read, as the thing may have been changed by what
was asked later. A thing that is renamed or moved while its card is open has its new name or room there within a minute.
What has left the home since is said to have, a
thing that does not answer says so, and what is an admin's to change stands still for a
member. A device's setting that was chosen and that its board has not taken yet shows what was
chosen, with what is in force under it. An answer about more than eight things shows the first eight, each with all that the answer told of it, and a link to the home's page.
The terminal says the same as one line of words, which under such an answer begins with
`as it is now:` ([CLI.md](CLI.md)).

An answer that told how something was at another time, such as how the bedroom's warmth
went over the last day or what the heater drew, has the last 24 hours of that reading drawn under it, where
the home remembers it (a plug's watts as in [What it draws](#what-it-draws), a room's
readings as in [DEVICE.md](DEVICE.md#what-is-remembered-of-the-home)). It is drawn in steps: each
ten minutes stand at what it was on average in them, the band around them goes from its lowest to its
highest, and it has a gap where nothing was heard. A plug's last step is the ten minutes that are running, so a kettle
that has just come on is in it. A shorter time that was asked about, such as
the last hour, is the end of that chart, and the model is told so. Every figure on it is one that the home kept:
none is the model's. Point at it, or step through it with the arrow keys, to read one of
the ten minutes; Home and End go to its first and its last. Where the day could not be read,
or nothing of it is kept, that is said under the reading; the card does not wait for the day,
which comes into it when it is read. The terminal draws no day.

## Plain sentences, without a model

"Turn on the kitchen lights", "set the floor lamp to 40%", "are the lights on?",
"how much power is the TV using?" and "undo that" are done or answered without asking a model,
so at once, in a chat, in a message from a channel and at a device. `tavi home` says how
many changes came this way and how many from the model.

Tavi does it alone only where the whole sentence is understood and leaves one meaning. All
others are the model's, as before:

- a name or a word that Tavi does not know, or that fits two things or two rooms;
- a time, a condition or an exception ("in ten minutes", "all but the floor lamp"), and "don't";
- everything in the home at once;
- a chat, where no room is said: it stands in none. A device in no room is the same;
- two devices that heard it, where no room is said.

Where [Tavi asks first](#when-tavi-asks-first), it asks as always, with no model before it.

A chat says one short line, "Switched on floor lamp" or "Set floor lamp to 40%". A device gives a short tone and says nothing,
and the line is in its chat. If the lamp has not answered after two seconds, the device says so.

This is in English. Bulgarian is read the same way, but goes to the model until somebody who
speaks it has read the sentences it was tried with.

## When Tavi asks first

It depends on the thing, and on what is plugged in. This is for what a chat or a device is told in
words: a switch that you press yourself on the page, on the phone or with `tavi home on` is not asked
about. Say what is plugged in with
`tavi home place <id> --holds <what>`:

| What | Tavi asks |
|---|---|
| A light, or a plug with a lamp, a screen or a charger | Never |
| A plug whose use nobody said, or `other`; a switch in the wall | Until you say **Always allow** for that one |
| A plug with a heater or a pump, to turn it on | Every time |
| A plug that must stay on (`alwaysOn`: a fridge, a router), to turn it off | Every time |

What must stay on is left out of "everything off" and of a whole room, and Tavi says so.
Tavi's own code decides this for every call, not the model. After reading something that
somebody else wrote, such as a web page, Tavi asks about a light too, but not where your
[plain sentence](#plain-sentences-without-a-model) says it, as no model read that page for it.

## What it draws

A plug that measures says how many watts it draws, and many count the kilowatt-hours too. The
watts of now are in every list, and you can ask: "how much power do we use?", "what did the
washing machine use this week?", "what draws the most?"
([step by step](use-cases/run-and-maintain/see-what-your-plugs-use.md)).

What was used is remembered only of the things you say, and until then nothing of it is
written down. The page and the phone app ask it of each thing that measures as you add it:

```bash
tavi home place <id> --remember year    # or month, or no
tavi home power                         # now, today and the last seven days, by room and thing
```

`year` keeps every ten minutes for 30 days and every hour for a year; `month` keeps the 30 days
alone. `no` deletes what there is, and going from a year to a month what is older. It is in tavi's database on this computer
([PRIVACY.md](PRIVACY.md)).

- Kilowatt-hours are what the thing itself counts, also over a time in which Tavi did not
  run. One that says only watts has them worked out from those, and that is said: "about 1.2 kWh". A
  day that nobody measured is not known, and no 0.
- For the first day it is still learning. What is usual by this time of day is said once there
  are seven days to go by.
- A light that does not measure is in none of the sums, so what is known of a room is what its
  meters say.
- One that measures the whole home, as one at the main fuses does, is said to with
  `--whole yes`: it alone is the home's figure then, and the other meters are parts of it.
- A new thing in the place of an old one (`tavi home replace`) goes on with its history.

After two weeks Tavi also notices what is not as usual, and the heartbeat of an admin can tell
you: a heater still on from last night, or a freezer that stopped; and after four weeks a day that
used far more than others ([HEARTBEAT.md](HEARTBEAT.md#what-the-home-draws)). Fixed rules on your
Tavi find it; the model of each admin's heartbeat puts it into words. Where one of those runs
somewhere else, or a heartbeat plugin is given it, the question about remembering says so. It offers to turn a thing off and never does so by itself.

What the home draws says when somebody is in, so only an admin's chats are told of it, and a
device's where you let its screen show it. A group chat is not.

### On a device's screen

```bash
tavi device shows kitchen --kinds power     # or --asked power: only once somebody asks
```

The meters of a room are then one more reading of it, in watts, beside its temperature, on every
page that has the room. It is also in Settings → **Home devices** and in the phone app, under
what the screen shows. "Show me the living room's power" opens that room, and its chart where
each of its meters is remembered: a chart of some of them would be taken for the room's. "How
much power do we use?" is answered with the days as bars, or with what draws the most now as
parts of all of it.

A meter of the whole home is in no room's figure. A device whose screen may show power also
says, to whoever asks it, what the home and each thing draw and used.

A board with the pages for it has two more, while the plugin `tavi.sensors` is on:

- **What the home draws**, with `power`: the watts of now, the kilowatt-hours of today beside what
  is usual by this time of day, and what draws the most. "How much power do we use?" opens it.
- **The lights of its room**, with `lights`: `tavi device shows kitchen --kinds power,lights`.
  Each light and each plug that holds a lamp is a row, up to twelve, with whether it is on and how
  bright. On a touch screen a finger switches one, or all of them, at once and with no model.
  "Show me the lights" opens it.

Give the device its room first (`tavi device area kitchen Kitchen`): it shows and switches the
lights of that room and no other. A finger may do what the device may
([who may switch what](#who-may-switch-what)), so anybody who stands there can switch a light. One
that does not answer says so, and one that did not do as it was told is shown as it was after
five seconds.

## All of it as one list

`tavi home look` lists all that the home has, your own devices among it: each board of a device,
each light, plug, switch, meter and sensor, and those that are one to say, such as the lights of a
room. What waits for a room is not in it: `tavi home` lists that. Under each is what it can be read for, set to and told to do:

```bash
tavi home look                          # all of it
tavi home look --room kitchen           # what stands in the kitchen, and what is measured there
tavi home look --format json            # each with its type, unit and bounds, for a program
```

A device of a kind that nobody wrote code for is in the list like any other: what it says of
itself is enough. A member has in it what is theirs and everybody's: no room that is one person's
and not theirs, no device of another person's, and of a light or a plug what it can be set to,
not what it draws.

A part of a thing is in brackets, such as each outlet of a strip. One of them is switched alone
with `--part`; without it, all of them are:

```bash
tavi home off strip --part 2            # the second outlet alone
```

A page draws each of these as a control of one of eight kinds (a reading, a state, a switch, a
figure, a slider, a choice, a colour, and something a device does, which is asked for in a chat and
has no button), chosen from the form of the value alone. It asks
the owner how each is now and sets it with the same request ([IPC.md](IPC.md)), which tells and
does for whoever asks what the home's own pages tell and do for them, and nothing more.

## Who may switch what

| Who | Reads | Switches |
|---|---|---|
| An admin, in their chats, and `tavi home` | Everything | Everything, as the table above |
| A device in a room, where others have accounts | What is on, and what it draws where its screen may show that | What nobody is asked about, a room at a time |
| A member, in their chats and on their page | What is on | What nobody is asked about, a room at a time |
| Somebody who writes in from a channel and has no account, a group chat | Nothing | Nothing |

What nobody is asked about is every light, a plug that is said to hold a lamp, a screen or a
charger, turning a heater or a pump off, and turning on what is always on. The rest, a switch in
the wall among it, and the whole home at once, is an admin's, as is adding, naming and removing. In a home of one person, their
devices may switch what they may.

A member has theirs in Settings → **Home devices**, where what only an admin switches says so.

### One person's room

Every room is everybody's until an admin says that it is one person's: **Whose rooms are they?** in
Settings → **Home devices**, or in a terminal:

```bash
tavi home room Bedroom --whose Sam          # Sam's, and the admins'
tavi home room Bedroom --whose household    # everybody's again
```

Then no other member sees or switches what is in it, nor does a device of the household, one that
stands in that room included; and none of them is told what the room draws. Sam's own devices do,
and admins do. It is everybody's again once Sam has no account here. What the room's sensors say, how
warm it is or that something leaks, still goes by what an admin lets each device show.

## Home Assistant

What Home Assistant has comes into your home by one sign-in, and stays in Home Assistant:

```bash
tavi home connect                       # or with its address: http://homeassistant.local:8123
tavi home bring                         # all that waits, into the rooms that it has there
tavi doctor
```

The page and the phone app do the same, with one list to check first
([Connect Home Assistant](use-cases/run-and-maintain/connect-home-assistant.md)).

- Tavi takes its lights, plugs, switches, meters, thermometers, doors, buttons, alarms and
  presence sensors. Locks, blinds, thermostats, scenes and scripts are not among them.
- You sign in on Home Assistant's own page, and Tavi has what that account has. What it is
  given is a sign-in for that one address, which it keeps in the credential store and gives
  back when you disconnect; ending it in Home Assistant works too, and the list then says so.
- What comes waits until it has a room: until then it is switched by nobody and its sensors
  say nothing to anybody. Later things wait the same way.
- The names that Home Assistant gives are shown as its own, and are not taken for yours, until
  you say what a thing is called.
- A switch in Home Assistant is seen here within the second. Tavi waits for Home Assistant to
  say that a light did it, as with any other.
- What it senses informs the home and the heartbeat, at most three alarms an hour, and starts
  no conversation.

`tavi home remove` of such a thing takes it off your list alone: Home Assistant keeps it.
`tavi home disconnect` takes them all off, with what is remembered of what they used.

Home Assistant's own MCP server may stay connected for the rest, its scripts and covers; it then
leaves lights and plugs to Tavi ([MCP.md](MCP.md#home-assistant)).

What hears Home Assistant and a broker is the plugin `tavi.sensors`. With it turned off, the
list says that they are not listened to, and Home Assistant's own MCP server has its lights
back: `tavi plugins enable tavi.sensors` turns it on.

## An MQTT broker

With no Home Assistant, `tavi home broker mqtt://192.168.1.20:1883` hears what things say at
a broker of what they are, in the form that Zigbee2MQTT, ESPHome and Tasmota write for Home
Assistant. `--username` where it asks who you are, and `--prefix` where they say it under
another topic than `homeassistant`. Tavi only listens there: sensors, buttons and what a plug
uses come into the home, and nothing is switched by it. They wait for a place as well, by
`tavi home place` or on the page. A thing that names no device goes by the topic that its
config is at. `tavi home broker --forget` ends it.

## A Matter server you run already

A home that runs the same server elsewhere, under Home Assistant for one, can bring its
things to Tavi:

```bash
tavi home server attic ws://192.168.1.30:5580/ws
```

The name goes into the ids of its things. Up to four can be named, and `--forget` takes
one off, which leaves its things where they are. `tavi home remove` does not: it takes the
thing out of that server too, so whatever else uses the server, such as Home Assistant,
loses it as well.

## Its keys

The keys to your lights and plugs are in `matter/` in the data directory, and `tavi backup`
carries them, with or without `--include-credentials`. They open on any computer, so keep a
backup where nobody else gets at it, and let one computer alone run with them. A restore
puts them back, and wants their server stopped first, which `tavi stop` does.

`tavi reset` first tells each thing that it is nobody's, and names those that did not
answer: each of those is to be reset itself before another home can have it. Where Tavi
runs, the names are in what it prints, which is its service's log
([OPERATIONS.md](OPERATIONS.md#starting-over)). It refuses, with nothing let go of, while
the server runs as something else than your own account's service.

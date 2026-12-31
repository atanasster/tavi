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
- [Who may switch what](#who-may-switch-what)
- [A Matter server you run already](#a-matter-server-you-run-already)
- [Its keys](#its-keys)

## Adding a light or a plug

Tavi adds lights, plugs, switches and sensors that speak Matter, from any maker, and
reaches them over your own network with no maker's account. A thing has a code of eleven
digits on it or in its box, and a QR code that says the same.

```bash
tavi home find                  # what waits to be added
tavi home add 1234-567-8901     # its digits, or what its QR code says (MT:…)
```

One that is in another app already is shared from there: that app shows a new code for
it, and both can switch it from then on. One that is on no network yet is reached by
Bluetooth, and needs your Wi-Fi: `--wifi <name>` asks for the password, gives it to the
thing, and forgets it: it is written to no file. Tavi has Bluetooth on Linux, through the system's own
service. Elsewhere put the thing on the Wi-Fi with your phone first and share it from there.

`tavi home blink <id>` has one show which it is. `tavi home remove <id>` lets go of it, so
that another home can have it; what a bridge brings goes together, once you say
`--with-others`.

A door sensor, a thermometer, a leak detector or a button that is added this way is one of
[your home's sensors](DEVICE.md#the-homes-sensors-on-its-screen) once it has a room.

What speaks to these things is a program of its own beside Tavi, the Open Home
Foundation's Matter server, with a service that Tavi starts the first time you look for a
thing or add one ([`tavi matter serve`](CLI.md#tavi-matter)). It answers Tavi alone, on this computer. It
runs on macOS and Linux; Tavi on Windows uses [a server that your home runs](#a-matter-server-you-run-already).
`tavi doctor` says whether it can be reached, and what is missing here for a new thing.

## Rooms and names

What comes in waits until you say which room it is in:

```bash
tavi home
tavi home place <id> --room "Living room" --name "floor lamp"
```

A room alone means its lights: "kitchen off" leaves the kitchen's plugs as they are. At
a device that stands in a room, no room at all means that one. A room goes by any of its
names (`tavi sensor room <name> --also`), and by the word for it in a sentence. Where a
word fits two rooms or two lamps, Tavi asks which.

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

A chat says one short line, "Done: floor lamp". A device gives a short tone and says nothing,
and the line is in its chat. If the lamp has not answered after two seconds, the device says so.

This is in English. Bulgarian is read the same way, but goes to the model until somebody who
speaks it has read the sentences it was tried with.

## When Tavi asks first

It depends on the thing, and on what is plugged in. Say it with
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

## Who may switch what

| Who | Reads | Switches |
|---|---|---|
| An admin, in their chats, and `tavi home` | Everything | Everything, as the table above |
| A device in a room, where others have accounts | What is on, not what it draws | What nobody is asked about, a room at a time |
| A member, a contact, a group chat | Nothing | Nothing |

In a home of one person, their devices may switch what they may.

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
carries them. They open on any computer, so keep a backup where nobody else gets at it, and
let one computer alone run with them.

`tavi reset` first tells each thing that it is nobody's, and names those that did not
answer: each of those is to be reset itself before another home can have it. Where Tavi
runs, the names are in what it prints, which is its service's log
([OPERATIONS.md](OPERATIONS.md#starting-over)). It refuses, with nothing let go of, while
the server runs as something else than your own account's service.

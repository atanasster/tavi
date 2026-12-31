# The lights and plugs of your home

Tavi knows the lights, plugs, switches and power meters of your home by the rooms they
are in and the names you give them, whoever made them. Ask for them in a chat or at a
device ("turn the living room lights off", "a bit brighter", "is the heater on?"), or
use [`tavi home`](CLI.md#tavi-home) in the terminal. The same list of rooms holds
[your home's sensors](DEVICE.md#the-homes-sensors-on-its-screen).

- [Rooms and names](#rooms-and-names)
- [What Tavi can change](#what-tavi-can-change)
- [When Tavi asks first](#when-tavi-asks-first)
- [Who may switch what](#who-may-switch-what)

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
somebody else wrote, such as a web page, Tavi asks about a light too.

## Who may switch what

| Who | Reads | Switches |
|---|---|---|
| An admin, in their chats, and `tavi home` | Everything | Everything, as the table above |
| A device in a room, where others have accounts | What is on, not what it draws | What nobody is asked about, a room at a time |
| A member, a contact, a group chat | Nothing | Nothing |

In a home of one person, their devices may switch what they may.

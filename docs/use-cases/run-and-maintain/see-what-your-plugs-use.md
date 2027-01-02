# See what your plugs use

Have Tavi remember what the washing machine, the kettle or the whole home uses, ask for it in a chat, put it on a screen in the kitchen, and be told when something was left on. About five minutes, and then some days for it to learn.

> **Uses:** plugs and meters that measure (**Settings → Home devices**, `tavi home power`) · a device's screen (`tavi device shows <id>`) · the heartbeat (**Center → Heartbeat**)
> **Before you start:** a plug that measures what it draws, in your home already ([Add your lights and plugs](../get-started/add-your-lights.md) or [Connect Home Assistant](connect-home-assistant.md))

## 1. Have it remembered

Open **Settings → Home devices** and the plug's own window, with the arrow at the end of its line or a press of its name. Beside **Remember what it uses** choose **For a year**, or **For a month**. Tavi asks the same as you add a plug that measures. Until you say so, nothing of it is written down.

![The kettle's window: what it draws now, and Remember what it uses set to For a year](../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/01-have-it-remembered.webp)

## 2. See it by room

**Power**, under the rooms, says what the home and each room draw now, what they used today and in seven days. For the first day it is still learning. Once there are seven days to go by, it also says what is usual by this time of day.

<!-- cover -->
![Power: the whole home, the bathroom and the kitchen, each with its watts now; the bathroom also with what it used today, what is usual by now and in seven days, and the kitchen still learning](../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/02-see-it-by-room.webp)

## 3. Ask for it

In a chat of yours, ask "how much power is the washing machine using?". That is answered without a model. "What did it use this week?" and "what draws the most?" go to the model of that chat, which is given the figures. If that is a cloud model, they leave this computer.

![A chat: how much power is the washing machine using, answered in one line with its watts](../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/03-ask-for-it.webp)

## 4. List it in a terminal

`tavi home power` lists every room and thing with now, today and the last seven days; `--room Bathroom` only that room, and `--format json` is for a script. "About" stands before what was worked out from the watts, for a plug that does not count kilowatt-hours itself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/04-list-it-in-a-terminal-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/04-list-it-in-a-terminal.svg" alt="tavi home power: all of them, then each room with its things, what each draws now and used today and in seven days">
</picture>

## 5. Put it on a screen

A device with a screen shows it once you let it. Say which room it stands in with `tavi device area kitchen Kitchen`, then `tavi device shows kitchen --kinds power,lights`: it has a page with what the home draws, and one with the lights of its room, up to twelve, which a finger switches on a touch screen. `tavi device shows kitchen --asked power` shows it only for some minutes after somebody asks.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/05-put-it-on-a-screen-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/05-put-it-on-a-screen.svg" alt="tavi device shows kitchen: power and the lights of its room, always">
</picture>

## 6. Be told of what is not as usual

With the heartbeat on ([Tune the heartbeat](../automation/heartbeat.md)), open **More** in **Center → Heartbeat**. **Things left on, and power that is not as usual** is one of its **Signal sources**, on from the start. After two weeks it can tell you of a heater still on from last night or a freezer that stopped, and after four of a day that used far more than others. Fixed rules on your Tavi find it. The heartbeat's model only puts it into words, and is given the thing's name, its room and its figures for that.

![Center, Heartbeat, More: what it watches, with Things left on, and power that is not as usual turned on](../../assets/use-cases/run-and-maintain/see-what-your-plugs-use/06-be-told-of-what-is-not-as-usual.webp)

## What Tavi will and won't do

What the home draws says when somebody is in. So what is remembered is kept only in Tavi's database on this computer and in its backups. Only an admin's chats are told of it, and a device says it only where you let its screen show power. The heartbeat may offer to turn something off and never does so by itself. **For a year** keeps every ten minutes for 30 days and every hour for a year; **For a month** keeps the 30 days alone. Choosing **No** deletes what was kept of that thing. A light that does not measure is in none of the sums.

## Related

- [Add your lights and plugs](../get-started/add-your-lights.md)
- [Connect Home Assistant](connect-home-assistant.md)
- [Tune the heartbeat: quiet hours and nudges](../automation/heartbeat.md)
- Reference: [HOME.md](../../HOME.md#what-it-draws), [HEARTBEAT.md](../../HEARTBEAT.md#what-the-home-draws), [CLI.md](../../CLI.md#tavi-home)

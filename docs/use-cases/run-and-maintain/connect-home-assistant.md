# Connect Home Assistant

Let Tavi switch the lights and plugs that you have in Home Assistant already, and read its sensors: sign in once, tick what Tavi is to have, and say "turn the kitchen lights off". Everything stays in Home Assistant and keeps working there. About five minutes.

> **Uses:** the home's list (**Settings → Home devices**) · the sign-in at Home Assistant (`tavi home connect http://homeassistant.local:8123`) · lights and plugs in a chat ([HOME.md](../../HOME.md)) · the health check (`tavi doctor`)
> **Before you start:** Tavi running (`tavi start`, [Install Tavi](../get-started/install.md)); Home Assistant on your network, and an account on it that sees what you want to bring

## 1. Say where it is

In **Settings → Home devices**, under **Lights and plugs**, choose **Add**, then **Home Assistant**. If Tavi found it on your network, its address is there already. Else type the one that you open it at, such as `http://homeassistant.local:8123`.

![The window Home Assistant: what happens next, and its address](../../assets/use-cases/run-and-maintain/connect-home-assistant/01-say-where-it-is.webp)

## 2. Sign in to it

Choose **Sign in to Home Assistant**. Its own page opens in another window: sign in there as you always do. You copy no token, and Tavi never sees your password. Close that window once it says that Tavi is let in. If no window opened, use **Open its page**, and if it is the wrong address, **Another address**.

![The window Home Assistant while Tavi waits for the sign-in, with a link to its page](../../assets/use-cases/run-and-maintain/connect-home-assistant/02-sign-in-to-it.webp)

## 3. Check the list

Tavi shows all that it can switch or read there, by the rooms that Home Assistant has. What stands in a room is ticked. Take off what Tavi is not to have, and set each room to the one that you call so here: a name that you do not have yet becomes a new room. What is in no room there has a room field of its own, and **Blink it** shows which light it is, where the light can. A thermometer needs a room, for it says how warm that room is. What you leave waits in your list, for later.

<!-- cover -->
![Check the list: the lights, plugs and sensors of each room, with a tick each and the room they go to](../../assets/use-cases/run-and-maintain/connect-home-assistant/03-check-the-list.webp)

## 4. Say what is plugged in

For all plugs at once: a lamp, a charger, a fridge, a heater. Tavi asks you before it turns a heater on or a fridge off. If they measure what they use, choose whether that is remembered, for a month or a year.

![What is plugged in, with one choice for each plug, and whether what they use is remembered](../../assets/use-cases/run-and-maintain/connect-home-assistant/04-say-what-is-plugged-in.webp)

## 5. Switch something

The switches are on the same page, by room. In a chat, say "turn the kitchen lights off" or "is the heater on?". A device of yours with a microphone understands the same ([HOME.md](../../HOME.md#plain-sentences-without-a-model)).

![Settings → Home devices: the rooms with their lights and plugs, each with a switch](../../assets/use-cases/run-and-maintain/connect-home-assistant/05-switch-something.webp)

A door sensor, a thermometer or a smoke alarm that you brought is with the home's sensors from then on. Home knows in a line whether somebody is in, a door is open or an alarm sounds, the heartbeat tells you when a door has been open for a while, and a device with a screen shows them once you turn that on: `tavi device shows kitchen --kinds doors` ([DEVICE.md](../../DEVICE.md#the-homes-sensors-on-its-screen)). Tavi takes at most three alarms an hour from outside. It is no certified alarm: for smoke and carbon monoxide, also have a detector that sounds by itself.

Want to see how a room was yesterday, or last month? Have its readings remembered: `tavi sensor history --kinds temperature,humidity`. Tavi keeps none until you ask, and deletes what you turn off ([DEVICE.md](../../DEVICE.md#what-is-remembered-of-the-home)).

## In a terminal

`tavi home connect` does the same: it finds Home Assistant, or takes its address, and opens the sign-in. On a computer with no browser, `tavi home connect --paste` prints the address to open elsewhere. `tavi home bring` puts all that waits into its rooms, `tavi home bring --room Kitchen` only what is in that room there, and `tavi home place <id> --room Kitchen` places one. `tavi doctor` says whether Home Assistant answers.

If Home Assistant lets Tavi in no more, because you ended the sign-in there, the list says so: open it and sign in again. **Disconnect** there, or `tavi home disconnect`, takes all that came by it out of your home here, with what is remembered of it, and gives the sign-in back. In Home Assistant nothing changes.

## Zigbee2MQTT, with no Home Assistant

Do your sensors speak to an MQTT broker? `tavi home broker mqtt://192.168.1.20:1883`, with `--username` if it asks who you are, hears all that say there what they are, as Zigbee2MQTT's, ESPHome's and Tasmota's do. They wait in your list for a room. Tavi only listens there: nothing is switched by it. A light, a plug or a sensor that speaks Matter needs neither: [Tavi adds it itself](../get-started/add-your-lights.md).

## Its cameras

List one by the name you call it: `tavi camera add home-assistant --entity camera.front_door --name "front door"`. Then ask "what does the front door camera see?" and, on a local vision model, Tavi takes one snapshot and looks ([DEVICE.md](../../DEVICE.md#looking-through-the-camera)). `tavi camera list` shows them, and `tavi camera remove "front door"` takes one off.

## What Tavi will and won't do

Tavi sees what the account sees that you signed in with, and switches only what you ticked. It keeps the sign-in encrypted, for that one address, and takes from Home Assistant what a thing is called, who made it, what it can do and how it is now, and no other text. A name that Home Assistant gave stays marked as not yours until you type one, so nothing written there can tell Tavi what to do. Nothing that it says starts a conversation or moves a device. Locks, blinds, thermostats and scenes are not brought: for those, add Home Assistant's own MCP server ([Add an MCP server](../connected-apps/add-an-mcp-server.md)), where each asks before it is done.

## Related

- [Add your lights and plugs](../get-started/add-your-lights.md), those that are not in Home Assistant
- [See what your plugs use](see-what-your-plugs-use.md)
- [Put small devices around your home](put-small-devices-around-your-home.md)
- [Give Tavi a camera](give-tavi-a-camera.md)
- Reference: [HOME.md](../../HOME.md), [CLI.md](../../CLI.md#tavi-home), [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings)

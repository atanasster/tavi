# Put small devices around your home

Give the kitchen and your desk each a small board that Tavi knows by name: one that hears and speaks, says how warm it is, or has a button. Any chat of yours can then say something aloud there, ask how warm it is, or turn it down, as far as you let it. About fifteen minutes for the first board.

> **Uses:** devices by name (`tavi device add <id>`) · the door for your home's boards (`tavi door on`) · what a board says it is (`tavi device show <id>`) · who may use it (`tavi device permit <id>`) · its settings and rules (`tavi device setting <id>`, `tavi device rule <id>`)
> **Before you start:** Tavi running on a computer that stays on ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)); a small board with firmware that speaks Tavi's link, on the same home network; for one that hears or speaks, `tavi setup speech` (about 800 MB)

## 1. Name the places

Give each place a device: `tavi device add kitchen --name "Kitchen"`, then `tavi device add desk --name "Desk"`. Each has a chat of its own, titled with its name, and is told nothing of the other. `tavi device list` shows them both.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/01-name-the-places-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/01-name-the-places.svg" alt="tavi device list: the kitchen and the desk, each with the owner answering and its own folder">
</picture>

## 2. Let a board in

Boards reach Tavi through a door that is shut until you open it: choose **Turn on home devices** in **Settings → Home devices**, and Tavi keeps it open. In a terminal that is `tavi door on`, then `tavi start`, which keeps its program running. For a board with a label, run `tavi device join`, or choose **Find a new board** in **Settings → Home devices**: it finds the board on your network, asks for the code on the label, and shows you what the board says it is before you make it a board of the kitchen (in the terminal, with `tavi device accept 0b0b0b0b --into kitchen`, with the id that `join` shows). For one that asks for six digits, run `tavi device pair kitchen` and give it the code, which lets in one board and is good for ten minutes. The desk's board comes in the same way.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/02-let-a-board-in-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/02-let-a-board-in.svg" alt="tavi device pair kitchen: a six-digit code that lets one board into the kitchen, the address the board dials and the certificate it trusts">
</picture>

## 3. Approve what it says it is

A board says what it is and what it can do, in its maker's words, and none of it is used until you say so. You have already, if you let it in by its label. Else `tavi device show kitchen` prints it: here a speaker with a thermometer, a volume and a button called `stop`. Its last line is the command that approves exactly what you read, `tavi device approve kitchen --digest 11979ed27f43` (with the digest it shows you). Should new firmware say something else later, what you approved stays in force until you approve the new one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/03-approve-what-it-says-it-is-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/03-approve-what-it-says-it-is.svg" alt="tavi device show kitchen: what the board says it is, with its reading, its setting and its button, and the command that approves it">
</picture>

## 4. Say who may use it

Your own chats may read a device you added: ask Home "How warm is it in the kitchen?" and the answer says how old the reading is. On the web page the reading stands under the answer too, and follows the board for as long as you look at it. To have them speak and show things there without asking each time, run `tavi device permit kitchen --to admin --can read,operate`, with your own name in place of `admin` if Tavi knows it. A look through its camera, a change of its settings and a movement still ask. The desk's chat, which anyone at the desk can talk to, is told nothing of the kitchen until you permit that too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/04-say-who-may-use-it-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/04-say-who-may-use-it.svg" alt="tavi device permit kitchen: the admin's chats may read it and have it do things, its own chat reads it, and the desk is told nothing of it">
</picture>

If others at home have accounts too, the kitchen answers as the household: it knows what the household knows and uses nobody's own memory, reminders or private accounts. For the board on your own desk, run `tavi device belongs desk` with your name after it, or choose yourself under **Whose is it?** on its page. It then answers from what is yours, and everyone in the room hears it ([In a household](../../DEVICE.md#in-a-household)).

## 5. Have its button quiet the desk

Some things should not wait for a model. `tavi device rule kitchen --when button:stop --stop desk` has the kitchen's button end whatever the desk says or does, at once. The volume is set as directly: `tavi device setting kitchen volume 40`, or say "quieter" to a board that hears. The value shown is the one the board says is in force.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/05-have-its-button-quiet-the-desk-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/05-have-its-button-quiet-the-desk.svg" alt="tavi device rule kitchen: the button called stop stops the desk">
</picture>

## 6. See them all in the web UI

Open **Settings → Home devices**. Each device is there by its name, with what it last measured. Open it for its own page: its name, room and volume first, then its purpose, its voice, who can use it, its rules, all its settings and what it is. Letting a board in, approving, permits, settings and rules are all done there too.

A device that measures has the room it is in there, and among its settings how often it measures. Which readings are remembered, and for how long, is chosen once for the whole home, on the list's page. What a screen shows, always or only when somebody asks, is on the page of the device with the screen. Does a better thermometer show something else? Open **About this device** on its page, press **Correct…** beside the reading and type what that one shows, and Tavi says by how much the device will be corrected from then on. To ask one device about another, "show me the balcony sensor", let it read that one under **Who can use it**. For its page to open as well, give the sensor a room and turn that screen on for it.

A device that comes and goes, such as a reader in the car, is shown as away since when, with its last figures and their time, and a chat answers with them too. Under **When it is away** on its page you say after how many days your heartbeat tells you that it stays away, and whether Tavi keeps those last figures ([A device that comes and goes](../../DEVICE.md#a-device-that-comes-and-goes)).

A device that watches a door, a leak, smoke or carbon monoxide, or whether somebody is in, has each of those on its page: give each a room, and a door or an alarm a name such as "Under the sink". Ask "Is there a leak?" from then on. A sensor that is not heard is never called dry or closed, and taking a device out while its alarm sounds asks you once more. This is no certified alarm: for smoke and carbon monoxide, also have a detector that sounds by itself ([your home's alarms](../../DEVICE.md#the-homes-sensors-on-its-screen)).

The lights and plugs of your home are on the same page, whoever made them ([Add your lights and plugs](../get-started/add-your-lights.md)). A device that stands in a room and hears switches that room's: "lights off". One with a touch screen has a page with a switch for each, once you turn that on: `tavi device shows kitchen --kinds power,lights` ([See what your plugs use](see-what-your-plugs-use.md)).

A board with a screen that has pages keeps what you ask it for: say "What's the weather in Oslo?" to it, and Oslo's weather has a page there from then on, beside the clock. So has a price, once you stored a Finnhub key in **Settings → Abilities → Share prices**. "Remove Oslo" takes one off, and for ten minutes "put it back" brings it back. `tavi device pages desk` lists them ([DEVICE.md](../../DEVICE.md#devices-by-name)).

<!-- cover -->
![Settings → Home devices, the kitchen: the temperature it last measured, its name, room and volume, then its purpose](../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/06-see-them-all-in-the-web-ui.webp)

## 7. Say how it should answer

Every device stands in the chats list too, under **Devices**. Open the menu of the kitchen's row and choose **Settings…**, and write its **Purpose**: "This device is in the kitchen. Answer in one or two sentences." It is read with everything said to the kitchen from then on. In the terminal it is `tavi device purpose kitchen`, with the text after it.

![The kitchen opened from the chats list on Settings: its name, its room and its purpose, one or two sentences at a time](../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/07-say-how-it-should-answer.webp)

## 8. See what it can do and how it is

Choose **Properties** beside **Settings**. **Now** says whether it is connected and what it measured last, **What it can do** has what its maker says it hears, says, measures and notices, and **Hardware** has its model, its maker and its firmware.

![The kitchen's Properties: connected, the temperature it measured last, what it can do, and its hardware with model, maker and firmware](../../assets/use-cases/run-and-maintain/put-small-devices-around-your-home/08-see-what-it-can-do-and-how-it-is.webp)

## What Tavi will and won't do

Nothing listens for boards until you turn the door on, and then only on your home network, over an encrypted connection to boards you let in. What a board says of itself is its maker's word: Tavi uses none of it before you approve it, and lets it answer nothing that waits for you, unless you turn that on for a device with a screen, for your own reminders and to-dos (`tavi device approvals <id> on`). A look through a camera has a permission of its own, whether somebody is there is told to no chat until you permit it, and an arm's moves are asked about each time. A setting that switches a microphone or a camera, or that keeps somebody safe, can be changed only at the board itself.

## Related

- [Talk to Tavi on a small device](talk-on-a-small-device.md)
- [Add your lights and plugs](../get-started/add-your-lights.md)
- [Connect Home Assistant](connect-home-assistant.md)
- Reference: [DEVICE.md](../../DEVICE.md#devices-by-name), [DEVICE-MANIFEST.md](../../DEVICE-MANIFEST.md), [CLI.md](../../CLI.md#tavi-door)

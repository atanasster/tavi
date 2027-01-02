# Add your lights and plugs

Bring the lights and plugs you have into Tavi, whoever made them, and switch them with "turn on the kitchen lights". They keep working in their own app, and no maker's account is asked for. About five minutes for the first one.

> **Uses:** the home's list (**Settings → Home devices**) · what Tavi needs of its computer (`tavi home check`) · lights and plugs in a chat ([HOME.md](../../HOME.md))
> **Before you start:** Tavi running on a computer that stays on ([Keep Tavi running in the background](keep-tavi-running.md)), on the same network as the lights; a light or a plug with the Matter sign on it or its box

## 1. Ask whether this computer can

Run `tavi home check` at Tavi's computer. It looks at what lights and plugs need and names the first thing that is missing, with what to do about it: a network with IPv6 turned on (inside your home is enough), one that lets Tavi look around on it, and the add-on that speaks to them, which `tavi plugins install matter` puts there if it is not. The page and the phone app look at the same before they begin.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/01-ask-whether-this-computer-can-dark.svg">
  <img src="../../assets/use-cases/get-started/add-your-lights/01-ask-whether-this-computer-can.svg" alt="tavi home check: this computer can bring in lights and plugs, and whether it has Bluetooth for one that is on no network yet">
</picture>

## 2. Say which app has it

Open **Settings → Home devices** and, under **Lights and plugs**, choose **Add**. Does the light work in another app already? Choose **No, it already works in another app** and pick the app: Tavi shows what to press there, and that app then shows a code of 11 digits. Is it just out of its box? With Bluetooth at Tavi's computer, on Linux, choose **Yes, it is new**; else add it with Tavi's phone app, or in its maker's app first. If you have Home Assistant, its lights, plugs and sensors come at once: [Connect Home Assistant](../run-and-maintain/connect-home-assistant.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/02-say-which-app-has-it-dark.webp">
  <img src="../../assets/use-cases/get-started/add-your-lights/02-say-which-app-has-it.webp" alt="In Govee: what to press in that app to have it show a code, and I have the code">
</picture>

## 3. Type its code

Choose **I have the code**, type the 11 digits and choose **Add it**. Tavi names each stage as it goes: finding it, making it safe, bringing it onto your network. That takes a minute or two and goes on if you close the window. If it fails, it says the most likely reason first: often the code has run out, or the light has no power.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/03-type-its-code-dark.webp">
  <img src="../../assets/use-cases/get-started/add-your-lights/03-type-its-code.webp" alt="Its code, with the 11 digits typed in, and a button that reads the square code off a picture">
</picture>

## 4. See which one it is

The light blinks, and Tavi asks **Is this the one?** Choose **Yes, this one**, or **No, another** if a different lamp blinked, so that no lamp ends up under another's name.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/04-see-which-one-it-is-dark.webp">
  <img src="../../assets/use-cases/get-started/add-your-lights/04-see-which-one-it-is.webp" alt="Is this the one? It is blinking now, with Yes, this one, No, another and Blink again">
</picture>

## 5. Say where it is

Give it a room and a name, in the words you will use when you ask: "Kitchen" and "worktop light". A room that is new is added to your home. Of a plug, Tavi also asks what is plugged in, and before a chat turns a heater on or a fridge off, it asks you. If the plug measures, it asks whether to remember what it uses ([See what your plugs use](../run-and-maintain/see-what-your-plugs-use.md)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/05-say-where-it-is-dark.webp">
  <img src="../../assets/use-cases/get-started/add-your-lights/05-say-where-it-is.webp" alt="Where is it? with the room Kitchen and the name worktop light">
</picture>

## 6. Switch it

Each room is on the page with a switch for each light, and one for all of them where there are several. The arrow at the end of a light's line, or its name, opens it: how bright it is, its name and room, **Blink it**, **Replace it with a new one** and **Remove**. The phone app shows the same rooms.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/06-switch-it-dark.webp">
  <img src="../../assets/use-cases/get-started/add-your-lights/06-switch-it.webp" alt="Settings → Home devices: the kitchen with All lights and a switch for each of its lights">
</picture>

## 7. Say it in words

In any chat of yours, or to a Tavi device that hears, say "turn on the kitchen lights", "set the worktop light to 40%" or "is the ceiling light on?". A plain sentence like these is done at once, with no model asked. A device that stands in a room needs no room said: "lights off" there means its own. "Undo that" within half a minute puts it back.

On the web page what the answer was about stands under it, as it is now and not as it was when the answer was written: the switch that it turned, or how bright it set the light. Ask about one light, and all that it can be set to is there. Press or move it there and it is done, as on the page of step 6, with nothing asked and nothing written into the chat ([HOME.md](../../HOME.md#what-tavi-can-change)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/add-your-lights/07-say-it-in-words-dark.webp">
  <img src="../../assets/use-cases/get-started/add-your-lights/07-say-it-in-words.webp" alt="A chat: turn on the kitchen lights, answered in one short line that says it is done, with a switch for all the kitchen's lights and one for each light under it">
</picture>

## In a terminal

`tavi home find` lists what waits nearby, `tavi home add 1234-567-8901` adds one by its code, `tavi home place <id> --room Kitchen --name "worktop light"` says where it is, and `tavi home on --room Kitchen` switches it. `tavi home` alone lists everything ([CLI.md](../../CLI.md#tavi-home)).

## What Tavi will and won't do

Tavi speaks to a light directly, over your own network: nothing goes by a maker's cloud. A light counts as switched only once it says so itself. One that says nothing for two seconds is named, and is often switched off at the wall. When a chat is to switch a plug whose use nobody said, Tavi asks you first, until you choose **Always allow**. A switch that you press yourself is not asked about. Others with an account here switch the lights of shared rooms and of their own, and only an admin adds, names or removes one. Plain sentences without a model are in English for now; in Bulgarian the model reads them. Tavi on Windows itself cannot add a light: run it in WSL, on a Mac or on Linux.

The keys to your lights are in Tavi's data folder and in every backup: make one with `tavi backup --out <dir>` once you have added a few ([Back up, export and restore your data](../run-and-maintain/back-up-and-restore.md)).

## Related

- [Connect Home Assistant](../run-and-maintain/connect-home-assistant.md)
- [See what your plugs use](../run-and-maintain/see-what-your-plugs-use.md)
- [Put small devices around your home](../run-and-maintain/put-small-devices-around-your-home.md)
- Reference: [HOME.md](../../HOME.md), [CLI.md](../../CLI.md#tavi-home)

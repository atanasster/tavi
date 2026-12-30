# Connect your home's sensors

Let Tavi read the Home Assistant sensors you choose, someone in the hall, the front door, a smoke alarm, the office temperature, so Home knows what is going on and the heartbeat can tell you a door has been open for a while. About ten minutes.

> **Uses:** the credential store (`tavi credentials set homeassistant.token --file ha-token.txt`) · the home sensor sources (`tavi sensor source add home-assistant --url http://homeassistant.local:8123 --entity binary_sensor.front_door`) · the health check (`tavi doctor`) · the heartbeat ([HEARTBEAT.md](../../HEARTBEAT.md))
> **Before you start:** Tavi running (`tavi start`, [Install Tavi](../get-started/install.md)); Home Assistant on your network, and an account on it that may read the sensors you want

## 1. Store Home Assistant's token

In Home Assistant, open your profile, then **Security**, and under **Long-lived access tokens** choose **Create token**. Save it in a file only you can read (`chmod 600 ha-token.txt`), then run `tavi credentials set homeassistant.token --file ha-token.txt`. Tavi keeps it encrypted and never prints it back; delete the file once it is stored.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/01-store-home-assistant-s-token-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/01-store-home-assistant-s-token.svg" alt="tavi credentials set homeassistant.token --file ha-token.txt: the token stored">
</picture>

## 2. Choose the sensors Tavi reads

Name Home Assistant's address and each sensor, by its entity id (Home Assistant shows it under the entity's **Settings**): `tavi sensor source add home-assistant --url http://homeassistant.local:8123 --entity binary_sensor.hall_motion --entity binary_sensor.front_door --entity binary_sensor.kitchen_smoke --entity sensor.office_temperature`. Tavi reads only these, up to 64; run it again with a new list to change them. It understands presence and motion, doors and windows, smoke, carbon monoxide and water alarms, temperature, humidity, light, CO₂, air quality and noise, and buttons and doorbells. No Home Assistant, but Zigbee2MQTT? Read its broker the same way: `tavi sensor source add mqtt --url mqtt://192.168.1.20:1883 --entity binary_sensor.hall_motion_occupancy`, with `--username` and `--password-ref` if it asks for them. No Home Assistant, but Matter devices? Tavi does not run a Matter server or install one: run matterjs-server yourself (`npm install matter-server`, then `npx matter-server`, with Node.js 22.13 or later; it listens on `ws://localhost:5580/ws`) and commission your devices into it, then `tavi sensor source add matter --url ws://127.0.0.1:5580/ws --entity 4/1`, each endpoint as `<node id>/<endpoint>` as the server lists it ([CLI.md](../../CLI.md#tavi-sensor)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/02-choose-the-sensors-tavi-reads-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/02-choose-the-sensors-tavi-reads.svg" alt="tavi sensor source add home-assistant: reading 4 entities from Home Assistant">
</picture>

## 3. Check that it is connected

Run `tavi doctor`. Its Home Assistant line says whether Tavi is connected, how many sensors it reads and when it last heard from them. If it says the token was refused, store a new one as in step 1: Tavi tries again every five minutes. If Home Assistant is down, Tavi keeps trying, and what the sensors said no longer counts until it is back.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/03-check-that-it-is-connected-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/03-check-that-it-is-connected.svg" alt="tavi doctor: Home Assistant connected, 4 entities, last heard just now">
</picture>

## 4. See what Tavi knows of the house

`tavi sensor source list` shows what Tavi reads. From now on Home knows in a line whether someone is in, a door is open or an alarm is sounding, and the heartbeat tells you when a door or window has been open for a while or an alarm goes off. To stop, run `tavi sensor source remove home-assistant`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/04-see-what-tavi-knows-of-the-house-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/connect-your-homes-sensors/04-see-what-tavi-knows-of-the-house.svg" alt="tavi sensor source list: Home Assistant and its four entities">
</picture>

Have a device with a screen? Say which sensor is what, in your own names, and turn on what the screen may show: `tavi sensor place binary_sensor.front_door --is door --name "Front door"`, then `tavi device shows kitchen --kinds doors` ([DEVICE.md](../../DEVICE.md#the-homes-sensors-on-its-screen)).

Have a sensor board that you joined to Tavi yourself? It needs no home system: open it in Settings → **Home devices** and pick its **Room**, or type at the terminal `tavi sensor place balcony/temperature --is temperature --room Balcony`, by the device's name and the reading, which `tavi device show balcony` lists. From then on it is a sensor like the others. If it shows too much or too little, open **About this device** there, press **Correct…** beside the reading and type what a better instrument shows, and it is corrected from then on. Is the room a balcony or a cellar? Say that it is outside, under **For the whole home** in **Home devices** or with `tavi sensor comfortable --room Balcony --outside yes`, and nothing calls it cold or damp.

Does your board watch a door, a leak, smoke or carbon monoxide? They are on the same page, each in a group of its own: give each a room, and a name such as "Under the sink". From then on "Is there a leak?" and "Is the balcony door open?" are answered, and an alarm is told as a home system's is. A sensor that is not heard is never called dry or closed. This is no certified alarm: for smoke and carbon monoxide, also have a detector that sounds by itself, with no network and no Tavi.

Would you rather it showed nothing until you ask? `tavi device shows kitchen --asked temperature,co2`. Then "how is the bedroom?" or "show the air today" opens the page for five minutes.

Want to see how a room was yesterday, or last month? Have its readings remembered: `tavi sensor history --kinds temperature,humidity`. A device that shows them then has their charts: open a room on it. Add `--keep year`, and in time you can ask how it was in each month of the last year. Tavi keeps none until you ask, and deletes what you turn off ([DEVICE.md](../../DEVICE.md#what-is-remembered-of-the-home)).

Have cameras in Home Assistant too? List one by the name you call it: `tavi camera add home-assistant --entity camera.front_door --name "front door"`. Then ask "what does the front door camera see?" and, on a local vision model, Tavi takes one snapshot and looks ([DEVICE.md](../../DEVICE.md#looking-through-the-camera)). `tavi camera list` shows them, and `tavi camera remove "front door"` takes one off.

## What Tavi will and won't do

Tavi connects only to the address you gave, reads only the sensors you listed, and keeps only what kind of thing happened and its numbers: never a name, a note or any other text Home Assistant sends, so nothing there can tell Tavi what to do. It takes at most three alarms an hour from Home Assistant. Nothing Home Assistant says starts a conversation or moves a device: it informs Home and the heartbeat. Tavi changes nothing in Home Assistant; to control your home, add Home Assistant's own MCP server ([Add an MCP server](../connected-apps/add-an-mcp-server.md)).

## Related

- [Let Tavi know when you are busy](let-tavi-know-when-you-are-busy.md)
- [Give Tavi a camera](give-tavi-a-camera.md)
- [Tune the heartbeat](../automation/heartbeat.md)
- Reference: [CLI.md](../../CLI.md#tavi-sensor), [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings), [DEVICE.md](../../DEVICE.md#what-the-device-sees)

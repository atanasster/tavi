// usage: node pretend.mjs <storage folder> <port> <passcode> <discriminator> <what,what>: a thing that speaks Matter
import { Environment, Logger, ServerNode } from "@matter/main";
import { ColorTemperatureLightDevice } from "@matter/main/devices/color-temperature-light";
import { ContactSensorDevice } from "@matter/main/devices/contact-sensor";
import { ExtendedColorLightDevice } from "@matter/main/devices/extended-color-light";
import { OnOffPlugInUnitDevice } from "@matter/main/devices/on-off-plug-in-unit";
import { TemperatureSensorDevice } from "@matter/main/devices/temperature-sensor";

const [folder, port, passcode, discriminator, what] = process.argv.slice(2);
Logger.level = "error";
Environment.default.vars.set("storage.path", folder);
const name = `Pretend ${discriminator}`;
const node = await ServerNode.create({
  id: "pretend",
  network: { port: Number(port) },
  commissioning: { passcode: Number(passcode), discriminator: Number(discriminator) },
  productDescription: { name, deviceType: 0x10d },
  basicInformation: {
    ...{ vendorName: "Pretend", vendorId: 0xfff1, nodeLabel: "", productName: name, productId: 0x8000 },
    ...{ serialNumber: discriminator, uniqueId: discriminator },
  },
});
const white = {
  ...{ colorTempPhysicalMinMireds: 153, colorTempPhysicalMaxMireds: 454, coupleColorTempToLevelMinMireds: 153 },
  ...{ startUpColorTemperatureMireds: 300, colorTemperatureMireds: 300, colorMode: 2, enhancedColorMode: 2 },
};
const lit = { colorControl: white, levelControl: { currentLevel: 254 } };
const kinds = {
  color: [ExtendedColorLightDevice, lit],
  white: [ColorTemperatureLightDevice, lit],
  plug: [OnOffPlugInUnitDevice, {}],
  warmth: [TemperatureSensorDevice, { temperatureMeasurement: { measuredValue: 2150 } }],
  door: [ContactSensorDevice, { booleanState: { stateValue: true } }],
};
const made = {};
for (const [at, one] of what.split(",").entries()) {
  const [device, state] = kinds[one];
  made[one] = await node.add(device, { id: `${one}${String(at)}`, ...state });
}
await node.start();
console.log(JSON.stringify({ code: node.state.commissioning.pairingCodes.manualPairingCode }));
// A line opens the door, as somebody would.
process.stdin.on("data", () => void made.door?.set({ booleanState: { stateValue: false } }));
process.on("SIGTERM", () => void node.close().then(() => process.exit(0)));

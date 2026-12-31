// usage: node pretend.mjs <storage folder> <port> <passcode> <discriminator> <what,what>: a thing that speaks Matter
// PRETEND_NAME, PRETEND_MAKER: what its maker calls it, and who that is. PRETEND_NETWORK: the one network card it is heard on.
import { Environment, Logger, ServerNode } from "@matter/main";
import { ElectricalEnergyMeasurementServer } from "@matter/main/behaviors/electrical-energy-measurement";
import { ElectricalPowerMeasurementServer } from "@matter/main/behaviors/electrical-power-measurement";
import { PowerTopologyServer } from "@matter/main/behaviors/power-topology";
import { ColorTemperatureLightDevice } from "@matter/main/devices/color-temperature-light";
import { ContactSensorDevice } from "@matter/main/devices/contact-sensor";
import { ExtendedColorLightDevice } from "@matter/main/devices/extended-color-light";
import { OnOffPlugInUnitDevice } from "@matter/main/devices/on-off-plug-in-unit";
import { TemperatureSensorDevice } from "@matter/main/devices/temperature-sensor";
import { ElectricalSensorEndpoint } from "@matter/main/endpoints/electrical-sensor";

const [folder, port, passcode, discriminator, what] = process.argv.slice(2);
Logger.level = "error";
Environment.default.vars.set("storage.path", folder);
const { PRETEND_NAME: name = `Pretend ${discriminator}`, PRETEND_MAKER: vendorName = "Pretend", PRETEND_NETWORK: network } = process.env;
if (network !== undefined) Environment.default.vars.set("mdns.networkInterface", network);
const node = await ServerNode.create({
  id: "pretend",
  network: { port: Number(port) },
  commissioning: { passcode: Number(passcode), discriminator: Number(discriminator) },
  productDescription: { name, deviceType: 0x10d },
  basicInformation: {
    ...{ vendorName, vendorId: 0xfff1, nodeLabel: "", productName: name, productId: 0x8000 },
    ...{ serialNumber: discriminator, uniqueId: discriminator },
  },
});
const white = {
  ...{ colorTempPhysicalMinMireds: 153, colorTempPhysicalMaxMireds: 454, coupleColorTempToLevelMinMireds: 153 },
  ...{ startUpColorTemperatureMireds: 300, colorTemperatureMireds: 300, colorMode: 2, enhancedColorMode: 2 },
};
const lit = { colorControl: white, levelControl: { currentLevel: 254 } };
const ranges = (rangeMax) => [{ rangeMin: 0, rangeMax, percentMax: 100 }];
/** What a plug that measures draws while it is on and while it is off, in milliwatts. */
const [DRAWS, RESTS] = [1_850_000, 400];
const metering = {
  electricalPowerMeasurement: {
    ...{ powerMode: 2, numberOfMeasurementTypes: 1, activePower: RESTS },
    accuracy: [{ measurementType: 5, measured: true, minMeasuredValue: 0, maxMeasuredValue: 3_680_000, accuracyRanges: ranges(3_680_000) }],
  },
  electricalEnergyMeasurement: {
    accuracy: { measurementType: 14, measured: true, minMeasuredValue: 0, maxMeasuredValue: 1e12, accuracyRanges: ranges(1e12) },
    cumulativeEnergyImported: { energy: 0 },
  },
};
const kinds = {
  color: [ExtendedColorLightDevice, lit],
  white: [ColorTemperatureLightDevice, lit],
  plug: [OnOffPlugInUnitDevice, {}],
  meter: [
    ElectricalSensorEndpoint.with(
      PowerTopologyServer.with("NodeTopology"),
      ElectricalPowerMeasurementServer.with("AlternatingCurrent"),
      ElectricalEnergyMeasurementServer.with("ImportedEnergy", "CumulativeEnergy"),
    ),
    metering,
  ],
  warmth: [TemperatureSensorDevice, { temperatureMeasurement: { measuredValue: 2150 } }],
  door: [ContactSensorDevice, { booleanState: { stateValue: true } }],
};
const made = {};
for (const [at, one] of what.split(",").entries()) {
  const [device, state] = kinds[one];
  made[one] = await node.add(device, { id: `${one}${String(at)}`, ...state });
}
// A plug with a meter beside it draws once it is on.
if (made.meter !== undefined)
  made.plug?.events.onOff.onOff$Changed.on(
    (isOn) => void made.meter.set({ electricalPowerMeasurement: { activePower: isOn ? DRAWS : RESTS } }),
  );
await node.start();
console.log(JSON.stringify({ code: node.state.commissioning.pairingCodes.manualPairingCode }));
// A line opens the door, as somebody would.
process.stdin.on("data", () => void made.door?.set({ booleanState: { stateValue: false } }));
process.on("SIGTERM", () => void node.close().then(() => process.exit(0)));

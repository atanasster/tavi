import type { ThingProvider } from "@tavi/contracts";
import { THING_PROVIDER_KEEPS, waitFor } from "@tavi/test-support";
import { type HeldHome, scriptedHomeAssistant } from "@tavi/test-support/home-assistant";
import { describe, expect, it } from "vitest";

import {
  createHomeAssistantProvider,
  homeAssistantSocketUrl,
  homeAssistantThings,
  REFUSED_RETRY_MS,
  type HomeAssistantProviderOptions,
} from "../src/index.js";
import { factOf, valueOf } from "../src/home-assistant-model.js";
import { listenTo, servers, stopAtFirstWait } from "./support.js";

const NOW = "2026-12-31T12:00:00.000Z";
const LAMP = { supported_color_modes: ["color_temp", "hs"], min_color_temp_kelvin: 2_000, max_color_temp_kelvin: 6_500 };
const PLUG = "4f1c4f1c4f1c4f1c4f1c4f1c4f1c4f1c";

/** A lamp and a dimmer in rooms, a plug with its meter, a sensor of the hall, and what is none of the home's. */
const holds = (): HeldHome => ({
  areas: [
    { area_id: "living", name: "Living room" },
    { area_id: "hall", name: "Hall" },
  ],
  devices: [
    { id: "d-lamp", name: "Hue lamp", name_by_user: "Reading lamp", manufacturer: "Signify", area_id: "living" },
    { id: PLUG, name: "Plug S", manufacturer: "Shelly", model: "Plug S", area_id: "hall" },
    { id: "d-hall", name: "Hall multisensor", manufacturer: "Aqara", area_id: "hall" },
    { id: "d-weather", name: "Forecast", entry_type: "service" },
  ],
  entities: [
    { id: "e-lamp", entity_id: "light.reading", device_id: "d-lamp" },
    { id: "e-dimmer", entity_id: "light.hall", area_id: "hall" },
    { id: "e-plug", entity_id: "switch.plug", device_id: PLUG },
    { id: "e-watts", entity_id: "sensor.plug_power", device_id: PLUG },
    { id: "e-today", entity_id: "sensor.plug_energy_today", device_id: PLUG },
    { id: "e-total", entity_id: "sensor.plug_energy_total_ever", device_id: PLUG },
    { id: "e-led", entity_id: "switch.plug_led", device_id: PLUG, entity_category: "config" },
    { id: "e-warm", entity_id: "sensor.hall_temperature", device_id: "d-hall" },
    { id: "e-moves", entity_id: "binary_sensor.hall_motion", device_id: "d-hall" },
    { id: "e-battery", entity_id: "sensor.hall_battery", device_id: "d-hall", entity_category: "diagnostic" },
    { id: "e-forecast", entity_id: "sensor.forecast", device_id: "d-weather" },
    { id: "e-hidden", entity_id: "light.hidden", hidden_by: "user" },
    { id: "e-group", entity_id: "light.all" },
  ],
  states: {
    "light.reading": {
      state: "on",
      attributes: { ...LAMP, brightness: 255, color_mode: "color_temp", color_temp_kelvin: 2_700, hs_color: [28, 65] },
    },
    "light.hall": { state: "on", attributes: { supported_color_modes: ["brightness"], brightness: 128, friendly_name: "Hall light" } },
    "switch.plug": { state: "on", attributes: {} },
    "sensor.plug_power": { state: "1.25", attributes: { device_class: "power", unit_of_measurement: "kW", state_class: "measurement" } },
    "sensor.plug_energy_today": {
      state: "0.4",
      attributes: { device_class: "energy", unit_of_measurement: "kWh", state_class: "total_increasing" },
    },
    "sensor.plug_energy_total_ever": {
      state: "12.5",
      attributes: { device_class: "energy", unit_of_measurement: "kWh", state_class: "total_increasing" },
    },
    "switch.plug_led": { state: "on", attributes: {} },
    "sensor.hall_temperature": {
      state: "71.6",
      attributes: { device_class: "temperature", unit_of_measurement: "°F" },
      last_reported: "2026-12-31T11:59:00.000Z",
      last_changed: "2026-12-31T11:00:00.000Z",
    },
    "binary_sensor.hall_motion": { state: "off", attributes: { device_class: "motion" } },
    "sensor.hall_battery": { state: "80", attributes: { device_class: "battery" } },
    "sensor.forecast": { state: "3", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
    "light.hidden": { state: "on", attributes: {} },
    "light.all": { state: "on", attributes: { entity_id: ["light.reading", "light.hall"] } },
    "sun.sun": { state: "above_horizon", attributes: {} },
  },
});
const thingsOf = ({ areas, devices, entities, states }: HeldHome) =>
  homeAssistantThings({ areas, devices, entities }, new Map(Object.entries(states)), (local) => `ha:home/${local}`).map(
    ({ description }) => description,
  );

async function scripted(its: HeldHome, isLetIn?: (token: string) => boolean) {
  const home = await scriptedHomeAssistant(its, { now: () => Date.parse(NOW), ...(isLetIn === undefined ? {} : { isLetIn }) });
  servers.push(home);
  return home;
}
const providerAt = (url: string, more: Partial<HomeAssistantProviderOptions> = {}): ThingProvider =>
  createHomeAssistantProvider({
    ...{ server: "home", url, token: async () => "good", now: () => new Date(NOW), settlesMs: 5 },
    sleep: async () => undefined,
    ...more,
  });

describe("what a Home Assistant holds, as things", () => {
  it("makes one of each light and plug with its meter, and one of what else a device senses", () => {
    expect(thingsOf(holds())).toEqual([
      {
        ...{ id: "ha:home/e-lamp", kind: "light", title: "Reading lamp", maker: "Signify", area: "Living room", there: true },
        has: [
          { part: "e-lamp", trait: "onOff" },
          { part: "e-lamp", trait: "level" },
          { part: "e-lamp", trait: "colorTemp", mireds: [154, 500] },
          { part: "e-lamp", trait: "color" },
        ],
      },
      {
        ...{ id: "ha:home/e-dimmer", kind: "light", title: "Hall light", area: "Hall", there: true },
        has: [
          { part: "e-dimmer", trait: "onOff" },
          { part: "e-dimmer", trait: "level" },
        ],
      },
      {
        ...{ id: "ha:home/e-plug", kind: "plug", title: "Plug S", maker: "Shelly", area: "Hall", there: true },
        has: [
          { part: "e-plug", trait: "onOff" },
          { part: "e-watts", trait: "power" },
          // Of all that was ever drawn, and not of today.
          { part: "e-total", trait: "energy" },
        ],
      },
      {
        ...{ id: "ha:home/d-hall", kind: "sensor", title: "Hall multisensor", maker: "Aqara", area: "Hall", there: true },
        ...{ has: [], battery: "e-battery" },
        reads: [
          { part: "e-warm", is: "temperature" },
          { part: "e-moves", is: "presence" },
        ],
      },
    ]);
  });

  it("a socket that is a device of its own stands where its power strip does, unless somebody said otherwise", () => {
    const said = thingsOf({
      areas: [
        { area_id: "hall", name: "Hall" },
        { area_id: "attic", name: "Attic" },
      ],
      devices: [
        { id: "strip", name: "Strip", area_id: "hall" },
        { id: "one", name: "Socket one", parent_device_id: "strip" },
        { id: "two", name: "Socket two", parent_device_id: "strip", area_id: "attic" },
      ],
      entities: ["one", "two"].map((id) => ({ id: `e-${id}`, entity_id: `switch.${id}`, device_id: id })),
      states: { "switch.one": { state: "on", attributes: {} }, "switch.two": { state: "on", attributes: {} } },
    });
    expect(said.map(({ title, kind, area }) => [title, kind, area])).toEqual([
      ["Socket one", "plug", "Hall"],
      ["Socket two", "plug", "Attic"],
    ]);
  });

  it("gives each outlet of a strip its own meter, and leaves what is of the whole strip to one more", () => {
    const strip = { id: "d-strip", name: "Strip", manufacturer: "Aeotec" };
    const power = { state: "5", attributes: { device_class: "power", unit_of_measurement: "W" } };
    const said = thingsOf({
      areas: [],
      devices: [strip],
      entities: ["switch.strip_1", "switch.strip_2", "sensor.strip_1_power", "sensor.strip_2_power", "sensor.strip_power"].map(
        (entity_id, at) => ({ id: `e${String(at)}`, entity_id, device_id: strip.id, name: entity_id.slice(7) }),
      ),
      states: {
        "switch.strip_1": { state: "on", attributes: { device_class: "outlet" } },
        "switch.strip_2": { state: "unavailable", attributes: { device_class: "outlet" } },
        ...{ "sensor.strip_1_power": power, "sensor.strip_2_power": power, "sensor.strip_power": power },
      },
    });
    expect(said.map(({ id, kind, there, has }) => [id, kind, there, has.map(({ part }) => part)])).toEqual([
      ["ha:home/e0", "plug", true, ["e0", "e2"]],
      ["ha:home/e1", "plug", false, ["e1", "e3"]],
      ["ha:home/d-strip", "meter", true, ["e4"]],
    ]);
  });

  it("takes one that is in no list, and none that Tavi has no use for", () => {
    const nothing = { areas: [], devices: [], entities: [] };
    expect(
      thingsOf({
        ...nothing,
        states: {
          "light.porch": { state: "off", attributes: { supported_color_modes: ["onoff"], friendly_name: "Porch" } },
          "sensor.power_factor": { state: "1", attributes: { device_class: "power", unit_of_measurement: "BTU/h" } },
          "sensor.hourly": { state: "1", attributes: { device_class: "energy", unit_of_measurement: "kWh", state_class: "measurement" } },
          "sensor.phone_battery": { state: "44", attributes: { device_class: "battery" } },
          "binary_sensor.x": { state: "on", attributes: { device_class: "constructor" } },
        },
      }),
    ).toEqual([{ id: "ha:home/light-porch", kind: "light", title: "Porch", has: [{ part: "light.porch", trait: "onOff" }], there: true }]);
  });

  it("reads how each is in the standard's numbers, a light in white as one with no colour, and nothing that is not known", () => {
    const on = (attributes: Record<string, unknown>) => ({ state: "on", attributes });
    expect(valueOf("level", on({ brightness: 255 }))).toBe(254);
    expect(valueOf("level", on({ brightness: 1 }))).toBe(1);
    expect(valueOf("level", { state: "off", attributes: { brightness: null } })).toBeUndefined();
    expect(valueOf("colorTemp", on({ color_temp_kelvin: 2_700 }))).toBe(370);
    expect(valueOf("color", on({ color_mode: "color_temp", hs_color: [28, 65] }))).toEqual({ hue: 0, saturation: 0 });
    expect(valueOf("color", on({ color_mode: "hs", hs_color: [360, 100] }))).toEqual({ hue: 254, saturation: 254 });
    expect(valueOf("onOff", { state: "unknown", attributes: {} })).toBeUndefined();
    expect(valueOf("power", { state: "1.25", attributes: { unit_of_measurement: "kW" } })).toBe(1_250_000);
    expect(valueOf("energy", { state: "unknown", attributes: { unit_of_measurement: "kWh" } })).toBeUndefined();
  });

  it("says how a sensor is now, an alarm that is over among it", () => {
    const fact = (entity: string, state: string, device_class: string, unit_of_measurement?: string) =>
      factOf(entity, { state, attributes: { device_class, unit_of_measurement } });
    expect(fact("binary_sensor.sink", "off", "moisture")).toEqual({ is: "water", on: false });
    expect(fact("binary_sensor.hall", "on", "smoke")).toEqual({ is: "smoke", on: true });
    expect(fact("binary_sensor.window", "on", "window")).toEqual({ is: "contact", open: true });
    expect(fact("binary_sensor.hall", "off", "motion")).toEqual({ is: "presence", there: false });
    expect(fact("sensor.office", "71.6", "temperature", "°F")).toEqual({ is: "temperature", value: 22 });
    expect(fact("sensor.office", "300", "illuminance", "lx")).toEqual({ is: "of:illuminanceLux", value: 300 });
    expect(fact("sensor.sink_battery", "8", "battery")).toEqual({ is: "battery", pct: 8 });
    const air = { is: "of:pressureHpa", value: 1013.2 };
    expect(fact("sensor.office", "1013.2", "pressure", "hPa")).toEqual(air);
    expect(fact("sensor.office", "101.32", "atmospheric_pressure", "kPa")).toEqual(air);
    expect(fact("sensor.office", "29.92", "pressure", "inHg")).toEqual(air);
    // Somebody's blood, a chimney's draught, a boiler's water, and a unit that nobody knows.
    expect(fact("sensor.cuff", "120", "pressure", "mmHg")).toBeUndefined();
    expect(fact("sensor.chimney", "0.4", "pressure", "mbar")).toBeUndefined();
    expect(fact("sensor.boiler", "1.6", "pressure", "bar")).toBeUndefined();
    expect(fact("sensor.office", "3", "atmospheric_pressure", "furlongs")).toBeUndefined();
    for (const [entity, state, its] of [
      ["binary_sensor.sink", "unavailable", "moisture"],
      ["sensor.sink_battery", "unknown", "battery"],
      ["sensor.sink_battery", "101", "battery"],
      ["binary_sensor.x", "on", "constructor"],
    ] as const)
      expect(fact(entity, state, its)).toBeUndefined();
  });

  it("finds the WebSocket under the address's path", () => {
    expect(homeAssistantSocketUrl("http://homeassistant.local:8123")).toBe("ws://homeassistant.local:8123/api/websocket");
    expect(homeAssistantSocketUrl("https://home.example/ha/")).toBe("wss://home.example/ha/api/websocket");
  });
});

describe("the way in by Home Assistant", () => {
  for (const { name, holds: keeps } of THING_PROVIDER_KEEPS)
    it(name, async () => {
      const ha = await scripted(holds());
      const entity: Record<string, string> = { "ha:home/e-lamp": "light.reading", "ha:home/e-dimmer": "light.hall" };
      await keeps({ provider: providerAt(ha.url), unplugs: (id) => ha.changes(entity[id] ?? "switch.plug", "unavailable") });
    });

  it("hears of the entities it has a use for and of no other, with how long ago each sensor was heard", async () => {
    const ha = await scripted(holds());
    const { things, senses, values, controller, running } = listenTo(providerAt(ha.url));
    await waitFor(() => ha.asked.some(({ type }) => type === "subscribe_entities") && senses.length > 2);
    expect([...things.keys()]).toEqual(["ha:home/e-lamp", "ha:home/e-dimmer", "ha:home/e-plug", "ha:home/d-hall"]);
    expect(ha.asked.find(({ type }) => type === "subscribe_entities")?.["entity_ids"]).toEqual([
      ...["binary_sensor.hall_motion", "light.hall", "light.reading", "sensor.hall_battery", "sensor.hall_temperature"],
      ...["sensor.plug_energy_total_ever", "sensor.plug_power", "switch.plug"],
    ]);
    expect(senses).toContainEqual(["ha:home/d-hall e-warm", { is: "temperature", value: 22 }, 60_000, 3_600_000]);
    expect(values.get("ha:home/e-plug e-watts power")).toBe(1_250_000);
    controller.abort();
    await running;
  });

  it("says that a part does not know how it is, a press as it comes, and a bell as a bell", async () => {
    const its = holds();
    its.entities.push(
      { id: "e-bell", entity_id: "event.bell", device_id: "d-hall" },
      { id: "e-button", entity_id: "event.button", device_id: "d-hall" },
    );
    its.states["event.bell"] = { state: "unknown", attributes: { device_class: "doorbell" } };
    its.states["event.button"] = { state: "2026-12-30T08:00:00.000Z", attributes: { device_class: "button" } };
    const ha = await scripted(its);
    const { heard, controller, running } = listenTo(providerAt(ha.url));
    await waitFor(() => ha.asked.some(({ type }) => type === "subscribe_entities"));
    ha.changes("sensor.hall_temperature", "unknown");
    ha.changes("event.button", NOW);
    // What it says once it can be reached again is when it was pressed last, and no press now.
    ha.changes("event.button", "unavailable");
    ha.changes("event.button", NOW);
    ha.changes("event.bell", "2026-12-31T11:00:00.000Z");
    ha.changes("event.bell", NOW);
    await waitFor(() => heard.includes("rang ha:home/d-hall e-bell"));
    expect(heard.filter((one) => /^(?:unsure|pressed|rang)/u.test(one))).toEqual([
      "unsure ha:home/d-hall e-warm",
      "pressed ha:home/d-hall e-button",
      "rang ha:home/d-hall e-bell",
    ]);
    controller.abort();
    await running;
  });

  it("tells all of one kind at once, in Home Assistant's words, and says what it cannot do", async () => {
    const ha = await scripted(holds());
    const provider = providerAt(ha.url);
    const { values, controller, running } = listenTo(provider);
    await waitFor(() => values.has("ha:home/e-plug e-total energy") && ha.asked.some(({ type }) => type === "subscribe_entities"));
    const [lamp, dimmer] = [
      { id: "ha:home/e-lamp", part: "e-lamp" },
      { id: "ha:home/e-dimmer", part: "e-dimmer" },
    ];
    await provider.set([lamp, dimmer, { id: "ha:home/e-plug", part: "e-plug" }], "onOff", false);
    await provider.set([lamp, dimmer], "level", 127);
    await provider.set([lamp], "colorTemp", 250);
    await provider.set([lamp], "color", { hue: 127, saturation: 254 });
    expect(ha.calls().map(({ domain, service, service_data, target }) => [domain, service, service_data, target])).toEqual([
      ["light", "turn_off", {}, { entity_id: ["light.reading", "light.hall"] }],
      ["switch", "turn_off", {}, { entity_id: ["switch.plug"] }],
      ["light", "turn_on", { brightness: 128 }, { entity_id: ["light.reading", "light.hall"] }],
      ["light", "turn_on", { color_temp_kelvin: 4_000 }, { entity_id: ["light.reading"] }],
      ["light", "turn_on", { hs_color: [180, 100] }, { entity_id: ["light.reading"] }],
    ]);
    expect(await provider.set([dimmer], "color", { hue: 1, saturation: 1 })).toEqual([{ ...dimmer, refused: "cannot" }]);
    ha.changes("light.hall", "unavailable");
    ha.refuses.set("call_service", "home_assistant_error");
    expect(await provider.set([lamp], "onOff", true)).toEqual([{ ...lamp, refused: "failed" }]);
    expect(await provider.set([dimmer], "onOff", true)).toEqual([{ ...dimmer, refused: "notThere" }]);
    ha.refuses.set("call_service", "not_found");
    expect(await provider.set([lamp], "onOff", true)).toEqual([{ ...lamp, refused: "gone" }]);
    controller.abort();
    await running;
    expect(await provider.set([lamp], "onOff", true)).toEqual([{ ...lamp, refused: "down" }]);
  });

  it("is not sure of a meter that no longer knows while its plug is there", async () => {
    const ha = await scripted(holds());
    const { values, heard, controller, running } = listenTo(providerAt(ha.url));
    await waitFor(() => values.has("ha:home/e-plug e-total energy"));
    const meter = [...values.keys()].find((one) => one.startsWith("ha:home/e-plug ") && one.endsWith(" power"))?.split(" ")[1] ?? "";
    ha.changes("sensor.plug_power", "unavailable");
    await waitFor(() => heard.includes(`unsure ha:home/e-plug ${meter}`));
    expect(heard).not.toContain("away ha:home/e-plug");
    controller.abort();
    await running;
  });

  it("takes what is not answered at once for sent, and what the connection was lost with for not", async () => {
    const ha = await scripted(holds());
    const provider = providerAt(ha.url);
    const { values, heard, controller, running } = listenTo(provider);
    const lamp = { id: "ha:home/e-lamp", part: "e-lamp" };
    await waitFor(() => values.has("ha:home/e-plug e-total energy") && ha.asked.some(({ type }) => type === "subscribe_entities"));
    // A service that waits for a slow bulb answers only once that did.
    ha.holds.add("call_service");
    expect(await provider.set([lamp], "onOff", true)).toEqual([lamp]);
    const lost = provider.set([lamp], "onOff", false);
    await waitFor(() => ha.calls().length === 2);
    ha.drops();
    expect(await lost).toEqual([{ ...lamp, refused: "down" }]);
    await waitFor(() => heard.some((one) => one.startsWith("down")));
    controller.abort();
    await running;
  });

  it("flashes a light that can", async () => {
    const its = holds();
    its.states["light.hall"] = { state: "off", attributes: { supported_color_modes: ["onoff"], supported_features: 40 } };
    const ha = await scripted(its);
    const provider = providerAt(ha.url);
    const { things, controller, running } = listenTo(provider);
    await waitFor(() => things.size === 4 && ha.asked.some(({ type }) => type === "subscribe_entities"));
    expect(await provider.blink("ha:home/e-dimmer")).toBe(true);
    expect(await provider.blink("ha:home/e-lamp")).toBe(false);
    expect(ha.calls().map(({ service_data }) => service_data)).toEqual([{ flash: "long" }]);
    controller.abort();
    await running;
  });

  it("reads its lists again once something of them changed, and hears of what is new", async () => {
    const its = holds();
    const ha = await scripted(its);
    const { things, heard, values, controller, running } = listenTo(providerAt(ha.url));
    await waitFor(() => ha.asked.filter(({ type }) => type === "subscribe_events").length === 3);
    its.entities = [...its.entities.filter(({ id }) => id !== "e-dimmer"), { id: "e-new", entity_id: "light.new", area_id: "hall" }];
    delete its.states["light.hall"];
    its.states["light.new"] = { state: "on", attributes: { supported_color_modes: ["onoff"] } };
    ha.listed("entity_registry_updated");
    await waitFor(() => values.has("ha:home/e-new e-new onOff"));
    expect(things.get("ha:home/e-new")?.area).toBe("Hall");
    expect(heard).toContain("gone ha:home/e-dimmer");
    await waitFor(() => ha.asked.filter(({ type }) => type === "subscribe_entities").length === 2);
    expect(ha.asked.some(({ type }) => type === "unsubscribe_events")).toBe(true);
    controller.abort();
    await running;
  });

  it("comes back after a lost connection with what is so by then, and tells no thing twice", async () => {
    const its = holds();
    const ha = await scripted(its);
    const { heard, values, controller, running } = listenTo(providerAt(ha.url));
    await waitFor(() => values.get("ha:home/e-plug e-plug onOff") === true && ha.asked.some(({ type }) => type === "subscribe_entities"));
    its.states["switch.plug"] = { state: "off", attributes: {} };
    ha.drops();
    await waitFor(() => values.get("ha:home/e-plug e-plug onOff") === false);
    expect(heard.filter((one) => one.startsWith("down") || one === "back")).toEqual([
      "back",
      expect.stringMatching(/^down the connection (?:closed|failed)$/u),
      "back",
    ]);
    expect(heard.filter((one) => one === "thing ha:home/e-plug")).toHaveLength(1);
    controller.abort();
    await running;
  });

  it("asks for another key once one opens nothing, and waits long only where that is refused too", async () => {
    const ha = await scripted(holds(), (token) => token === "fresh");
    const asked: (string | undefined)[] = [];
    const { things, controller, running } = listenTo(
      providerAt(ha.url, {
        token: async (refused) => {
          asked.push(refused);
          return refused === undefined ? "stale" : "fresh";
        },
      }),
    );
    await waitFor(() => things.size === 4);
    expect(asked).toEqual([undefined, "stale"]);
    controller.abort();
    await running;

    const closed = await scripted(holds(), () => false);
    const waits: number[] = [];
    const listened: { controller?: AbortController } = {};
    const shut = listenTo(
      providerAt(closed.url, {
        sleep: async (ms) => {
          waits.push(ms);
          if (waits.length === 2) listened.controller?.abort();
        },
      }),
    );
    listened.controller = shut.controller;
    await shut.running;
    expect(waits).toEqual([1_000, REFUSED_RETRY_MS]);
  });

  it("opens nothing where nobody signed in, and says why it cannot tell", async () => {
    const ha = await scripted(holds());
    for (const [token, down, wait] of [
      [async () => undefined, "down nobody is signed in to Home Assistant", REFUSED_RETRY_MS],
      [async () => Promise.reject(new Error("no answer")), "down no answer", 1_000],
    ] as const) {
      const { waits, sleep, stopsWith } = stopAtFirstWait();
      const { heard, controller, running } = listenTo(providerAt(ha.url, { token, sleep }));
      stopsWith(controller);
      await running;
      expect([heard, waits]).toEqual([[down], [wait]]);
    }
    expect(ha.asked).toEqual([]);
  });

  it("ends a connection that does not say what there is, and one that says too much", async () => {
    const ha = await scripted(holds());
    ha.refuses.set("get_states", "unauthorized");
    const { waits, sleep, stopsWith } = stopAtFirstWait();
    const { heard, controller, running } = listenTo(providerAt(ha.url, { sleep }));
    stopsWith(controller);
    await running;
    expect([heard, waits]).toEqual([["down unauthorized"], [1_000]]);
  });

  it("asks again every few minutes when each was heard, and ends one that hangs", async () => {
    const its = holds();
    const ha = await scripted(its);
    const ticks: [number, () => void][] = [];
    const { senses, controller, running } = listenTo(
      providerAt(ha.url, {
        every: (tick, ms) => {
          ticks.push([ms, tick]);
          return () => undefined;
        },
      }),
    );
    await waitFor(() => ticks.length === 2);
    const warm = its.states["sensor.hall_temperature"];
    if (warm !== undefined) its.states["sensor.hall_temperature"] = { ...warm, last_reported: NOW };
    senses.length = 0;
    ticks.find(([ms]) => ms === 300_000)?.[1]();
    await waitFor(() => senses.some(([of, , age]) => of === "ha:home/d-hall e-warm" && age === 0));
    ticks.find(([ms]) => ms === 60_000)?.[1]();
    await waitFor(() => ha.asked.some(({ type }) => type === "ping"));
    controller.abort();
    await running;
  });
});

import type { ThingsList } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { type HeldEntity, scriptedHomeAssistant } from "@tavi/test-support/home-assistant";
import { afterAll, expect } from "vitest";

import { showFolderAs, walkGuide } from "../support/walk.js";

const STAND_IN =
  "Home Assistant is the walk's stand-in on 127.0.0.1, which signs in whoever opens its page; a real one is scripts/mcp-homeassistant-live.sh's";

const now = new Date().toISOString();
const is = (state: string, attributes: Record<string, unknown> = {}): HeldEntity => ({
  ...{ state, attributes, last_reported: now, last_changed: now },
});
const [KITCHEN, LIVING] = ["kitchen", "living_room"];
/** Two rooms with their lights, a heater that measures, a door, and a lamp that somebody put in no room. */
const ha = await scriptedHomeAssistant({
  areas: [
    { area_id: KITCHEN, name: "Kitchen" },
    { area_id: LIVING, name: "Living room" },
  ],
  devices: [
    { id: "worktop", name: "Worktop light", manufacturer: "IKEA", area_id: KITCHEN },
    { id: "ceiling", name: "Ceiling light", manufacturer: "Signify", area_id: LIVING },
    { id: "heater", name: "Heater plug", manufacturer: "Shelly", area_id: LIVING },
    { id: "door", name: "Balcony door", manufacturer: "Aqara", area_id: LIVING },
    { id: "spare", name: "Bulb 0x17", manufacturer: "IKEA" },
  ],
  entities: [
    { id: "e-worktop", entity_id: "light.worktop", device_id: "worktop" },
    { id: "e-ceiling", entity_id: "light.ceiling", device_id: "ceiling" },
    { id: "e-heater", entity_id: "switch.heater_plug", device_id: "heater" },
    { id: "e-watts", entity_id: "sensor.heater_plug_power", device_id: "heater" },
    { id: "e-door", entity_id: "binary_sensor.balcony_door", device_id: "door" },
    { id: "e-spare", entity_id: "light.bulb_0x17", device_id: "spare" },
  ],
  states: {
    "light.worktop": is("on", { supported_color_modes: ["brightness"], brightness: 180 }),
    "light.ceiling": is("off", { supported_color_modes: ["brightness"] }),
    "switch.heater_plug": is("off", { device_class: "outlet" }),
    "sensor.heater_plug_power": is("0.4", { device_class: "power", unit_of_measurement: "W", state_class: "measurement" }),
    "binary_sensor.balcony_door": is("off", { device_class: "door" }),
    "light.bulb_0x17": is("off", { supported_color_modes: ["onoff"] }),
  },
});
afterAll(async () => await ha.close());
showFolderAs(ha.url, "http://homeassistant.local:8123");

walkGuide("run-and-maintain/connect-home-assistant", {
  configured: true,
  steps: {
    "say-where-it-is": async (walk) => {
      const page = await walk.open("/settings/hardware");
      await page.getByRole("button", { name: "Add a light or plug" }).click();
      const dialog = page.getByRole("dialog");
      // The computer that walks may have nothing that speaks to lights: Home Assistant needs none of it.
      await dialog.getByRole("button", { name: /Home Assistant/ }).click();
      await dialog.getByRole("textbox", { name: "Its address" }).fill(ha.url);
      await walk.shot();
      walk.unwalked(STAND_IN);
    },
    "sign-in-to-it": async (walk) => {
      const page = await walk.page();
      const opened = page.context().waitForEvent("page");
      await page.getByRole("button", { name: "Sign in to Home Assistant" }).click();
      const its = await opened;
      await page.getByText("Sign in on the page of Home Assistant").waitFor();
      await walk.shot();
      const link = await page.getByRole("link", { name: "Open its page" }).getAttribute("href");
      await its.goto(ha.signIn(String(link)));
      await its.getByText("Home Assistant lets Tavi in.").waitFor();
      await its.close();
    },
    "check-the-list": async (walk) => {
      const page = await walk.page();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Check the list" }).waitFor();
      expect(await dialog.getByRole("checkbox", { name: /Worktop light/ }).isChecked()).toBe(true);
      expect(await dialog.getByRole("checkbox", { name: /Bulb 0x17/ }).isChecked()).toBe(false);
      await page.setViewportSize({ width: 1280, height: 1000 });
      await walk.shot();
      await dialog.getByRole("button", { name: "Bring 4 things" }).click();
    },
    "say-what-is-plugged-in": async (walk) => {
      const page = await walk.page();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "What is plugged in?" }).waitFor();
      await dialog.getByRole("combobox").first().click();
      await page.getByRole("option", { name: "A heater" }).click();
      await dialog.getByRole("combobox").nth(1).click();
      await page.getByRole("option", { name: "For a year" }).click();
      await walk.shot();
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog.getByRole("button", { name: "Done" }).click();
    },
    "switch-something": async (walk) => {
      const page = await walk.page();
      await page.getByRole("switch", { name: /Ceiling light/ }).click();
      await waitFor(() => ha.calls().length > 0);
      expect(ha.calls()[0]).toMatchObject({ domain: "light", service: "turn_on" });
      await page.getByText("Ceiling light").first().scrollIntoViewIfNeeded();
      await walk.shot();
      const { things, homeAssistant } = walk.taviJson<ThingsList>("home", "list");
      expect(homeAssistant).toEqual({ url: ha.url, how: "there" });
      expect(things.find(({ name }) => name === "Heater plug")).toMatchObject({ holds: "heater", remember: "year", room: "Living room" });
      expect(things.find(({ name }) => name === "Balcony door")).toMatchObject({ kind: "sensor", room: "Living room" });
      expect(things.filter(({ isNew }) => isNew === true)).toHaveLength(1);
      walk.unwalked("saying it in a chat or to a device: what is understood is held by the server's own tests, with no model to pay");
    },
  },
});

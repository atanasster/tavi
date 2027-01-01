import type { ThingsList } from "@tavi/contracts";
import { expect } from "vitest";

import { pretendThing, serveThings } from "../support/home.js";
import { send } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

let code = "";

walkGuide("get-started/add-your-lights", {
  configured: true,
  steps: {
    "ask-whether-this-computer-can": async (walk) => {
      await serveThings(walk.dataDir);
      // Its ceiling light is in the kitchen since before: a room with several has a switch for all of them.
      const [ceiling, worktop] = await Promise.all([pretendThing(1, "Ceiling bulb", "white"), pretendThing(2, "Smart bulb", "color")]);
      code = worktop;
      const screen = await walk.terminal({ title: "tavi home check", args: ["home", "check"], cols: 110 });
      expect(screen.join("\n")).toMatch(/can (?:bring|add)/iu);
      walk.tavi("home", "add", ceiling);
      const [{ id } = { id: "" }] = walk.taviJson<ThingsList>("home", "list").things;
      walk.tavi("home", "place", id, "--room", "Kitchen", "--name", "ceiling light");
      walk.unwalked("tavi plugins install matter: the walk's Tavi is a checkout, which has the add-on");
    },
    "say-which-app-has-it": async (walk) => {
      const page = await walk.open("/settings/hardware");
      await page.getByRole("button", { name: "Add a light or plug" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /No, it already works in another app/ }).click();
      await dialog.getByRole("button", { name: /Govee/ }).click();
      await dialog.getByText("Copy the code of 11 digits").waitFor();
      await walk.shot();
      walk.unwalked("a real light in a real app: the lights are this walk's own, which speak the same Matter with nothing behind them");
    },
    "type-its-code": async (walk) => {
      const page = await walk.page();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "I have the code" }).click();
      await dialog.getByRole("textbox", { name: "Its code" }).fill(code);
      await walk.shot();
      await dialog.getByRole("button", { name: "Add it", exact: true }).click();
    },
    "see-which-one-it-is": async (walk) => {
      const page = await walk.page();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Is this the one?" }).waitFor({ timeout: 120_000 });
      await dialog.getByText("It is blinking now.").waitFor();
      await walk.shot();
      await dialog.getByRole("button", { name: "Yes, this one" }).click();
    },
    "say-where-it-is": async (walk) => {
      const page = await walk.page();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "Room" }).fill("Kitchen");
      await dialog.getByRole("textbox", { name: "Name" }).fill("worktop light");
      await walk.shot();
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog.getByRole("heading", { name: "It is yours" }).waitFor();
      await dialog.getByRole("button", { name: "Done" }).click();
    },
    "switch-it": async (walk) => {
      const page = await walk.page();
      await page.setViewportSize({ width: 1280, height: 920 });
      const row = page.getByRole("switch", { name: "worktop light" });
      const wasOn = (await row.getAttribute("aria-checked")) === "true";
      await row.click();
      const isOn = () =>
        walk
          .taviJson<ThingsList>("home", "list")
          .things.find(({ name }) => name === "worktop light")
          ?.has.find(({ trait }) => trait === "onOff")?.value;
      await expect.poll(isOn, { timeout: 15_000 }).toBe(!wasOn);
      await row.scrollIntoViewIfNeeded();
      await walk.shot();
      walk.tavi("home", "off", "--room", "Kitchen");
      await page.setViewportSize({ width: 1280, height: 800 });
    },
    "say-it-in-words": async (walk) => {
      const page = await walk.open("/");
      await send(page, "turn on the kitchen lights");
      const { things } = walk.taviJson<ThingsList>("home", "list");
      for (const { has } of things) expect(has.find(({ trait }) => trait === "onOff")?.value).toBe(true);
      // What the answer switched stands under it, as it is now.
      const switches = page.locator(".shown-home").last().getByRole("switch");
      await expect.poll(async () => await switches.first().getAttribute("aria-checked"), { timeout: 15_000 }).toBe("true");
      await walk.shot();
      // Pressed there, it is done as on the page of the step before: the lights say so themselves.
      await switches.first().click();
      const someOff = () =>
        walk.taviJson<ThingsList>("home", "list").things.some(({ has }) => has.find(({ trait }) => trait === "onOff")?.value === false);
      await expect.poll(someOff, { timeout: 15_000 }).toBe(true);
      walk.unwalked("saying it aloud to a device: it needs one with a microphone");
    },
  },
});

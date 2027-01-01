import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ThingsList, ThingsPower } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { expect } from "vitest";

import { pretendThing, serveThings } from "../support/home.js";
import { stopOwner } from "../support/skills.js";
import { restartOwner, send } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

const [TEN_MINUTES_S, HOUR_S, DAY_S] = [600, 3_600, 86_400];

/**
 * The ten days that a reader waits for: a washing machine that ran for two hours of each morning, some mornings longer, written
 * where Tavi keeps what a thing uses. Its Tavi is stopped meanwhile.
 */
function tenDaysOfWashing(dataDir: string): void {
  const db = new DatabaseSync(join(dataDir, "tavi.sqlite"));
  const now = Math.floor(Date.now() / 1_000);
  const put = db.prepare(
    "INSERT OR REPLACE INTO tavi_home_stretches (series, step, at, low, mean, high, covered) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const series = db.prepare("SELECT series FROM tavi_home_series WHERE kind IN ('power', 'energy')").all() as { readonly series: number }[];
  for (const { series: one } of series)
    for (const step of [TEN_MINUTES_S, HOUR_S])
      for (let at = now - (now % DAY_S) - 10 * DAY_S; at + step <= now; at += step) {
        const [day, hour] = [Math.floor(at / DAY_S) % 5, (at % DAY_S) / HOUR_S];
        const mean = hour >= 7 && hour < 9 ? 380_000 + day * 45_000 : 400;
        put.run(one, step, at, 400, mean, Math.max(400, mean * 2), step);
      }
  db.close();
}

walkGuide("run-and-maintain/see-what-your-plugs-use", {
  configured: true,
  steps: {
    "have-it-remembered": async (walk) => {
      // Before you start: a washing machine that was remembered for some time, and a kettle that is not yet.
      await serveThings(walk.dataDir);
      const codes = await Promise.all([pretendThing(3, "Smart plug", "plug,meter"), pretendThing(4, "Smart plug", "plug,meter")]);
      for (const code of codes) walk.tavi("home", "add", code);
      const [washer = "", kettle = ""] = walk.taviJson<ThingsList>("home", "list").things.map(({ id }) => id);
      const place = (id: string, room: string, name: string, ...more: string[]) =>
        walk.tavi("home", "place", id, "--room", room, "--name", name, "--holds", "other", ...more);
      place(washer, "Bathroom", "washing machine", "--remember", "year");
      place(kettle, "Kitchen", "kettle");
      await stopOwner(walk.dataDir);
      tenDaysOfWashing(walk.dataDir);
      await restartOwner(walk.dataDir, []);
      const isThere = (): boolean =>
        walk
          .taviJson<ThingsList>("home", "list")
          .things.every(({ state, has }) => state === "there" && has.some(({ trait }) => trait === "power"));
      await waitFor(isThere, 60_000);
      walk.tavi("home", "on", "washing machine");

      const page = await walk.open("/settings/hardware");
      await page
        .getByRole("button", { name: /kettle/ })
        .first()
        .click();
      await page.getByRole("menuitem", { name: "Open kettle" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "Remember what it uses" }).click();
      await page.getByRole("option", { name: "For a year" }).click();
      await waitFor(() => walk.taviJson<ThingsList>("home", "list").things.find(({ name }) => name === "kettle")?.remember === "year");
      await walk.shot();
      walk.unwalked("the days that Tavi learns from: the walk writes ten of them where Tavi keeps them");
    },
    "see-it-by-room": async (walk) => {
      const page = await walk.open("/settings/hardware");
      const power = page.getByRole("region", { name: "Power" });
      await power.scrollIntoViewIfNeeded();
      await walk.shot(power);
      expect(await power.textContent()).toMatch(/usually/);
    },
    "ask-for-it": async (walk) => {
      const page = await walk.open("/");
      await send(page, "how much power is the washing machine using?");
      // Tavi's own words, in which no model answers.
      await page.getByText(/^washing machine: 1,850 watts now\.$/).waitFor();
      await walk.shot();
      walk.unwalked("what the model is asked: what it is told of the figures is held by the server's own tests, with no model to pay");
    },
    "list-it-in-a-terminal": async (walk) => {
      const screen = await walk.terminal({ title: "tavi home power", args: ["home", "power"], cols: 130 });
      expect(screen.join("\n")).toMatch(/washing machine/);
      const { things } = walk.taviJson<ThingsPower>("home", "power");
      const usualOf = (thing: string): number | undefined => things.find(({ name }) => name === thing)?.usual;
      // Known, if nothing at all just after midnight, for what has its ten days; not known yet for the kettle.
      expect(usualOf("washing machine")).toBeGreaterThanOrEqual(0);
      expect(usualOf("kettle")).toBeUndefined();
    },
    "put-it-on-a-screen": async (walk) => {
      walk.tavi("device", "add", "kitchen", "--name", "Kitchen screen");
      walk.tavi("device", "area", "kitchen", "Kitchen");
      const screen = await walk.terminal({
        ...{ title: "tavi device shows kitchen", args: ["device", "shows", "kitchen", "--kinds", "power,lights"], cols: 120 },
      });
      expect(screen.join("\n")).toMatch(/power/);
      walk.unwalked("the pages themselves: they need a board with a screen");
    },
    "be-told-of-what-is-not-as-usual": async (walk) => {
      const page = await walk.open("/center/heartbeat");
      await page.getByRole("switch", { name: "Heartbeat" }).click();
      const more = page.getByText("More", { exact: true }).last();
      await more.scrollIntoViewIfNeeded();
      await more.click();
      const source = page.getByText("Things left on, and power that is not as usual");
      await source.scrollIntoViewIfNeeded();
      await walk.shot();
    },
  },
});

import { waitFor } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { dialDoor, listens, type LinkClient } from "../../../apps/cli/test/support/link-client.js";
import { canonicalJson } from "../../../packages/contracts/src/index.js";
import { sha256Hex } from "../../../packages/node-kit/src/index.js";
import { waiting } from "../support/rooms.js";
import { hidePersonal } from "../support/user.js";
import { walkGuide } from "../support/walk.js";

const PORT = 9452;
/** What the walk's stand-in for the greenhouse's board says it is: a thermometer. */
const MANIFEST = canonicalJson({
  manifest: 1,
  device: { model: "greenhouse-thermometer", title: "Greenhouse thermometer", maker: "Example" },
  readings: [{ id: "air.temp", quantity: "temperatureC", unit: "Cel" }],
});

let board: LinkClient | undefined;
afterAll(() => board?.socket.close());

/** A board that dials the door with the code a person gave it, and tells what it is once it is asked. */
async function boardJoins(root: string, code: string): Promise<LinkClient> {
  const dialled = await dialDoor(PORT, root);
  dialled.send({ type: "hello", link: 1, client: "greenhouse", class: "W", board: "test", caps: 2, pair: code });
  dialled.send({ type: "cap", cap: "sensor", id: "air", family: "air", rateHz: 1 });
  dialled.send({ type: "cap", cap: "manifest", digest: sha256Hex(MANIFEST), bytes: Buffer.byteLength(MANIFEST) });
  await waitFor(() => dialled.messages.some(({ type }) => type === "want"));
  dialled.send({ type: "manifest", n: 0, text: MANIFEST, last: true });
  return dialled;
}

walkGuide("get-started/add-a-device", {
  configured: true,
  steps: {
    "turn-on-home-devices": async (walk) => {
      const page = await walk.open("/settings/hardware");
      await page.getByRole("button", { name: "Turn on home devices", exact: true }).waitFor();
      await walk.shot();
      walk.unwalked("a board with a label: the walk's stand-in joins with a code from the page");
      walk.unwalked("pressing it: that starts a service of the account that runs the walk, so the walk runs the same program itself");
      // At this computer alone: a walk opens nothing on the network it runs in.
      expect(walk.tavi("door", "on", "--listen", "127.0.0.1", "--port", String(PORT))).toContain("The door is on");
      waiting(walk, ["door", "serve"]);
      await waitFor(async () => await listens(PORT));
    },
    "name-the-device": async (walk) => {
      const page = await walk.open("/settings/hardware");
      await page.getByRole("button", { name: "Add a device", exact: true }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox").first().fill("Greenhouse");
      await walk.shot(dialog);
      await dialog.getByRole("button", { name: "Add it", exact: true }).click();
    },
    "let-its-board-in": async (walk) => {
      const page = await walk.page();
      await page.waitForURL(/\/settings\/hardware\/greenhouse$/);
      await page.getByRole("link", { name: /^About this device/ }).click();
      await page.getByRole("button").filter({ hasText: "Make a code…" }).click();
      const dialog = page.getByRole("dialog");
      const code = /\d{3}\s?\d{3}/;
      await dialog.getByText(code).first().waitFor();
      const digits = code.exec((await dialog.getByText(code).first().textContent()) ?? "")?.[0].replace(/\s/g, "") ?? "";
      hidePersonal(`127.0.0.1:${String(PORT)}`, "192.168.1.20:9443");
      await walk.shot(dialog);
      board = await boardJoins(walk.tavi("door", "root"), digits);
    },
    "say-yes-to-what-it-is": async (walk) => {
      const page = await walk.open("/settings/hardware");
      await page.locator('a[href="/settings/hardware/greenhouse"]').click();
      const approve = page.getByRole("button", { name: "Approve", exact: true });
      await approve.waitFor();
      await walk.shot();
      await approve.click();
      await approve.waitFor({ state: "detached" });
    },
    "see-what-it-says": async (walk) => {
      walk.unwalked("asking in a chat: this walk has no model");
      board?.send({ type: "health", uptime: 12, rssi: -61, batteryPct: 80 });
      board?.send({ type: "sensor", part: "air", ageMs: 0, reading: { type: "quantity", quantity: "temperatureC", value: 21.5 } });
      await waitFor(() => walk.tavi("device", "show", "greenhouse").includes("21.5"));
      const page = await walk.open("/settings/hardware/greenhouse");
      await page.getByText("21.5", { exact: false }).first().waitFor();
      await page.getByText("Online", { exact: false }).first().waitFor();
      await walk.shot();
    },
  },
});

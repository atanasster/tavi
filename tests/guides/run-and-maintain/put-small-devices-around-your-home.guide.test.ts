import { waitFor } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { boardAt } from "../support/device.js";
import { waiting } from "../support/rooms.js";
import { showChats } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

/** What the walk's stand-in for the kitchen's board says it is: a speaker with a thermometer, a button and a volume. */
const KITCHEN = {
  manifest: 1,
  device: { model: "kitchen-speaker", maker: "Example", firmware: "1.4.0" },
  capabilities: { speaks: { rateHz: 16_000, duplex: "half" }, inputs: [{ id: "stop", kind: "button" }] },
  readings: [{ id: "air.temp", quantity: "temperatureC", unit: "Cel" }],
  settings: [{ id: "volume", title: "Volume", type: "integer", min: 0, max: 100, unit: "%", default: 60, level: "preference" }],
};

const leaves: (() => void)[] = [];
afterAll(() => {
  for (const leave of leaves) leave();
});

walkGuide("run-and-maintain/put-small-devices-around-your-home", {
  configured: true,
  steps: {
    "name-the-places": async (walk) => {
      walk.tavi("device", "add", "kitchen", "--name", "Kitchen");
      walk.tavi("device", "add", "desk", "--name", "Desk");
      const screen = await walk.terminal({ title: "tavi device list", args: ["device", "list"], cols: 120 });
      expect(screen.join("\n")).toMatch(/kitchen[\s\S]*the owner answers[\s\S]*desk[\s\S]*the owner answers/);
    },
    "let-a-board-in": async (walk) => {
      // At this computer alone: a walk opens nothing on the network it runs in.
      expect(walk.tavi("door", "on", "--listen", "127.0.0.1", "--port", "9451")).toContain("The door is on");
      waiting(walk, ["door", "serve"]);
      await waitFor(() => !walk.tavi("door", "status").includes("Nothing listens"));
      const screen = await walk.terminal({ title: "tavi device pair kitchen", args: ["device", "pair", "kitchen"], cols: 100 });
      expect(screen.join("\n")).toMatch(/the code \d{6} lets one board into kitchen/);
      walk.unwalked("tavi device join and a board's own side of joining: they need a board on the network");
    },
    "approve-what-it-says-it-is": async (walk) => {
      const board = await boardAt(walk.dataDir, "kitchen", KITCHEN);
      leaves.push(board.leave);
      const screen = await walk.terminal({ title: "tavi device show kitchen", args: ["device", "show", "kitchen"], cols: 120, lines: 40 });
      const digest = /--digest ([0-9a-f]+)/.exec(screen.join("\n"))?.[1];
      expect(digest, screen.join("\n")).toBeDefined();
      walk.tavi("device", "approve", "kitchen", "--digest", String(digest));
      await board.measures(21.5);
      expect(walk.tavi("device", "show", "kitchen")).toContain("21.5");
    },
    "say-who-may-use-it": async (walk) => {
      walk.tavi("device", "permit", "kitchen", "--to", "admin", "--can", "read,operate");
      const screen = await walk.terminal({ title: "tavi device permit kitchen", args: ["device", "permit", "kitchen"], cols: 110 });
      expect(screen.join("\n")).toMatch(/Desk \(device:desk\): is told nothing of it/);
      walk.unwalked("asking Home how warm it is: what a chat is told of a reading is held by the server's own tests, with no model to pay");
    },
    "have-its-button-quiet-the-desk": async (walk) => {
      walk.tavi("device", "rule", "kitchen", "--when", "button:stop", "--stop", "desk");
      const screen = await walk.terminal({ title: "tavi device rule kitchen", args: ["device", "rule", "kitchen"], cols: 110 });
      expect(screen.join("\n")).toMatch(/stop[\s\S]*desk/i);
      expect(walk.tavi("device", "setting", "kitchen", "volume", "40")).toContain("40");
    },
    "see-them-all-in-the-web-ui": async (walk) => {
      const page = await walk.open("/settings/hardware");
      await page.getByText("Kitchen", { exact: true }).first().waitFor();
      await page.getByText("Desk", { exact: true }).first().waitFor();
      await page.locator('a[href="/settings/hardware/kitchen"]').click();
      await page.getByRole("heading", { name: "Everyday" }).waitFor();
      await page.getByText("21.5", { exact: false }).first().waitFor();
      await walk.shot();
      expect(walk.tavi("device", "pages", "desk")).toBeTruthy();
      walk.unwalked(
        "asking a board with a screen for the weather or a price: it needs such a board; what its pages do is held by the server's own tests",
      );
    },
    "say-how-it-should-answer": async (walk) => {
      const page = await walk.open("/");
      await showChats(page);
      await page.getByRole("button", { name: "More actions for Kitchen" }).click();
      await page.getByRole("menuitem", { name: "Settings…" }).click();
      const purpose = page.getByRole("textbox", { name: "Purpose" });
      await purpose.fill("This device is in the kitchen. Answer in one or two sentences.");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await waitFor(() => walk.tavi("device", "purpose", "kitchen").includes("one or two sentences"));
      await purpose.evaluate((field) => field.closest(".chat-panel-body")?.scrollTo(0, 0));
      await walk.shot();
    },
    "see-what-it-can-do-and-how-it-is": async (walk) => {
      const page = await walk.page();
      await page
        .getByRole("tab", { name: "Properties" })
        .or(page.getByRole("button", { name: "Properties", exact: true }))
        .first()
        .click();
      await page.getByText("21.5", { exact: false }).first().waitFor();
      // Tall enough for its firmware, the last of what it says.
      await page.setViewportSize({ width: 1280, height: 960 });
      await page.getByText("1.4.0").first().waitFor();
      await walk.shot();
    },
  },
});

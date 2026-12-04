import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { doctorSummary } from "../../src/features/doctor/client.js";
import { displayPanelReport } from "../../src/features/doctor/display-panel.js";
import type { DoctorDocument } from "../../src/features/doctor/reports.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

/** A stand-in `/dev` with a panel and two input devices, the second a touch screen, each with the mode given. */
function fakeDev(panelMode: number, touchMode: number) {
  const dev = directories.create();
  mkdirSync(join(dev, "dri"));
  mkdirSync(join(dev, "input"));
  const card = join(dev, "dri", "card1");
  const touch = join(dev, "input", "event1");
  for (const path of [card, join(dev, "dri", "renderD128"), join(dev, "input", "event0"), touch]) writeFileSync(path, "");
  const gid = 990;
  const modes = new Map([
    [card, panelMode],
    [touch, touchMode],
  ]);
  const statOf = async (path: string) => {
    const mode = modes.get(path);
    return mode === undefined ? undefined : { mode, gid };
  };
  const run = async (command: string, args: readonly string[]) => {
    if (command === "getent") return args[1] === "tavi-display" ? `tavi-display:x:${String(gid)}:\n` : undefined;
    if (command === "udevadm")
      return args[2] === `--name=${touch}` ? "DEVNAME=/dev/input/event1\nID_INPUT=1\nID_INPUT_TOUCHSCREEN=1\n" : "ID_INPUT_KEY=1\n";
    return undefined;
  };
  return { dev, card, touch, run, statOf };
}

describe("the board's screen in tavi doctor", () => {
  it("finds the panel and the touch screen, and says whether each is open to the display's group", async () => {
    const open = fakeDev(0o660, 0o660);
    expect(await displayPanelReport({ platform: "linux", run: open.run, devFolder: open.dev, statOf: open.statOf })).toEqual({
      account: "tavi-display",
      panel: { path: open.card, open: true },
      touch: { path: open.touch, open: true },
    });
    const shut = fakeDev(0o600, 0o640);
    expect(await displayPanelReport({ platform: "linux", run: shut.run, devFolder: shut.dev, statOf: shut.statOf })).toEqual({
      account: "tavi-display",
      panel: { path: shut.card, open: false },
      touch: { path: shut.touch, open: false },
    });
    // Open to everyone is open to the display too.
    const everyone = fakeDev(0o666, 0o606);
    expect(
      await displayPanelReport({ platform: "linux", run: everyone.run, devFolder: everyone.dev, statOf: everyone.statOf }),
    ).toMatchObject({
      panel: { open: true },
      touch: { open: true },
    });
  });

  it("says nothing off Linux or where the display has no account, and names a missing panel", async () => {
    const { dev, run, statOf } = fakeDev(0o660, 0o660);
    expect(await displayPanelReport({ platform: "darwin", run, devFolder: dev })).toBeUndefined();
    expect(await displayPanelReport({ platform: "linux", run, devFolder: dev, group: "nobody-here" })).toBeUndefined();
    const empty = directories.create();
    expect(await displayPanelReport({ platform: "linux", run, devFolder: empty, statOf })).toEqual({ account: "tavi-display" });
  });

  it("names a missing or shut panel with its fix, and a missing touch screen as a note", () => {
    const lines = (display: object) =>
      doctorSummary({
        buildId: "test",
        runtime: { engine: "node", version: "v22", persistenceMode: "in-process", deviceProfile: true, display },
      } as unknown as DoctorDocument)
        .split("\n")
        .filter((line) => line.includes("Screen:"));
    expect(lines({ account: "tavi-display" })).toEqual([
      expect.stringMatching(/^✗ Screen: tavi-display has an account but there is no panel/),
      expect.stringMatching(/^– Screen: no touch screen found/),
    ]);
    expect(
      lines({ account: "tavi-display", panel: { path: "/dev/dri/card1", open: false }, touch: { path: "/dev/input/event1", open: true } }),
    ).toEqual([
      expect.stringMatching(
        /^✗ Screen: the panel \/dev\/dri\/card1 is not open to tavi-display; install the udev rules .*tavi service unit --display/,
      ),
      "✓ Screen: the touch screen /dev/input/event1, open to tavi-display",
    ]);
  });
});

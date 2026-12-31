import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { cameraCliCommand } from "../../src/features/camera/client.js";
import { CAMERA_LOOK_TOOL_ID } from "../../src/features/device/camera-tool.js";
import { readHome, saveHome } from "../../src/features/sensor/setting.js";
import { thingsReport } from "../../src/features/things/report.js";
import { capture } from "../support/attached-owner.js";
import { addressOf, connectTo } from "../support/household.js";
import { fixtureOwners } from "../support/serve-fixture.js";

/**
 * An install without the `home-sensors` pack: the resolver is faked to "missing" for `@tavi/plugin-sensors` (it is
 * really there, so a way in that the owner took would show in its reports). `tavi plugins` lists `tavi.sensors` as not
 * installed and refuses to enable it with how to install it; an owner keeps the Home Assistant and cameras saved and
 * reads none of them.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => packageName !== "@tavi/plugin-sensors" && actual.packInstalled(packageName),
  };
});

const directories = temporaryDirectories({ prefix: "tavi-sensors-missing-" });
const owners = fixtureOwners();
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0)) await stop();
  await owners.stopAll();
  directories.cleanup();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = capture();
  return { code: await main([...argv], { io: out.io }), stdout: out.stdout(), stderr: out.stderr() };
};

describe("tavi.sensors without the home-sensors pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain("tavi.sensors\tbuiltin\tnot installed\tbuilt-in");

    const enabled = await tavi(["plugins", "enable", "tavi.sensors", ...at]);
    expect(enabled.code).toBe(EXIT.unavailable);
    expect(enabled.stderr).toContain("tavi.sensors is not installed. Install it with: tavi plugins install tavi.sensors");
  });

  it("starts no home system and offers no listed camera on a running owner, keeping both saved", async () => {
    const dataDirectory = directories.create();
    const handle = await owners.start(dataDirectory);
    const { ask } = await connectTo(addressOf(dataDirectory), running);
    const { io } = captureIo();
    const home = { rooms: [], things: [], homeAssistant: { url: "http://127.0.0.1:9" } };
    expect(await saveHome(dataDirectory, home, undefined, io)).toBe(EXIT.ok);
    expect(await cameraCliCommand({ action: "add", entity: "camera.front_door", name: "front door", dataDirectory }, captureIo().io)).toBe(
      EXIT.ok,
    );
    // With the pack, the owner would be reaching for Home Assistant now and offering camera.look for the front door.
    expect((await thingsReport(handle.runtime))?.ways ?? []).toEqual([]);
    // Nobody is sent to sign in for nothing.
    expect(await ask("things", { action: "connect", url: "http://127.0.0.1:9", origin: "http://127.0.0.1:4000" })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("tavi plugins install tavi.sensors") as string },
    });
    expect(handle.runtime.tools.has(CAMERA_LOOK_TOOL_ID)).toBe(false);
    // Left out, it is not composed: the owner runs it itself only when its pack is here.
    expect(handle.runtime.plugins.status("tavi.sensors").phase).toBe("not_composed");

    expect((await readHome(dataDirectory, io)).home).toEqual(home);
  });
});

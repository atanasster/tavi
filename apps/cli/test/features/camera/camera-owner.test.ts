import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { cameraCliCommand } from "../../../src/features/camera/client.js";
import { pluginsCommand } from "../../../src/features/plugins/client.js";
import { CAMERA_LOOK_TOOL_ID } from "../../../src/features/device/camera-tool.js";
import { fixtureOwners } from "../../support/serve-fixture.js";

const directories = temporaryDirectories();
const owners = fixtureOwners();
afterEach(async () => {
  await owners.stopAll();
  directories.cleanup();
});

describe("a listed camera on an owner with no device", () => {
  it("offers camera.look while a camera is listed, its name in the description, and takes it back when none is", async () => {
    const dataDirectory = directories.create();
    const handle = await owners.start(dataDirectory);
    expect(handle.runtime.tools.has(CAMERA_LOOK_TOOL_ID)).toBe(false);
    const io = capture();
    expect(await cameraCliCommand({ action: "add", entity: "camera.front_door", name: "front door", dataDirectory }, io.io), io.err()).toBe(
      EXIT.ok,
    );
    expect(handle.runtime.tools.get(CAMERA_LOOK_TOOL_ID)?.description).toContain('"front door"');
    expect(await cameraCliCommand({ action: "remove", name: "front door", dataDirectory }, capture().io)).toBe(EXIT.ok);
    expect(handle.runtime.tools.has(CAMERA_LOOK_TOOL_ID)).toBe(false);
  });

  it("takes camera.look back while tavi.sensors is disabled, and offers it again once it is enabled", async () => {
    const dataDirectory = directories.create();
    const handle = await owners.start(dataDirectory);
    expect(await cameraCliCommand({ action: "add", entity: "camera.front_door", name: "front door", dataDirectory }, capture().io)).toBe(
      EXIT.ok,
    );
    const plugins = async (action: string) => {
      const parsed = parseArgs(["plugins", action, "tavi.sensors", "--data-dir", dataDirectory]);
      if (parsed.plugins === undefined) throw new Error("plugins did not parse");
      const io = capture();
      expect(await pluginsCommand({ ...parsed.plugins, dataDirectory }, io.io), io.err()).toBe(EXIT.ok);
    };
    await plugins("disable");
    expect(handle.runtime.tools.has(CAMERA_LOOK_TOOL_ID)).toBe(false);
    await plugins("enable");
    expect(handle.runtime.tools.get(CAMERA_LOOK_TOOL_ID)?.description).toContain('"front door"');
  });
});

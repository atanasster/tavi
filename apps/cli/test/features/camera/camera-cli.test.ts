import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { cameraCliCommand } from "../../../src/features/camera/client.js";
import type { CameraCliOptions } from "../../../src/features/camera/parse.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

describe("tavi camera", () => {
  it("parses add, list and remove, and refuses what each does not take", () => {
    expect(parseArgs(["camera", "add", "home-assistant", "--entity", "camera.front_door", "--name", "Front Door"])).toMatchObject({
      command: "camera",
      camera: { action: "add", entity: "camera.front_door", name: "Front Door" },
    });
    expect(parseArgs(["camera", "list", "--format", "json"])).toMatchObject({
      command: "camera",
      camera: { action: "list", format: "json" },
    });
    expect(parseArgs(["camera", "remove", "front door"])).toMatchObject({
      command: "camera",
      camera: { action: "remove", name: "front door" },
    });
    for (const argv of [
      ["camera"],
      ["camera", "watch"],
      ["camera", "add", "matter", "--entity", "camera.a", "--name", "a"],
      ["camera", "add", "home-assistant", "--entity", "camera.a"],
      ["camera", "list", "front"],
      ["camera", "remove"],
      ["camera", "remove", "a", "--entity", "camera.a"],
    ])
      expect(() => parseArgs(argv), argv.join(" ")).toThrow();
  });

  it("lists a camera by its name, replaces one listed again, and takes one off", async () => {
    const dataDirectory = directories.create();
    const run = async (options: CameraCliOptions) => {
      const io = capture();
      const code = await cameraCliCommand({ ...options, dataDirectory }, io.io);
      return { code, out: io.out(), err: io.err() };
    };
    const added = await run({ action: "add", entity: "camera.front_door", name: "  Front   Door " });
    expect(added.code, added.err).toBe(EXIT.ok);
    expect(added.out).toContain("Listed the front door camera");
    expect(added.out).toContain("Connect Home Assistant first");
    expect((await run({ action: "add", entity: "camera.porch", name: "front door" })).code).toBe(EXIT.ok);
    expect((await run({ action: "add", entity: "camera.garage", name: "garage" })).code).toBe(EXIT.ok);
    expect((await run({ action: "list" })).out).toBe("front door: camera.porch (home-assistant)\ngarage: camera.garage (home-assistant)\n");
    expect((await run({ action: "add", entity: "binary_sensor.door", name: "door" })).code).toBe(EXIT.usage);
    expect((await run({ action: "add", entity: "camera.x", name: "<script>" })).code).toBe(EXIT.usage);
    expect((await run({ action: "remove", name: "Garage" })).out).toContain("Took the garage camera off the list");
    expect((await run({ action: "remove", name: "attic" })).out).toContain('No camera is listed as "attic"');
    expect(JSON.parse((await run({ action: "list", format: "json" })).out)).toEqual([
      { source: "home-assistant", entity: "camera.porch", name: "front door" },
    ]);
  });
});

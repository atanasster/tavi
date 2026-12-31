import { describe, expect, it } from "vitest";

import { homeCameraSnapshot } from "../../../src/features/device/home-cameras.js";
import { optionalImport } from "../../../src/shared/optional-import.js";

const camera = { source: "home-assistant", entity: "camera.front_door", name: "front door" } as const;
const URL_THERE = "http://ha.local:8123";
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
/**
 * Whether the home-sensors pack's package is here, which takes the snapshot: always in the workspace, never in a
 * core-only install (the release gate runs these tests on one, through `TAVI_TEST_INSTALL_ROOT`).
 */
const sensorsInstalled =
  (await optionalImport("@tavi/plugin-sensors", "@tavi/plugin-sensors", () => import("@tavi/plugin-sensors"))) !== undefined;

describe("a listed camera's snapshot", () => {
  it.runIf(sensorsInstalled)(
    "is taken through the Home Assistant connection with its token, and labelled untrusted from its host",
    async () => {
      const asked: string[] = [];
      const fetch: typeof globalThis.fetch = async (input, init) => {
        asked.push(`${String(input)} ${new Headers(init?.headers).get("authorization") ?? ""}`);
        return new Response(jpeg);
      };
      const taken = await homeCameraSnapshot(URL_THERE, async (url) => (url === URL_THERE ? "secret" : undefined), camera, 448, fetch);
      expect(taken).toEqual({
        frame: { mediaType: "image/jpeg", data: jpeg },
        label: { untrusted: true, source: "plugin", host: "ha.local" },
      });
      expect(asked).toEqual(["http://ha.local:8123/api/camera_proxy/camera.front_door?width=448 Bearer secret"]);
    },
  );

  it("is refused, saying what to do, with no Home Assistant, nobody signed in, or no picture", async () => {
    await expect(homeCameraSnapshot(undefined, async () => "secret", camera, 448)).rejects.toThrow("Bring it in first");
    await expect(homeCameraSnapshot(URL_THERE, async () => undefined, camera, 448)).rejects.toThrow("Sign in there again");
    const missing: typeof globalThis.fetch = async () => new Response("", { status: 404 });
    await expect(homeCameraSnapshot(URL_THERE, async () => "secret", camera, 448, missing)).rejects.toThrow(
      sensorsInstalled
        ? "the front door camera gave no picture: Home Assistant has no camera camera.front_door"
        : "tavi.sensors is not installed. Install it with: tavi plugins install tavi.sensors",
    );
  });
});

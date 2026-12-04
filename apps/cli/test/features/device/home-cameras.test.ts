import type { SensorSources } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { homeCameraSnapshot } from "../../../src/features/device/home-cameras.js";

const camera = { source: "home-assistant", entity: "camera.front_door", name: "front door" } as const;
const sources: SensorSources = {
  "home-assistant": { url: "http://ha.local:8123", entities: ["binary_sensor.door"], tokenRef: "ha-token" },
};
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

describe("a listed camera's snapshot", () => {
  it("is taken through the Home Assistant connection with its token, and labelled untrusted from its host", async () => {
    const asked: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      asked.push(`${String(input)} ${new Headers(init?.headers).get("authorization") ?? ""}`);
      return new Response(jpeg);
    };
    const taken = await homeCameraSnapshot(sources, async (ref) => (ref === "ha-token" ? "secret" : null), camera, 448, fetch);
    expect(taken).toEqual({
      frame: { mediaType: "image/jpeg", data: jpeg },
      label: { untrusted: true, source: "plugin", host: "ha.local" },
    });
    expect(asked).toEqual(["http://ha.local:8123/api/camera_proxy/camera.front_door?width=448 Bearer secret"]);
  });

  it("is refused, saying what to do, with no connection, no token, or no picture", async () => {
    await expect(homeCameraSnapshot({}, async () => "secret", camera, 448)).rejects.toThrow("tavi sensor source add home-assistant");
    await expect(homeCameraSnapshot(sources, async () => null, camera, 448)).rejects.toThrow("tavi credentials set ha-token");
    const missing: typeof globalThis.fetch = async () => new Response("", { status: 404 });
    await expect(homeCameraSnapshot(sources, async () => "secret", camera, 448, missing)).rejects.toThrow(
      "the front door camera gave no picture: Home Assistant has no camera camera.front_door",
    );
  });
});

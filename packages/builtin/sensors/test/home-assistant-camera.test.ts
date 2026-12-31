import { describe, expect, it } from "vitest";

import { fetchHomeAssistantSnapshot, SnapshotRefused } from "../src/index.js";

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xd9]);

/** A Home Assistant whose camera proxy answers `answer`; the addresses and authorizations it was sent. */
function proxy(answer: () => Response) {
  const asked: { url: string; authorization: string | null; redirect: string | undefined }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    asked.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
    return answer();
  };
  return { asked, fetch };
}

const snapshot = async (fetch: typeof globalThis.fetch, maxBytes = 1024) =>
  await fetchHomeAssistantSnapshot({
    url: "http://ha.local:8123/",
    entity: "camera.front_door",
    width: 448,
    token: "good",
    maxBytes,
    fetch,
  });

describe("a Home Assistant camera's snapshot", () => {
  it("is asked of the camera proxy at the glance's width, with the token, and taken as the image it is", async () => {
    const { asked, fetch } = proxy(() => new Response(jpeg, { headers: { "content-type": "image/jpeg" } }));
    expect(await snapshot(fetch)).toEqual({ mediaType: "image/jpeg", data: jpeg });
    expect(asked).toEqual([
      // Whatever it answers, the token is taken to no other address.
      { url: "http://ha.local:8123/api/camera_proxy/camera.front_door?width=448", authorization: "Bearer good", redirect: "error" },
    ]);
  });

  it("is refused, saying why, when too large, not an image, unknown or unauthorized", async () => {
    const big = proxy(() => new Response(new Uint8Array(2048).fill(0xff)));
    await expect(snapshot(big.fetch)).rejects.toThrow("2048 bytes, over the 1024");
    const text = proxy(() => new Response("<html>"));
    await expect(snapshot(text.fetch)).rejects.toThrow("not a JPEG or PNG");
    const missing = proxy(() => new Response("", { status: 404 }));
    await expect(snapshot(missing.fetch)).rejects.toThrow("no camera camera.front_door");
    const refused = proxy(() => new Response("", { status: 401 }));
    await expect(snapshot(refused.fetch)).rejects.toBeInstanceOf(SnapshotRefused);
    const unreachable: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(snapshot(unreachable)).rejects.toThrow("could not be reached");
  });
});

describe("a snapshot with no length said", () => {
  it("stops reading at the limit rather than taking the whole body first", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(512).fill(0xff));
      },
    });
    const fetch: typeof globalThis.fetch = async () => new Response(endless);
    await expect(
      fetchHomeAssistantSnapshot({ url: "http://ha.local:8123", entity: "camera.a", width: 448, token: "t", maxBytes: 1024, fetch }),
    ).rejects.toThrow("over the 1024");
    expect(pulled).toBeLessThanOrEqual(4);
  });

  it("is refused before reading when the length it says is over the limit", async () => {
    const fetch: typeof globalThis.fetch = async () => new Response(jpeg, { headers: { "content-length": "4096" } });
    await expect(
      fetchHomeAssistantSnapshot({ url: "http://ha.local:8123", entity: "camera.a", width: 448, token: "t", maxBytes: 1024, fetch }),
    ).rejects.toThrow("the snapshot is 4096 bytes");
  });
});

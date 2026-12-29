import type { SignInStateResult } from "@tavi/contracts";
import { delay, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import type { AnnouncedPage } from "../../src/features/hub/announce.js";
import { followHub } from "../../src/server/ui-hub.js";

const ORIGIN = "http://127.0.0.1:8790";
const ADDRESS = "192.168.1.20";
const ON: SignInStateResult = { mode: "hub", revision: 1, reach: { port: 8790, addresses: [ADDRESS], names: ["study.local"] } };
const URLS = [`http://${ADDRESS}:8790`, "http://study.local:8790"];

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

/** A follower of an owner the test speaks for, and what it opened and said. */
function following(options: { readonly ownerAwayMs?: number } = {}) {
  let state: SignInStateResult | undefined = ON;
  let missing: readonly string[] = [];
  let looks = 0;
  const opened: (readonly string[])[] = [];
  const announced: (AnnouncedPage | undefined)[] = [];
  const reported: { readonly revision: number; readonly origins: readonly string[] }[] = [];
  const follower = followHub({
    origin: ORIGIN,
    state: () => {
      looks += 1;
      return Promise.resolve(state);
    },
    serveOn: ({ addresses }) => {
      opened.push(addresses);
      return Promise.resolve(addresses.filter((address) => missing.includes(address)));
    },
    report: (revision, origins) => {
      reported.push({ revision, origins });
      return Promise.resolve();
    },
    announcer: { say: (where) => announced.push(where) },
    retryMs: 5,
    ...options,
  });
  running.push(follower.close);
  return {
    follower,
    opened,
    announced,
    reported,
    looks: () => looks,
    say: (next: SignInStateResult | undefined) => (state = next),
    miss: (addresses: readonly string[]) => (missing = addresses),
  };
}

describe("a bridge that follows the hub", () => {
  it("answers on the loopback address for what is in front of it, and says it is served there only while it does", async () => {
    const url = "https://study.example-tailnet.ts.net";
    const { follower, opened, reported, say, miss } = following();
    await waitFor(() => reported.length === 1);
    say({
      mode: "hub",
      revision: 2,
      reach: { port: 8790, addresses: [ADDRESS], names: ["study.local"], urls: [url], proxies: ["127.0.0.1"] },
    });
    follower.look();
    await waitFor(() => reported.length === 2);
    expect(opened.at(-1)).toEqual([ADDRESS, "127.0.0.1"]);
    expect(reported.at(-1)?.origins).toEqual([...URLS, url]);
    miss(["127.0.0.1"]);
    follower.look();
    await waitFor(() => reported.length > 2);
    expect(reported.at(-1)?.origins).toEqual(URLS);
  });

  it("opens nothing more for a proxy on another computer, which finds it at its addresses", async () => {
    const url = "https://tavi.example.com";
    const { follower, opened, reported, say, miss } = following();
    await waitFor(() => reported.length === 1);
    say({ mode: "hub", revision: 2, reach: { port: 8790, addresses: [ADDRESS], names: [], urls: [url], proxies: ["192.168.1.5"] } });
    follower.look();
    await waitFor(() => reported.length === 2);
    expect(opened.at(-1)).toEqual([ADDRESS]);
    expect(reported.at(-1)?.origins).toEqual([URLS[0], url]);
    miss([ADDRESS]);
    follower.look();
    await waitFor(() => reported.length > 2);
    expect(reported.at(-1)?.origins).toEqual([]);
  });

  it("says each https address is open by where what is in front of it finds this computer", async () => {
    const [own, tailnet] = ["https://tavi.example.com", "https://study.example-tailnet.ts.net"];
    const proxies = ["127.0.0.1", "::1", "192.168.1.5"];
    const { follower, reported, say, miss } = following();
    await waitFor(() => reported.length === 1);
    say({ mode: "hub", revision: 2, reach: { port: 8790, addresses: [ADDRESS], names: [], urls: [own, tailnet], proxies } });
    for (const [missing, open] of [
      [[], [URLS[0], own, tailnet]],
      [["127.0.0.1"], [URLS[0], own]],
      [[ADDRESS], [tailnet]],
    ] as const) {
      miss(missing);
      const before = reported.length;
      follower.look();
      await waitFor(() => reported.length > before + 1 || (missing.length === 0 && reported.length > before));
      expect(reported.at(-1)?.origins).toEqual(open);
    }
  });

  it("opens where the owner says, and tells it where that came to", async () => {
    const { follower, opened, reported, say } = following();
    await waitFor(() => reported.length === 1);
    expect(opened).toEqual([[ADDRESS]]);
    expect(reported).toEqual([{ revision: 1, origins: URLS }]);
    say({ mode: "solo", revision: 2 });
    follower.look();
    await waitFor(() => reported.length === 2);
    expect(opened.at(-1)).toEqual([]);
    expect(reported.at(-1)).toEqual({ revision: 2, origins: [] });
  });

  it("is announced where it did open, under the server's id, and no more once the hub is off or its owner stays away", async () => {
    const { follower, announced, reported, say, miss } = following({ ownerAwayMs: 10 });
    await waitFor(() => reported.length === 1);
    // An owner that names no id, as one from before there was one to name.
    expect(announced).toEqual([undefined]);
    const on: SignInStateResult = { ...ON, server: "0123456789abcdef", reach: { port: 8790, addresses: [ADDRESS, "10.0.0.7"], names: [] } };
    miss(["10.0.0.7"]);
    say(on);
    follower.look();
    await waitFor(() => announced.length > 1);
    expect(announced[1]).toEqual({ server: "0123456789abcdef", port: 8790, addresses: [ADDRESS] });
    say({ mode: "solo", revision: 3 });
    follower.look();
    await waitFor(() => reported.at(-1)?.revision === 3);
    expect(announced.at(-1)).toBeUndefined();
    miss([]);
    say(on);
    follower.look();
    await waitFor(() => announced.at(-1)?.addresses.length === 2);
    say(undefined);
    follower.look();
    await waitFor(() => announced.at(-1) === undefined);
  });

  it("tries an address that did not open again, and names nothing meanwhile", async () => {
    const { reported, miss } = following();
    miss([ADDRESS]);
    await waitFor(() => reported.length >= 2);
    expect(reported[0]).toEqual({ revision: 1, origins: [] });
    miss([]);
    await waitFor(() => reported.at(-1)?.origins.length === 2);
    const settled = reported.length;
    await delay(30);
    expect(reported).toHaveLength(settled);
  });

  it("keeps its addresses while the owner restarts, and closes them once it stays away", async () => {
    const restarting = following({ ownerAwayMs: 60_000 });
    await waitFor(() => restarting.reported.length === 1);
    restarting.say(undefined);
    restarting.follower.look();
    await waitFor(() => restarting.looks() > 5);
    expect(restarting.opened).toEqual([[ADDRESS]]);

    const gone = following({ ownerAwayMs: 10 });
    await waitFor(() => gone.reported.length === 1);
    gone.say(undefined);
    gone.follower.look();
    await waitFor(() => gone.opened.at(-1)?.length === 0);
    gone.say({ ...ON, revision: 0 });
    await waitFor(() => gone.reported.at(-1)?.revision === 0);
    expect(gone.opened.at(-1)).toEqual([ADDRESS]);
  });

  it("asks nothing more once it is closed", async () => {
    const { follower, looks, say } = following();
    say(undefined);
    await waitFor(() => looks() > 2);
    follower.close();
    await delay(10);
    const asked = looks();
    follower.look();
    await delay(30);
    expect(looks()).toBe(asked);
  });
});

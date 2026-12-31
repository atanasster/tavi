import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import { createDoorSecretStore } from "../../../src/features/credentials/store.js";
import { firstFailing, hearsAnybody, onIpv6, type ThingChecks } from "../../../src/features/things/checks.js";
import { createKeptWifi } from "../../../src/features/things/kept-wifi.js";

const directories = temporaryDirectories({ prefix: "tavi-checks-" });
afterAll(() => directories.cleanup());

const WELL: ThingChecks = { platform: "linux", networks: () => ["eth0"], hears: async () => true, hasAddOn: () => true };

describe("what this computer needs before it brings a light in", () => {
  it("is said one at a time, what the others need first", async () => {
    expect(await firstFailing(WELL)).toBeUndefined();
    const none = { networks: () => [], hears: async () => false, hasAddOn: () => false };
    expect(await firstFailing({ ...none, platform: "win32" })).toBe("notHere");
    expect(await firstFailing({ ...none, platform: "darwin" })).toBe("noIpv6");
    expect(await firstFailing({ ...WELL, hears: async () => false, hasAddOn: () => false })).toBe("noMulticast");
    expect(await firstFailing({ ...WELL, hasAddOn: () => false })).toBe("noAddOn");
  });

  it("counts a network by the addresses that reach further than this computer", () => {
    const address = { address: "fe80::1", netmask: "ffff::", mac: "02:00:00:00:00:01", cidr: null, scopeid: 1 };
    const inside = { ...address, family: "IPv6" as const, internal: true };
    const old = { address: "10.0.0.2", netmask: "255.0.0.0", mac: address.mac, cidr: null, family: "IPv4" as const, internal: false };
    expect(onIpv6({ lo0: [inside], en0: [old] })).toEqual([]);
    const reaches = { ...inside, internal: false };
    expect(onIpv6({ lo0: [inside], en0: [old, reaches] })).toEqual(["en0"]);
    // A tunnel has no card, and what a phone is reached by directly has no older address.
    const mac = "00:00:00:00:00:00";
    expect(
      onIpv6({
        utun0: [
          { ...reaches, mac },
          { ...old, mac },
        ],
        awdl0: [reaches],
      }),
    ).toEqual([]);
  });

  it("hears nothing on a network that is not there, and waits for no more than a moment", async () => {
    expect(await hearsAnybody(["nothing9"])).toBe(false);
    expect(await hearsAnybody([])).toBe(false);
  });
});

it("the home's Wi-Fi is kept apart from the credentials, and forgotten", async () => {
  const wifi = createKeptWifi(() => createDoorSecretStore(directories.create()));
  expect(await wifi.get()).toBeUndefined();
  const directory = directories.create();
  const kept = createKeptWifi(() => createDoorSecretStore(directory));
  await kept.keep({ name: "Home", password: "secret" });
  expect(await kept.get()).toEqual({ name: "Home", password: "secret" });
  await kept.forget();
  expect(await kept.get()).toBeUndefined();
});

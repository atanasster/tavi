import { hostname, userInfo } from "node:os";

import { delay, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { openDoorAnnouncer, placeToSay } from "../../src/features/door/announce.js";
import { openPageAnnouncer } from "../../src/features/hub/announce.js";
import type { Announce } from "../../src/shared/announcer.js";

type Said = Parameters<Announce>[0];
const WHERE = { server: "0123456789abcdef", name: "Tavi 0123", port: 9443, addresses: ["192.168.1.20"] };

/** An announcer, and what the network hears of it. */
function announcer() {
  const heard: (Said | "goodbye")[] = [];
  const log: string[] = [];
  const net = { fails: false, goodbyeFails: false };
  const door = openDoorAnnouncer(
    (line) => log.push(line),
    (service, failed) => {
      if (net.fails) setTimeout(() => failed(new Error("no route")), 1);
      else heard.push(service);
      return async () => {
        if (net.goodbyeFails) throw new Error("the network has gone");
        heard.push("goodbye");
      };
    },
    10,
  );
  return { door, heard, log, net };
}

describe("where the door is, said on the network", () => {
  it("names nothing of the household: a random id and what is made of it, a port and an address", async () => {
    const { door, heard } = announcer();
    door.say(WHERE);
    await waitFor(() => heard.length === 1);
    expect(heard).toEqual([
      {
        name: WHERE.server,
        type: "tavi-door",
        port: 9443,
        hostname: `${WHERE.server}.local`,
        txt: { txtvers: "1", n: "Tavi 0123", j: "1", m: "1" },
        restrictedAddresses: ["192.168.1.20"],
      },
    ]);
    for (const name of [hostname(), userInfo().username]) expect(JSON.stringify(heard).toLowerCase()).not.toContain(name.toLowerCase());
  });

  it("is said again only where it changed, after a goodbye, and never after the end", async () => {
    const { door, heard } = announcer();
    door.say({ ...WHERE, addresses: ["192.168.1.20", "10.0.0.7", "127.0.0.1"] });
    await waitFor(() => heard.length === 1);
    door.say({ ...WHERE, addresses: ["10.0.0.7", "192.168.1.20"] });
    await delay(5);
    expect(heard).toHaveLength(1);
    // Of several changes at once, the last.
    door.say({ ...WHERE, port: 9500 });
    door.say(WHERE);
    await waitFor(() => heard.length === 3);
    await door.close();
    door.say(WHERE);
    await delay(5);
    expect(heard.map((one) => (one === "goodbye" ? one : [one.port, ...one.restrictedAddresses]))).toEqual([
      [9443, "10.0.0.7", "192.168.1.20"],
      "goodbye",
      [9443, "192.168.1.20"],
      "goodbye",
    ]);
  });

  it("is said again under another name once a person chose one", async () => {
    const { door, heard } = announcer();
    door.say(WHERE);
    await waitFor(() => heard.length === 1);
    door.say({ ...WHERE, name: "Вкъщи" });
    await waitFor(() => heard.length === 3);
    expect(heard.slice(1)).toMatchObject(["goodbye", { name: WHERE.server, txt: { n: "Вкъщи" } }]);
    await door.close();
  });

  it("is not said of a door for this computer alone, nor of one that is off", async () => {
    const { door, heard } = announcer();
    door.say({ ...WHERE, addresses: ["127.0.0.1", "::1"] });
    door.say(undefined);
    await door.close();
    expect(heard).toEqual([]);
  });

  it("stands in nobody's way when it cannot be said, is tried again by itself, and complains once", async () => {
    const { door, heard, log, net } = announcer();
    net.fails = true;
    door.say(WHERE);
    await waitFor(() => heard.length === 2);
    expect(heard).toEqual(["goodbye", "goodbye"]);
    expect(log).toEqual(["door: it cannot be found by looking on the network: no route"]);
    net.fails = false;
    await waitFor(() => typeof heard.at(-1) === "object");
    await door.close();
    const said = heard.length;
    await delay(20);
    expect([heard.length, heard.at(-1), log.length]).toEqual([said, "goodbye", 1]);
  });

  it("is said of the new address though the goodbye at the old one did not get out", async () => {
    const { door, heard, net } = announcer();
    door.say(WHERE);
    await waitFor(() => heard.length === 1);
    net.goodbyeFails = true;
    door.say({ ...WHERE, addresses: ["10.0.0.7"] });
    await waitFor(() => heard.length === 2);
    expect(heard.at(-1)).toMatchObject({ restrictedAddresses: ["10.0.0.7"] });
    await door.close();
  });

  it("is what the door is known by, at its port and at the addresses that did open", () => {
    const known = { server: WHERE.server, name: WHERE.name, root: "0".repeat(64) };
    const reach = { port: 9443, addresses: ["192.168.1.20", "10.0.0.7"], known };
    expect(placeToSay(reach, ["10.0.0.7"])).toEqual(WHERE);
    expect(placeToSay(undefined, [])).toBeUndefined();
  });
});

describe("where the web UI is, said on the network", () => {
  it("names the server's id alone, under a host of its own beside the door's", async () => {
    const heard: Said[] = [];
    const log: string[] = [];
    const page = openPageAnnouncer(
      (line) => log.push(line),
      (service, failed) => {
        heard.push(service);
        failed(new Error("no route"));
        return () => Promise.resolve();
      },
    );
    page.say({ server: WHERE.server, port: 8790, addresses: WHERE.addresses });
    await waitFor(() => heard.length === 1);
    expect(heard).toEqual([
      {
        name: WHERE.server,
        type: "tavi",
        port: 8790,
        hostname: `${WHERE.server}-ui.local`,
        txt: { txtvers: "1" },
        restrictedAddresses: ["192.168.1.20"],
      },
    ]);
    expect(log).toEqual(["ui: the phone app cannot find it by looking on the network: no route"]);
    await page.close();
  });
});

import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";

import type { ThingCheck } from "@tavi/contracts";

import { packInstalled } from "../../shared/optional-import.js";
import { matterRunsOn } from "./matter.js";

/** What this computer needs before it can bring lights and plugs into the home: looked at before anybody is asked for a code. */

type Interfaces = ReturnType<typeof networkInterfaces>;

/** What a tunnel has, which is no part of the home. */
const NO_CARD = "00:00:00:00:00:00";
/** The networks that this computer is on by IPv6, which is how what speaks Matter is reached: those of the home, which it has an older address on too. */
export const onIpv6 = (interfaces: Interfaces = networkInterfaces()): readonly string[] =>
  Object.entries(interfaces).flatMap(([name, addresses = []]) => {
    const its = new Set(addresses.flatMap(({ family, internal, mac }) => (internal || mac === NO_CARD ? [] : [family])));
    return its.has("IPv6") && its.has("IPv4") ? [name] : [];
  });

/** Where things announce themselves, and what looks for them listens: another port may be let through where this one is not. */
const GROUP = "ff02::fb";
const PORT = 5_353;
/** What a look for new things says there, under a number of its own by which it is known again. */
const question = (id: Buffer): Buffer =>
  Buffer.concat([
    id,
    Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
    ...["_matterc", "_udp", "local"].map((label) => Buffer.from(`${String.fromCharCode(label.length)}${label}`, "latin1")),
    Buffer.from([0, 0, 12, 0, 1]),
  ]);
const HEARD_WITHIN_MS = 700;

/** Whether what is said to everybody on the network `name` is heard, by saying something that this computer hears itself. */
async function hearsOn(name: string): Promise<boolean> {
  // Linux takes a name that it does not know for any network, and would answer for another than the one asked about.
  if (networkInterfaces()[name] === undefined) return false;
  const socket = createSocket({ type: "udp6", reuseAddr: true });
  const scope = process.platform === "win32" ? "" : `%${name}`;
  const said = question(randomBytes(2));
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), HEARD_WITHIN_MS);
      socket.once("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      socket.on("message", (heard) => {
        if (!heard.equals(said)) return;
        clearTimeout(timer);
        resolve(true);
      });
      socket.bind(PORT, () => {
        try {
          socket.addMembership(GROUP, `::${scope}`);
          socket.setMulticastInterface(`::${scope}`);
          socket.setMulticastLoopback(true);
          socket.send(said, PORT, `${GROUP}${scope}`);
        } catch {
          clearTimeout(timer);
          resolve(false);
        }
      });
    });
  } finally {
    socket.close();
  }
}
/** Whether it is so on one of them at least: a tunnel or a virtual network passes nothing on, and is no fault. */
export const hearsAnybody = async (names: readonly string[] = onIpv6()): Promise<boolean> =>
  (await Promise.all(names.map(hearsOn))).includes(true);

export interface ThingChecks {
  readonly platform: NodeJS.Platform;
  readonly networks: () => readonly string[];
  readonly hears: (networks: readonly string[]) => Promise<boolean>;
  readonly hasAddOn: () => boolean;
}
const REAL: ThingChecks = {
  platform: process.platform,
  networks: onIpv6,
  hears: hearsAnybody,
  hasAddOn: () => packInstalled("@tavi/matter"),
};

/** The first of them that fails: a person is told one thing to do at a time. */
export async function firstFailing({ platform, networks, hears, hasAddOn }: ThingChecks = REAL): Promise<ThingCheck | undefined> {
  if (!matterRunsOn(platform)) return "notHere";
  const names = networks();
  if (names.length === 0) return "noIpv6";
  if (!(await hears(names))) return "noMulticast";
  return hasAddOn() ? undefined : "noAddOn";
}

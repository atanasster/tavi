import { isUtf8 } from "node:buffer";
import { setTimeout as wait } from "node:timers/promises";

import { JOIN_ENDPOINTS, TaviError } from "@tavi/contracts";

import { decodeMessage, encodeMessage, type Message } from "./protobuf.js";
import type { UnitSession } from "./session.js";

/** A network the unit hears. */
export interface UnitNetwork {
  /** As a radio nearby calls itself, whoever's it is: to a terminal it goes through `printable`. */
  readonly name: string;
  /** In dBm: nearer 0 is stronger. */
  readonly strength: number;
  /** It asks for no password. */
  readonly open: boolean;
}

/** How a unit fared with the network it was given. `unknown`: it said nothing more in time, or was gone, as one is whose own access point moves with it. */
export type NetworkOutcome =
  | { readonly state: "connected"; readonly address: string }
  | { readonly state: "refused"; readonly why: "password" | "not-found" }
  | { readonly state: "unknown" };

const NETWORKS_MAX = 32;
/** As many as a board's answer holds with room to spare. */
const NETWORKS_AT_ONCE = 4;
const CONNECT_MS = 45_000;
const ASK_AGAIN_MS = 1_000;

/** One of Espressif's payloads: which message it is, and that message in a field of its own. */
async function say(
  session: UnitSession,
  endpoint: "prov-scan" | "prov-config" | "prov-ctrl",
  kind: number,
  field: number,
  body: Uint8Array,
): Promise<Message> {
  const answer = decodeMessage(
    await session.ask(
      endpoint,
      encodeMessage([
        [1, kind],
        [field, body],
      ]),
    ),
  );
  if (answer.number(1) !== kind + 1 || (endpoint !== JOIN_ENDPOINTS.network && answer.number(2) !== 0))
    throw new TaviError("UNAVAILABLE", "the unit did not do as it was asked with its network");
  return answer.message(field + 1);
}

/** The networks the unit hears, the strongest first, each named once. */
export async function listNetworks(session: UnitSession): Promise<readonly UnitNetwork[]> {
  // It answers once it has listened on every channel.
  await say(
    session,
    JOIN_ENDPOINTS.scan,
    0,
    10,
    encodeMessage([
      [1, 1],
      [4, 120],
    ]),
  );
  const count = Math.min((await say(session, JOIN_ENDPOINTS.scan, 2, 12, Buffer.alloc(0))).number(2), NETWORKS_MAX);
  const heard = new Map<string, UnitNetwork>();
  for (let from = 0; from < count; from += NETWORKS_AT_ONCE) {
    const page = await say(
      session,
      JOIN_ENDPOINTS.scan,
      4,
      14,
      encodeMessage([
        [1, from],
        [2, Math.min(NETWORKS_AT_ONCE, count - from)],
      ]),
    );
    for (const entry of page.messages(1)) {
      // One whose name is not text could not be given back by it.
      if (!isUtf8(entry.bytes(1))) continue;
      const network = { name: entry.text(1), strength: entry.number(3), open: entry.number(5) === 0 };
      // One with no name does not say it.
      if (network.name !== "" && (heard.get(network.name)?.strength ?? Number.NEGATIVE_INFINITY) < network.strength)
        heard.set(network.name, network);
    }
  }
  return [...heard.values()].sort((left, right) => right.strength - left.strength);
}

/** Gives the unit a network, and waits to hear whether it got on. The password goes to the unit and is kept nowhere here. */
export async function giveNetwork(
  session: UnitSession,
  network: { readonly name: string; readonly password: string },
  waits: { readonly forMs?: number; readonly everyMs?: number } = {},
): Promise<NetworkOutcome> {
  const set = await say(
    session,
    JOIN_ENDPOINTS.network,
    2,
    12,
    encodeMessage([
      [1, network.name],
      [2, network.password],
    ]),
  );
  const applied = set.number(1) === 0 ? await say(session, JOIN_ENDPOINTS.network, 4, 14, Buffer.alloc(0)) : set;
  if (applied.number(1) !== 0) throw new TaviError("UNAVAILABLE", "the unit did not take the network it was given");
  const until = Date.now() + (waits.forMs ?? CONNECT_MS);
  while (Date.now() < until) {
    await wait(waits.everyMs ?? ASK_AGAIN_MS);
    let status: Message;
    try {
      status = await say(session, JOIN_ENDPOINTS.network, 0, 10, Buffer.alloc(0));
    } catch {
      return { state: "unknown" };
    }
    if (status.number(1) !== 0) return { state: "unknown" };
    // Connected is 0, which is also what an answer that says nothing reads as.
    if (status.number(2) === 0 && status.has(11)) return { state: "connected", address: status.message(11).text(1) };
    if (status.number(2) === 3) {
      // Until it is told to, Espressif's manager takes no other. One that does not know the word says so at the next network.
      await say(session, JOIN_ENDPOINTS.control, 1, 11, Buffer.alloc(0)).catch(() => undefined);
      return { state: "refused", why: status.number(10) === 0 ? "password" : "not-found" };
    }
  }
  return { state: "unknown" };
}

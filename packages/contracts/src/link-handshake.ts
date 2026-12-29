import type {
  LINK_REFUSALS,
  LinkCapability,
  LinkCapabilityKind,
  LinkClass,
  LinkClientMessage,
  LinkErrorCode,
  ReadLinkMessage,
} from "./link.js";
import { definedOnly } from "./util.js";

/**
 * The start of a connection on the link, as the server judges it: a `hello`, exactly as many `cap` messages as it said,
 * and what of them is refused. Whose client it is comes after, from whoever keeps the devices.
 */

/** How long either side waits for the other until `welcome`. */
export const LINK_HANDSHAKE_MS = 10_000;
/** How a client reached the server: a cable, or a WebSocket. */
export type LinkTransport = "serial" | "network";
export type LinkRefusal = (typeof LINK_REFUSALS)[number];
export type LinkHello = Extract<LinkClientMessage, { readonly type: "hello" }>;

/** What a serial board may declare: the rest needs more than its line carries. */
const SERIAL_CAPABILITIES: ReadonlySet<LinkCapabilityKind> = new Set(["sensor", "input", "cue", "battery", "manifest"]);

/** Why a client of this class may not declare a capability, if it may not. */
export const linkClassRefusal = (clientClass: LinkClass, kind: LinkCapabilityKind): LinkRefusal | undefined =>
  clientClass === "S" && !SERIAL_CAPABILITIES.has(kind) ? "class" : undefined;

/** What a capability is called in `refuse`, and by every message about it: its `id`, or its kind for one a client has at most one of. */
export const linkCapabilityName = (capability: LinkCapability): string => ("id" in capability ? capability.id : capability.cap);

/** A capability taken, by its place among the client's `cap` messages: what a binary frame's `slot` says. */
export interface LinkSlot {
  readonly slot: number;
  readonly capability: LinkCapability;
}

export interface LinkRefused {
  readonly id: string;
  readonly reason: LinkRefusal;
}

/** Who a client says it is and what it has, once it has said all of it. */
export interface LinkOpening {
  readonly hello: LinkHello;
  readonly slots: readonly LinkSlot[];
  readonly refused: readonly LinkRefused[];
}

export type LinkHandshakeStep =
  | { readonly state: "more" }
  /** To be answered with an `error` that is not fatal: the `hello` is still waited for. */
  | { readonly state: "again"; readonly error: LinkErrorCode }
  | { readonly state: "refused"; readonly error: LinkErrorCode }
  /** A unit with no home asks to be added, in place of a `hello`: it is told `asked`, and with a `commit` its `reveal` may come. */
  | { readonly state: "asks"; readonly unit: string; readonly port: number; readonly commit?: string }
  | { readonly state: "said"; readonly opening: LinkOpening };

const MORE: LinkHandshakeStep = { state: "more" };
const refused = (error: LinkErrorCode): LinkHandshakeStep => ({ state: "refused", error });

/** Its class decides how a client connects: a cable is its own proof, and over a network it has a token, a code or a ticket. */
function helloFits(hello: LinkHello, transport: LinkTransport): boolean {
  const proved = hello.token !== undefined || hello.pair !== undefined || hello.ticket !== undefined;
  return hello.class === "S" ? transport === "serial" && !proved : transport === "network" && proved && hello.maxLine === undefined;
}

/** What came from a client: a message as it was read, or a binary frame, which has no place before `welcome`. */
export type LinkHeard = ReadLinkMessage<LinkClientMessage> | "frame";

/**
 * Judges what a new connection says, one thing at a time. A step that is neither `more` nor `again` is the last: it is
 * the answer to whatever comes after it, too.
 */
export function linkHandshake(transport: LinkTransport): (read: LinkHeard) => LinkHandshakeStep {
  let hello: LinkHello | undefined;
  let heard = 0;
  const names = new Set<string>();
  const slots: LinkSlot[] = [];
  const refusals: LinkRefused[] = [];
  const whole = (said: LinkHello): LinkHandshakeStep =>
    heard < said.caps ? MORE : { state: "said", opening: { hello: said, slots, refused: refusals } };

  const judge = (read: LinkHeard): LinkHandshakeStep => {
    if (read === "frame") return refused("order");
    if (hello === undefined) {
      // A board that starts as its port opens says its bootloader's bytes first.
      if (!read.ok) return transport === "serial" ? { state: "again", error: read.error } : refused(read.error);
      // Whoever is on a cable is there already, and has no address to be called back at.
      if (read.message.type === "asks" && transport === "network") {
        const { unit, port, commit } = read.message;
        return { state: "asks", unit, port, ...definedOnly({ commit }) };
      }
      if (read.message.type !== "hello") return refused("order");
      if (!helloFits(read.message, transport)) return refused("malformed");
      hello = read.message;
      return whole(hello);
    }
    const slot = heard;
    // One too malformed to read has no name, so it is named by its place.
    if (!read.ok) refusals.push({ id: `cap-${String(slot)}`, reason: "malformed" });
    else if (read.message.type !== "cap") return refused("order");
    else {
      const capability = read.message;
      const id = linkCapabilityName(capability);
      const reason = linkClassRefusal(hello.class, capability.cap) ?? (names.has(id) ? "duplicate" : undefined);
      if (reason === undefined) {
        names.add(id);
        slots.push({ slot, capability });
      } else refusals.push({ id, reason });
    }
    heard += 1;
    return whole(hello);
  };

  let last: LinkHandshakeStep | undefined;
  return (read) => {
    if (last !== undefined) return last;
    const step = judge(read);
    if (step.state !== "more" && step.state !== "again") last = step;
    return step;
  };
}

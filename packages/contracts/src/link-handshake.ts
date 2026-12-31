import type { LINK_REFUSALS, LinkClass, LinkClientMessage, LinkErrorCode, ReadLinkMessage } from "./link.js";
import type { ManifestClaim } from "./link-manifest.js";
import type { LinkCapability, LinkCapabilityKind, LinkSlot } from "./link-wire.js";
import { definedOnly } from "./util.js";

/**
 * The start of a connection on the link, as the server judges it: a `hello`, and which manifest the client has. Whose client
 * it is comes after, from whoever keeps the devices; and what it has, once that manifest is read.
 */

/** How long either side waits for the other until `welcome`. */
export const LINK_HANDSHAKE_MS = 10_000;
/** How a client reached the server: a cable, or a WebSocket. */
export type LinkTransport = "serial" | "network";
export type LinkRefusal = (typeof LINK_REFUSALS)[number];
export type LinkHello = Extract<LinkClientMessage, { readonly type: "hello" }>;

/** What a serial board may have: the rest needs more than its line carries. */
const SERIAL_CAPABILITIES: ReadonlySet<LinkCapabilityKind> = new Set(["sensor", "input", "cue", "battery"]);

/** Why a client of this class may not declare a capability, if it may not. */
export const linkClassRefusal = (clientClass: LinkClass, kind: LinkCapabilityKind): LinkRefusal | undefined =>
  clientClass === "S" && !SERIAL_CAPABILITIES.has(kind) ? "class" : undefined;

/** The part that a capability is of, as `refuse` names it; or its kind, for what a client has at most one of. */
export const linkCapabilityName = (capability: LinkCapability): string => ("id" in capability ? capability.id : capability.cap);

export interface LinkRefused {
  readonly id: string;
  readonly reason: LinkRefusal;
}

/** Who a client says it is, and which manifest says what it has. */
export interface LinkOpening {
  readonly hello: LinkHello;
  readonly claim: ManifestClaim;
}
/** What of all that a client has its class may, and what it may not. */
export function linkSlotsFor(
  clientClass: LinkClass,
  slots: readonly LinkSlot[],
): { readonly slots: readonly LinkSlot[]; readonly refused: readonly LinkRefused[] } {
  const isTaken = ({ capability }: LinkSlot): boolean => linkClassRefusal(clientClass, capability.cap) === undefined;
  return {
    slots: slots.filter(isTaken),
    refused: slots.flatMap((slot) => (isTaken(slot) ? [] : [{ id: linkCapabilityName(slot.capability), reason: "class" as const }])),
  };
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

/** What came from a client: a message as it was read; or what comes too `early`, a binary frame or what goes by the manifest. */
export type LinkHeard = ReadLinkMessage<LinkClientMessage> | "early";

/**
 * Judges what a new connection says, one thing at a time. A step that is neither `more` nor `again` is the last: it is
 * the answer to whatever comes after it, too.
 */
export function linkHandshake(transport: LinkTransport): (read: LinkHeard) => LinkHandshakeStep {
  let hello: LinkHello | undefined;
  const judge = (read: LinkHeard): LinkHandshakeStep => {
    if (read === "early") return refused("order");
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
      return MORE;
    }
    if (!read.ok) return refused(read.error);
    if (read.message.type !== "has") return refused("order");
    const { digest, bytes } = read.message;
    return { state: "said", opening: { hello, claim: { digest, bytes } } };
  };

  let last: LinkHandshakeStep | undefined;
  return (read) => {
    if (last !== undefined) return last;
    const step = judge(read);
    if (step.state !== "more" && step.state !== "again") last = step;
    return step;
  };
}

import { randomInt } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";

import { UNIT_HTTP_PORT, UNIT_SERVICE } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { sleep } from "@tavi/node-kit";

/** Where a unit answers. */
export interface UnitPlace {
  readonly address: string;
  readonly port: number;
}

/** Asks the network, at each of these addresses of this computer, which units can be joined there. */
export type FindUnits = (from: readonly string[]) => Promise<readonly UnitPlace[]>;

const MDNS = { address: "224.0.0.251", port: 5_353 };
/** A question or an answer may be lost: it is asked again, and answers are taken until the end. */
const ASK_AT_MS = [0, 700];
const LISTEN_MS = 2_000;
/** More than a home has to join at once. */
const PLACES_MAX = 16;
/** One board is one unit: whoever names more leaves room for the others. */
const PLACES_PER_SENDER = 2;
/** Multicast DNS's own limits: of a packet, and of a name in it. */
const PACKET_MAX = 9_000;
const NAME_MAX = 255;

const SERVICE = ["_" + UNIT_SERVICE, "_tcp", "local"];
const PTR = 12;
const SRV = 33;
const INTERNET = 1;

/** The question. Asked from a port of our own, whoever has the service answers there; from multicast DNS's port, to everybody. */
export function unitQuestion(id: number): Buffer {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0);
  head.writeUInt16BE(1, 4);
  const name = SERVICE.map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  return Buffer.concat([head, ...name, Buffer.from([0, 0, PTR, 0, INTERNET])]);
}

/** A name of a packet, and where what follows it begins. A pointer leads back only, so one that leads in a ring ends. */
function readName(packet: Buffer, start: number): { readonly name: string; readonly end: number } {
  const labels: string[] = [];
  let at = start;
  let earliest = start;
  let bytes = 0;
  let end: number | undefined;
  for (;;) {
    const length = packet.readUInt8(at);
    if (length === 0) return { name: labels.join(".").toLowerCase(), end: end ?? at + 1 };
    if (length >= 0xc0) {
      end ??= at + 2;
      at = packet.readUInt16BE(at) & 0x3fff;
      if (at >= earliest) throw new RangeError("a name that points forward");
      earliest = at;
      continue;
    }
    if (length > 63 || at + 1 + length > packet.length) throw new RangeError("a label that is none");
    bytes += length + 1;
    if (bytes > NAME_MAX) throw new RangeError("a name too long");
    // A dot inside a label is no end of one.
    labels.push(packet.toString("latin1", at + 1, at + 1 + length).replaceAll(".", "\\."));
    at += 1 + length;
  }
}

/**
 * The ports whoever sent `packet` says its units answer on: none for a packet that answers another question than `id`, or one
 * that cannot be read. An answer to everybody is to no question of anybody's, and is read with no `id`.
 */
export function unitPorts(packet: Buffer, id?: number): readonly number[] {
  if (packet.length > PACKET_MAX) return [];
  const units = new Set<string>();
  const ports = new Map<string, number>();
  try {
    // An answer, and not somebody's question.
    if ((id !== undefined && packet.readUInt16BE(0) !== id) || (packet.readUInt16BE(2) & 0x8000) === 0) return [];
    let at = 12;
    for (let questions = packet.readUInt16BE(4); questions > 0; questions -= 1) at = readName(packet, at).end + 4;
    const records = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
    for (let read = 0; read < records; read += 1) {
      const { name, end } = readName(packet, at);
      const type = packet.readUInt16BE(end);
      const data = end + 10;
      at = data + packet.readUInt16BE(end + 8);
      if (type === PTR && name === SERVICE.join(".")) units.add(readName(packet, data).name);
      if (type === SRV) ports.set(name, packet.readUInt16BE(data + 4));
    }
  } catch {
    // Cut short, or no DNS at all: what was read before that stands.
  }
  return [...units].slice(0, PLACES_PER_SENDER).map((unit) => ports.get(unit) ?? UNIT_HTTP_PORT);
}

/**
 * Finds the units that announce themselves, by one question over multicast DNS from each of this computer's home
 * networks. It is asked twice at once: from a port of our own, which is answered there, and from multicast DNS's own, which
 * is answered to everybody. Either way may be shut: a firewall lets in no answer to a port it did not open, as Windows does
 * not for what runs in WSL, and another program may hold multicast DNS's port for itself. A unit is taken to be where its
 * answer came from, whatever address the answer itself names. Not finding one says nothing: a router may keep such
 * questions to itself.
 */
export const findUnits: FindUnits = async (from) => {
  const found = new Map<string, UnitPlace>();
  const sockets: Socket[] = [];
  const timers: NodeJS.Timeout[] = [];
  /** By address, what went wrong each way it was asked from. */
  const failures = new Map<string, Map<Socket, unknown>>();
  const ask = (address: string, toEverybody: boolean): void => {
    const socket = createSocket({ type: "udp4", reuseAddr: toEverybody });
    sockets.push(socket);
    // One to everybody has none (RFC 6762, 18.1).
    const id = toEverybody ? 0 : randomInt(1, 0x10000);
    const question = unitQuestion(id);
    // One network that takes no question leaves the others.
    const failed = (error: unknown): void => void failures.set(address, (failures.get(address) ?? new Map()).set(socket, error));
    socket.on("error", failed);
    socket.on("message", (packet, { address: sender }) => {
      for (const port of unitPorts(packet, toEverybody ? undefined : id)) {
        const before = [...found.values()].filter(({ address: other }) => other === sender).length;
        if (port !== 0 && found.size < PLACES_MAX && before < PLACES_PER_SENDER)
          found.set(`${sender}:${String(port)}`, { address: sender, port });
      }
    });
    // What is sent to a group does not reach a socket at one address.
    socket.bind(toEverybody ? { port: MDNS.port } : { address, port: 0 }, () => {
      try {
        if (toEverybody) socket.addMembership(MDNS.address, address);
        socket.setMulticastInterface(address);
        socket.setMulticastTTL(255);
      } catch (error) {
        failed(error);
        return;
      }
      for (const afterMs of ASK_AT_MS)
        timers.push(
          setTimeout(() => socket.send(question, MDNS.port, MDNS.address, (error) => (error ? failed(error) : undefined)), afterMs),
        );
    });
  };
  for (const address of from)
    if (address.includes(".")) {
      ask(address, false);
      ask(address, true);
    }
  if (sockets.length > 0) await sleep(LISTEN_MS);
  for (const timer of timers) clearTimeout(timer);
  for (const socket of sockets) socket.close();
  // A network was not asked only where neither way was open.
  const [unasked] = [...failures.values()].filter((ways) => ways.size > 1).map((ways) => [...ways.values()][0]);
  if (found.size === 0 && unasked !== undefined) throw new Error(`could not ask the network: ${errorMessage(unasked)}`);
  return [...found.values()];
};

import { createSocket, type Socket } from "node:dgram";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

import { homeAssistantUrlProblem, type ThingsSystems } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/**
 * The Home Assistants that say on the home's network where they are, as anything does that wants to be found there (DNS-SD).
 * One question to everybody, and what is answered within two seconds.
 */

const GROUP = "224.0.0.251";
const PORT = 5_353;
const SERVICE = "_home-assistant._tcp.local";
const HEARD_WITHIN_MS = 2_000;
const TYPE = { a: 1, ptr: 12, txt: 16, srv: 33 } as const;
/** Names go round in a circle, or on for ever, only in an answer that somebody made to do harm. */
const HOPS_MAX = 32;
const FOUND_MAX = 16;
const NAME_MAX = 64;

/** Who is there? Whoever asks from another port than theirs is answered alone. */
export const question = (): Buffer =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
    ...SERVICE.split(".").map((label) => Buffer.from(`${String.fromCharCode(label.length)}${label}`, "latin1")),
    Buffer.from([0, 0, TYPE.ptr, 0, 1]),
  ]);

/** The name at `at`, and where what comes after it begins. Throws where the answer ends before it does. */
function nameAt(answer: Buffer, at: number): readonly [name: string, next: number] {
  const labels: string[] = [];
  let next: number | undefined;
  for (let hops = 0; hops < HOPS_MAX; ) {
    const length = answer.readUInt8(at);
    if (length === 0) return [labels.join("."), next ?? at + 1];
    if (length >= 0xc0) {
      next ??= at + 2;
      at = answer.readUInt16BE(at) & 0x3fff;
      hops += 1;
      continue;
    }
    if (at + 1 + length > answer.length || labels.length > HOPS_MAX) break;
    labels.push(answer.toString("utf8", at + 1, at + 1 + length));
    at += 1 + length;
  }
  throw new RangeError("no name");
}

interface Said {
  readonly texts: Map<string, ReadonlyMap<string, string>>;
  readonly ports: Map<string, { readonly port: number; readonly host: string }>;
  readonly addresses: Map<string, string>;
}
/** Every record of an answer that says something of a Home Assistant. */
function read(answer: Buffer, said: Said): void {
  let at = 12;
  for (let questions = answer.readUInt16BE(4); questions > 0; questions -= 1) at = nameAt(answer, at)[1] + 4;
  const records = answer.readUInt16BE(6) + answer.readUInt16BE(8) + answer.readUInt16BE(10);
  for (let left = records; left > 0; left -= 1) {
    const [name, body] = nameAt(answer, at);
    const [type, length] = [answer.readUInt16BE(body), answer.readUInt16BE(body + 8)];
    const from = body + 10;
    at = from + length;
    if (at > answer.length) throw new RangeError("no record");
    const key = name.toLowerCase();
    if (type === TYPE.a && length === 4) said.addresses.set(key, [...answer.subarray(from, at)].join("."));
    if (!key.endsWith(`.${SERVICE}`)) continue;
    if (type === TYPE.srv) said.ports.set(key, { port: answer.readUInt16BE(from + 4), host: nameAt(answer, from + 6)[0].toLowerCase() });
    if (type === TYPE.txt) {
      const texts = new Map<string, string>();
      for (let text = from; text < at; text += 1 + answer.readUInt8(text)) {
        const [field = "", ...value] = answer.toString("utf8", text + 1, Math.min(at, text + 1 + answer.readUInt8(text))).split("=");
        texts.set(field, value.join("="));
      }
      said.texts.set(key, texts);
    }
  }
}

/** What `answers` say there is: each by the address that it gives for inside the home, else by where it answered from. */
export function systemsIn(answers: readonly Buffer[]): ThingsSystems["found"] {
  const said: Said = { texts: new Map(), ports: new Map(), addresses: new Map() };
  for (const answer of answers)
    try {
      read(answer, said);
    } catch {
      // Not an answer.
    }
  const found = [...new Set([...said.texts.keys(), ...said.ports.keys()])].flatMap((key) => {
    const [texts, port] = [said.texts.get(key), said.ports.get(key)];
    const address = port === undefined ? undefined : said.addresses.get(port.host);
    // Somebody else's text: what is taken of an address is where it is, and nothing that may stand after that.
    const url = [
      texts?.get("internal_url"),
      ...(port === undefined || address === undefined ? [] : [`http://${address}:${String(port.port)}`]),
      texts?.get("base_url"),
    ].find((one) => one !== undefined && homeAssistantUrlProblem(one) === undefined);
    // Somebody else's text, shown beside a button: one line, and no longer than a name is.
    const name = texts
      ?.get("location_name")
      ?.replaceAll(/[\p{C}\s]+/gu, " ")
      .trim()
      .slice(0, NAME_MAX);
    return url === undefined ? [] : [{ url: new URL(url).origin, ...definedOnly({ name: name === "" ? undefined : name }) }];
  });
  return [...new Map(found.map((one) => [one.url, one])).values()].slice(0, FOUND_MAX);
}

/** Asks on the network that `address` is this computer's on. */
async function askOn(address: string): Promise<readonly Buffer[]> {
  const answers: Buffer[] = [];
  const socket: Socket = createSocket({ type: "udp4", reuseAddr: true });
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, HEARD_WITHIN_MS);
      const over = (): void => {
        clearTimeout(timer);
        resolve();
      };
      socket.once("error", over);
      socket.on("message", (answer) => void (answers.length < FOUND_MAX && answers.push(answer)));
      socket.bind(0, address, () => {
        try {
          socket.setMulticastInterface(address);
          socket.send(question(), PORT, GROUP);
        } catch {
          over();
        }
      });
    });
  } finally {
    socket.close();
  }
  return answers;
}

export async function findSystems(): Promise<ThingsSystems> {
  const own = Object.values(networkInterfaces()).flatMap((all = []) =>
    all.flatMap(({ address, internal }) => (internal || !isIPv4(address) ? [] : [address])),
  );
  return { found: [...systemsIn((await Promise.all(own.map(askOn))).flat())] };
}

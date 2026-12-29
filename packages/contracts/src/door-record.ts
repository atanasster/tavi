import { ServerNameSchema, serverNameOf } from "./units.js";

/**
 * What a server's door says of itself where it announces itself (DNS-SD's TXT record), for a device that lists the servers
 * near it. The service is named by the server's id, which this leaves alone: a unit that has a home looks that up, and reads
 * nothing here. A server from before there was a record is listed all the same.
 */

/** What a door announces itself as (DNS-SD), under the id of its server. */
export const DOOR_SERVICE = "tavi-door";
/** What the web UI announces itself as while the hub is on, under the same id: the phone app finds it by that. */
export const PAGE_SERVICE = "tavi";
/** The record's own version. One of another version is read as if there were none. */
const DOOR_RECORD_VERSION = "1";

/** A server as a device lists it. */
export interface DoorSaid {
  readonly name: string;
  /** It takes a device that asks to be added (`asks`, on the link); one that does not is still told of the device by hand. */
  readonly asks: boolean;
  /** Such a device may show a number to be found among others, in place of a code to be typed. */
  readonly numbers: boolean;
}

/** The record's words, in the order they are said. */
export const doorRecord = ({ name, asks, numbers }: DoorSaid): Readonly<Record<string, string>> => ({
  txtvers: DOOR_RECORD_VERSION,
  n: name,
  ...(asks ? { j: "1" } : {}),
  ...(asks && numbers ? { m: "1" } : {}),
});

/** A value's text; undefined for bytes that are not UTF-8. */
function textOf(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Reads the record of the door of `server`, each string of it as its bytes. As RFC 6763 has it: a key is the same in either
 * case, the first of two counts, and a string with no key is passed over. A key this does not know is passed over too.
 */
export function readDoorRecord(server: string, strings: readonly Uint8Array[]): DoorSaid {
  const said = new Map<string, Uint8Array>();
  for (const string of strings) {
    const equals = string.indexOf(0x3d);
    const key = textOf(equals === -1 ? string : string.subarray(0, equals))?.toLowerCase();
    if (key === undefined || key === "" || said.has(key)) continue;
    said.set(key, equals === -1 ? new Uint8Array() : string.subarray(equals + 1));
  }
  const word = (key: string): string | undefined => {
    const bytes = said.get(key);
    return bytes && textOf(bytes);
  };
  if (word("txtvers") !== DOOR_RECORD_VERSION) return { name: serverNameOf(server), asks: false, numbers: false };
  const name = ServerNameSchema.safeParse(word("n"));
  const asks = word("j") === "1";
  return { name: name.success ? name.data : serverNameOf(server), asks, numbers: asks && word("m") === "1" };
}

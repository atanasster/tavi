import { DOOR_SERVICE, doorRecord, type DoorState } from "@tavi/contracts";

import { openAnnouncer, type Announce, type Announcer } from "../../shared/announcer.js";

interface Announcement {
  /** The random id this server is looked up by. */
  readonly server: string;
  /** What a new device lists it as: made of that id, unless a person chose another. */
  readonly name: string;
  readonly port: number;
  readonly addresses: readonly string[];
}

/** What to say of a door that is to listen there: nothing while it is off, and of its addresses those that did open. */
export function placeToSay(reach: DoorState["reach"], missed: readonly string[]): Announcement | undefined {
  if (reach?.known === undefined) return undefined;
  const { known, port, addresses } = reach;
  return { server: known.server, name: known.name, port, addresses: addresses.filter((address) => !missed.includes(address)) };
}

/**
 * Says on the home network where the door is, so that a unit finds it once the address it was given is another's: DNS-SD
 * over multicast, under the server's random id for its name and its host's. Beside that it says what a new device lists it
 * as, which is that id again until a person chose a name: a neighbour learns that some door is here, and nothing else of
 * whose. It is a help and never needed: what goes wrong is one line, and the door runs on.
 */
export function openDoorAnnouncer(log: (line: string) => void, announce?: Announce, againMs?: number): Announcer<Announcement> {
  return openAnnouncer({
    announce,
    againMs,
    complain: (why) => log(`door: it cannot be found by looking on the network: ${why}`),
    serviceOf: ({ server, name, port, addresses }) => ({
      name: server,
      type: DOOR_SERVICE,
      port,
      hostname: `${server}.local`,
      txt: doorRecord({ name, asks: true, numbers: true }),
      restrictedAddresses: [...addresses],
    }),
  });
}

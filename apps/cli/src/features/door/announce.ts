import { isDeepStrictEqual } from "node:util";

import type { Responder } from "@homebridge/ciao";
import { DOOR_SERVICE, doorRecord, type DoorState } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { isLoopbackHostname } from "@tavi/node-kit";

/** How long a goodbye may keep the door from ending. */
const GOODBYE_MS = 1_000;
/** How soon it is tried again after it could not be said. */
const AGAIN_MS = 60_000;

interface Announcement {
  /** The random id this server is looked up by. */
  readonly server: string;
  /** What a new device lists it as: made of that id, unless a person chose another. */
  readonly name: string;
  readonly port: number;
  readonly addresses: readonly string[];
}

/** All that is said on the network. */
interface AnnouncedService {
  readonly name: string;
  readonly type: string;
  readonly port: number;
  readonly hostname: string;
  readonly txt: Readonly<Record<string, string>>;
  /** This computer's addresses it is said at, and as. */
  readonly restrictedAddresses: string[];
}
/** Begins to say it, and answers at once how to end that and say goodbye. Calls `failed` when it cannot be said, now or later. */
export type Announce = (service: AnnouncedService, failed: (error: unknown) => void) => () => Promise<void>;

interface DoorAnnouncer {
  /** Says where the door is from now on; nowhere, once there is nothing to say. */
  readonly say: (where: Announcement | undefined) => void;
  /** Says goodbye, and nothing after. */
  readonly close: () => Promise<void>;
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
export function openDoorAnnouncer(log: (line: string) => void, announce: Announce = announceOnNetwork, againMs = AGAIN_MS): DoorAnnouncer {
  let wanted: Announcement | undefined;
  let said: Announcement | undefined;
  let goodbye: (() => Promise<void>) | undefined;
  let closed = false;
  /** The last thing that went wrong with what is wanted: it is said once, however often it is tried. */
  let complaint = "";
  /** What was said last did not get out. */
  let broken = false;
  let again: NodeJS.Timeout | undefined;
  let turn = Promise.resolve();
  const settle = async (): Promise<void> => {
    if (!broken && isDeepStrictEqual(wanted, said)) return;
    broken = false;
    clearTimeout(again);
    const next = wanted;
    const before = goodbye;
    goodbye = undefined;
    said = next;
    // One that does not get out changes nothing: the network it was for may be the one that has gone.
    await before?.().catch(() => undefined);
    if (next === undefined) return;
    goodbye = announce(serviceOf(next), (error) => {
      if (said !== next) return;
      const line = `door: it cannot be found by looking on the network: ${errorMessage(error)}`;
      if (line !== complaint) log(line);
      complaint = line;
      broken = true;
      again = setTimeout(() => void follow(), againMs);
      again.unref();
    });
  };
  const follow = async (): Promise<void> => await (turn = turn.then(settle));
  return {
    say: (where) => {
      if (closed) return;
      // A door for boards simulated on this computer is nobody else's to find.
      const addresses = (where?.addresses ?? []).filter((address) => !isLoopbackHostname(address)).sort();
      const next = where === undefined || addresses.length === 0 ? undefined : { ...where, addresses };
      // What failed waits for its turn to be tried again.
      if (isDeepStrictEqual(next, wanted)) return;
      wanted = next;
      complaint = "";
      void follow();
    },
    close: async () => {
      closed = true;
      wanted = undefined;
      await follow();
      clearTimeout(again);
    },
  };
}

const serviceOf = ({ server, name, port, addresses }: Announcement): AnnouncedService => ({
  name: server,
  type: DOOR_SERVICE,
  port,
  hostname: `${server}.local`,
  txt: doorRecord({ name, asks: true }),
  restrictedAddresses: [...addresses],
});

function announceOnNetwork(service: AnnouncedService, failed: (error: unknown) => void): () => Promise<void> {
  let ended = false;
  let responder: Responder | undefined;
  const begin = async (): Promise<void> => {
    const { getResponder } = await import("@homebridge/ciao");
    if (ended) return;
    responder = getResponder({ interface: service.restrictedAddresses });
    const announced = responder.createService({ ...service, txt: { ...service.txt } });
    // Under another name than its id nobody finds it.
    announced.on("name-change", () => failed(new Error("another door on it has the id of this server")));
    // Until a probe gets out this neither ends nor fails; a goodbye ends it.
    await announced.advertise();
  };
  void begin().catch((error: unknown) => {
    if (!ended) failed(error);
  });
  return async () => {
    ended = true;
    let late: NodeJS.Timeout | undefined;
    await Promise.race([responder?.shutdown(), new Promise<void>((resolve) => (late = setTimeout(resolve, GOODBYE_MS)))]).finally(() =>
      clearTimeout(late),
    );
  };
}

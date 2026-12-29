import { isDeepStrictEqual } from "node:util";

import type { Responder } from "@homebridge/ciao";
import { errorMessage } from "@tavi/contracts/util";
import { isLoopbackHostname } from "@tavi/node-kit";

/** How long a goodbye may keep what is announced from ending. */
const GOODBYE_MS = 1_000;
/** How soon it is tried again after it could not be said. */
const AGAIN_MS = 60_000;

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

export interface Announcer<Where> {
  /** Says where it is from now on; nowhere, once there is nothing to say. */
  readonly say: (where: Where | undefined) => void;
  /** Says goodbye, and nothing after. */
  readonly close: () => Promise<void>;
}

export interface AnnouncerOptions<Where> {
  readonly serviceOf: (where: Where) => AnnouncedService;
  /** Told once of each thing that goes wrong, however often it is tried. */
  readonly complain: (why: string) => void;
  readonly announce?: Announce | undefined;
  readonly againMs?: number | undefined;
}

/**
 * Says on the home network where something of this server is: DNS-SD over multicast. It is a help and never needed: what goes
 * wrong is one line, and what is announced runs on.
 */
export function openAnnouncer<Where extends { readonly addresses: readonly string[] }>({
  serviceOf,
  complain,
  announce = announceOnNetwork,
  againMs = AGAIN_MS,
}: AnnouncerOptions<Where>): Announcer<Where> {
  let wanted: Where | undefined;
  let said: Where | undefined;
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
      const why = errorMessage(error);
      if (why !== complaint) complain(why);
      complaint = why;
      broken = true;
      again = setTimeout(() => void follow(), againMs);
      again.unref();
    });
  };
  const follow = async (): Promise<void> => await (turn = turn.then(settle));
  return {
    say: (where) => {
      if (closed) return;
      // What is for this computer alone is nobody else's to find.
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

function announceOnNetwork(service: AnnouncedService, failed: (error: unknown) => void): () => Promise<void> {
  let ended = false;
  let responder: Responder | undefined;
  const begin = async (): Promise<void> => {
    const { getResponder } = await import("@homebridge/ciao");
    if (ended) return;
    responder = getResponder({ interface: service.restrictedAddresses });
    const announced = responder.createService({ ...service, txt: { ...service.txt } });
    // Under another name than its id nobody finds it.
    announced.on("name-change", () => failed(new Error("another on it has the id of this server")));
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

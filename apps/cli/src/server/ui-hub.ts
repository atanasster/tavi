import type { SignInStateResult } from "@tavi/contracts";
import { serialLock } from "@tavi/node-kit";

import { servedHosts, type HubNetwork } from "../features/hub/hosts.js";

/**
 * The bridge at the addresses the owner says: opened when the hub is turned on, closed when it is turned off, changed
 * when this computer's own change, with nothing restarted. The owner is told where that came to.
 */

/** An address not up yet, or an owner that is not serving, is tried again this often. */
const RETRY_MS = 30_000;
/** An owner that went away is most often one that restarts: asked again this soon, then ever less often. */
const OWNER_RETRY_MS = 2_000;
/** How long the addresses outlast their owner. The hub can be turned off with none running, and nobody would say so here. */
const OWNER_AWAY_MS = 30_000;
/** Where something in front of the web UI, on this computer, passes its requests on to. */
const LOOPBACK = "127.0.0.1";
const NOWHERE: HubNetwork = { addresses: [], names: [], urls: [] };

export interface HubFollowerOptions {
  readonly origin: string;
  /** The state now; nothing when the owner cannot be asked. */
  readonly state: () => Promise<SignInStateResult | undefined>;
  readonly report: (revision: number, origins: readonly string[]) => Promise<void>;
  readonly serveOn: (network: HubNetwork) => Promise<readonly string[]>;
  readonly retryMs?: number;
  readonly ownerAwayMs?: number;
}

export interface HubFollower {
  /** The owner said something changed, or was reached again. */
  readonly look: () => void;
  readonly close: () => void;
}

export function followHub({
  origin,
  state,
  report,
  serveOn,
  retryMs = RETRY_MS,
  ownerAwayMs = OWNER_AWAY_MS,
}: HubFollowerOptions): HubFollower {
  const alone = serialLock();
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  let queued = false;
  /** The looks no owner answered since one last did, and how long they waited between them. */
  let unanswered = 0;
  let awayMs = 0;

  const lookIn = (ms: number): void => {
    clearTimeout(timer);
    if (closed) return;
    timer = setTimeout(look, ms);
    timer.unref();
  };

  const follow = async (): Promise<void> => {
    queued = false;
    if (closed) return;
    const now = await state();
    if (now === undefined) {
      // What is open stays open while the owner restarts: its pages say so, and come back with it.
      if (awayMs >= ownerAwayMs) await serveOn(NOWHERE);
      const wait = Math.min(OWNER_RETRY_MS * 2 ** unanswered, retryMs);
      unanswered += 1;
      awayMs += wait;
      return lookIn(wait);
    }
    unanswered = 0;
    awayMs = 0;
    const { port = 0, addresses = [], names = [], urls = [] } = now.reach ?? {};
    const network: HubNetwork = {
      // At the hub's port, whichever this bridge has for itself.
      addresses: urls.length === 0 ? addresses : [...addresses, LOOPBACK],
      names,
      urls,
      ...(now.reach === undefined ? {} : { port }),
    };
    const missed = await serveOn(network);
    const open = addresses.filter((address) => !missed.includes(address));
    // A name leads to this computer's addresses: with none of them open it leads nowhere.
    const served = servedHosts(origin, port, {
      port,
      addresses: open,
      names: open.length === 0 ? [] : names,
      urls: missed.includes(LOOPBACK) ? [] : urls,
    }).origins;
    await report(
      now.revision,
      [...served].filter((one) => one !== origin),
    );
    if (missed.length > 0) lookIn(retryMs);
  };

  /** Once more after the look under way, however often it is asked for. */
  function look(): void {
    if (queued || closed) return;
    queued = true;
    clearTimeout(timer);
    alone(follow).catch(() => lookIn(retryMs));
  }

  look();
  return {
    look,
    close: () => {
      closed = true;
      clearTimeout(timer);
    },
  };
}

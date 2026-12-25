import type { SignInStateResult } from "@tavi/contracts";
import { isLoopbackHostname, serialLock } from "@tavi/node-kit";
import { createTrustedProxies } from "@tavi/runtime";

import { servedHosts, type HubNetwork } from "../features/hub/hosts.js";
import { isTailnetUrl } from "../shared/address-ranges.js";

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
    const { port = 0, addresses = [], names = [], urls = [], proxies = [] } = now.reach ?? {};
    // What is in front of it on this computer finds it at the loopback address; from elsewhere it finds the others.
    const fromHere = createTrustedProxies(proxies).trusts(LOOPBACK);
    const fromElsewhere = proxies.some((proxy) => !isLoopbackHostname(proxy));
    const network: HubNetwork = {
      // At the hub's port, whichever this bridge has for itself.
      addresses: fromHere ? [...addresses, LOOPBACK] : addresses,
      names,
      urls,
      proxies,
      ...(now.reach === undefined ? {} : { port }),
    };
    const missed = await serveOn(network);
    const open = addresses.filter((address) => !missed.includes(address));
    // A name leads to this computer's addresses: with none of them open it leads nowhere.
    const served = servedHosts(origin, port, {
      port,
      addresses: open,
      names: open.length === 0 ? [] : names,
      // Tailscale is on this computer; the household's own proxy where it was said to be.
      urls: urls.filter((url) => (fromElsewhere && !isTailnetUrl(url) ? open.length > 0 : !missed.includes(LOOPBACK))),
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

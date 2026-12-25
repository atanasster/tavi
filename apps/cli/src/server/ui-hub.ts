import type { SignInStateResult } from "@tavi/contracts";
import { isLoopbackHostname } from "@tavi/node-kit";
import { createTrustedProxies } from "@tavi/runtime";

import { servedHosts, type HubNetwork } from "../features/hub/hosts.js";
import { isTailnetUrl } from "../shared/address-ranges.js";
import { followOwner, type OwnerFollower } from "./follow-owner.js";

/**
 * The bridge at the addresses the owner says: opened when the hub is turned on, closed when it is turned off, changed
 * when this computer's own change, with nothing restarted. The owner is told where that came to.
 */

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

export function followHub({ origin, state, report, serveOn, retryMs, ownerAwayMs }: HubFollowerOptions): OwnerFollower {
  const act = async ({ reach, revision }: SignInStateResult): Promise<boolean> => {
    const { port = 0, addresses = [], names = [], urls = [], proxies = [] } = reach ?? {};
    // What is in front of it on this computer finds it at the loopback address; from elsewhere it finds the others.
    const fromHere = createTrustedProxies(proxies).trusts(LOOPBACK);
    const fromElsewhere = proxies.some((proxy) => !isLoopbackHostname(proxy));
    const network: HubNetwork = {
      // At the hub's port, whichever this bridge has for itself.
      addresses: fromHere ? [...addresses, LOOPBACK] : addresses,
      names,
      urls,
      proxies,
      ...(reach === undefined ? {} : { port }),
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
      revision,
      [...served].filter((one) => one !== origin),
    );
    return missed.length === 0;
  };
  return followOwner({ state, act, away: async () => void (await serveOn(NOWHERE)), retryMs, ownerAwayMs });
}

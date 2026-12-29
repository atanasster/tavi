import { PAGE_SERVICE } from "@tavi/contracts";

import { openAnnouncer, type Announce, type Announcer } from "../../shared/announcer.js";

export interface AnnouncedPage {
  /** The random id this server is known by, as its door is. */
  readonly server: string;
  readonly port: number;
  readonly addresses: readonly string[];
}

/**
 * Says on the home network where the web UI is, so that the phone app finds it and nobody types its address. It names
 * nothing of the household: what the home is called, the app asks at that address.
 */
export const openPageAnnouncer = (log: (line: string) => void, announce?: Announce, againMs?: number): Announcer<AnnouncedPage> =>
  openAnnouncer({
    announce,
    againMs,
    complain: (why) => log(`ui: the phone app cannot find it by looking on the network: ${why}`),
    serviceOf: ({ server, port, addresses }) => ({
      name: server,
      type: PAGE_SERVICE,
      port,
      // Not the door's: that is another process, and each would take the other's for a stranger with its name.
      hostname: `${server}-ui.local`,
      txt: { txtvers: "1" },
      restrictedAddresses: [...addresses],
    }),
  });

import { keyedError } from "@tavi/contracts";
import { isLoopbackHostname } from "@tavi/node-kit";

/**
 * Where a provider sends the browser back to after a sign-in started from a page: the address that page was loaded
 * from, as the web bridge says it. A provider takes this computer's own address or an https one, and a client made for
 * a desktop app (`atHostOnly`) only the first. A page on a plain http address of the network is told where to finish
 * instead, before the provider refuses it.
 */
export function returnAddress(origin: string, sign: { readonly app: string; readonly atHostOnly: boolean }): string {
  const { protocol, hostname } = new URL(origin);
  if (protocol === "http:" ? isLoopbackHostname(hostname) : !sign.atHostOnly) return origin;
  throw keyedError("UNSUPPORTED", sign.atHostOnly ? "error.oauth.finishAtHost" : "error.oauth.finishElsewhere", { app: sign.app });
}

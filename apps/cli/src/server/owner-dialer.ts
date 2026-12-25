import { nodeScheduler, openConnection, openSocket, readOwner, type Connection } from "@tavi/client/node";
import { IPC_PROTOCOL_VERSION } from "@tavi/contracts";
import { assertPipeOwnedHere, privacyProblem } from "@tavi/node-kit";

/** The owner a process beside it reaches, as it dials one; a test substitutes its own. */
export type OwnerDialer = () => Promise<Connection | undefined>;

export interface DiscoveryDialerOptions {
  /** Who dials: `tavi ui`, whose requests may be a page's, or `tavi door serve`, whose are its own. */
  readonly as?: "ui" | "door";
  /** Hears why there is no owner to speak to. */
  readonly log?: (line: string) => void;
  /** The owner came back speaking another IPC protocol. */
  readonly onOtherProtocol?: () => void;
}

/** The owner of `dataDirectory`, read from discovery afresh, over its socket. */
export function discoveryDialer(
  dataDirectory: string,
  { as = "ui", log = () => undefined, onOtherProtocol = () => undefined }: DiscoveryDialerOptions = {},
): OwnerDialer {
  /** The owner last said to speak another protocol: said once, however often it is dialled. */
  let said: string | undefined;
  return async () => {
    const address = readOwner(dataDirectory, { privacyProblem });
    if (address === undefined) return undefined;
    if (address.protocolVersion !== IPC_PROTOCOL_VERSION) {
      if (said !== address.sessionId)
        log(`${as}: the owner speaks IPC protocol ${address.protocolVersion}, this process ${IPC_PROTOCOL_VERSION}: restart one of them`);
      said = address.sessionId;
      onOtherProtocol();
      return undefined;
    }
    // On Windows: the pipe must be this account's before the cookie goes to it.
    const transport = await openSocket(address.endpoint, { verify: assertPipeOwnedHere });
    // The bridge says so in the hello: the owner holds what a page asks of it to a stricter rule.
    return openConnection(transport, address, { scheduler: nodeScheduler, ...(as === "ui" ? { client: "bridge" } : {}) });
  };
}

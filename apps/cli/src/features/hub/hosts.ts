import { isIPv6 } from "node:net";

/** Where the web UI is served besides the address it always has. */
export interface HubNetwork {
  /** The port it is served at there: the web UI's own unless said. */
  readonly port?: number;
  /** Addresses of this computer to listen on, at that port. */
  readonly addresses: readonly string[];
  /** Names this computer is reached by, at that port: `study.local`, a tailnet's name for it. */
  readonly names: readonly string[];
  /** The https origins something in front of it answers on, and passes on with their `Host`. */
  readonly urls: readonly string[];
}

/** The web UI's own address alone. */
const NO_NETWORK: HubNetwork = { addresses: [], names: [], urls: [] };

export interface ServedHosts {
  /** Every origin a page may be loaded from. */
  readonly origins: ReadonlySet<string>;
  /** Hosts whose plain origin gave way to an https one at the same port: a `Host` cannot tell the two apart. */
  readonly replaced: readonly string[];
  /**
   * The origin of a page asked for with this `Host` header, or nothing for a host that is not served: a name somebody
   * else points at this computer is such a one, however it resolves. `onNetwork`, the request came in on one of the
   * network's addresses, where the address only this computer can reach is no answer.
   */
  readonly originOf: (host: string | undefined, onNetwork: boolean) => string | undefined;
}

/** An origin as a browser says it, or nothing for what is not one. */
function originFrom(url: string): URL | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  return parsed.host === "" || parsed.origin === "null" ? undefined : parsed;
}

/** The hosts the web UI answers to: `own`, the origin it always has, and the network's. */
export function servedHosts(own: string, ownPort: number, network: HubNetwork = NO_NETWORK): ServedHosts {
  const port = network.port ?? ownPort;
  const ownHost = new URL(own).host;
  const byHost = new Map<string, string>();
  const replaced: string[] = [];
  const onPort = (host: string): string => `http://${host}:${String(port)}`;
  for (const url of [
    ...network.addresses.map((address) => onPort(isIPv6(address) ? `[${address}]` : address)),
    ...network.names.map(onPort),
    ...network.urls.filter((given) => given.startsWith("https://")),
  ]) {
    const parsed = originFrom(url);
    if (parsed === undefined || parsed.host === ownHost) continue;
    if ((byHost.get(parsed.host) ?? parsed.origin) !== parsed.origin) replaced.push(parsed.host);
    byHost.set(parsed.host, parsed.origin);
  }
  return {
    origins: new Set([own, ...byHost.values()]),
    replaced,
    originOf: (host, onNetwork) => {
      const asked = host?.toLowerCase();
      if (asked === undefined) return undefined;
      return asked === ownHost ? (onNetwork ? undefined : own) : byHost.get(asked);
    },
  };
}

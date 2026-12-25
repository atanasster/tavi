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
  /** Where that is, as addresses and ranges: only a request from there is asked at one of `urls`. */
  readonly proxies?: readonly string[];
}

/**
 * How a request came in: from this computer, on one of the network's addresses, or from what is in front of the web UI.
 */
export type Arrival = "here" | "network" | "proxy";

/** The web UI's own address alone. */
const NO_NETWORK: HubNetwork = { addresses: [], names: [], urls: [] };

export interface ServedHosts {
  /** Every origin a page may be loaded from. */
  readonly origins: ReadonlySet<string>;
  /**
   * The origin of a page asked for with this `Host` header, or nothing for a host that is not served: a name somebody
   * else points at this computer is such a one, however it resolves. The address only this computer can reach is no
   * answer on the network, and an https origin is one only for what is in front of it: anybody can name its host.
   */
  readonly originOf: (host: string | undefined, arrival: Arrival) => string | undefined;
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
  const onPort = (host: string): string => `http://${host}:${String(port)}`;
  const byHost = (urls: readonly string[]): ReadonlyMap<string, string> =>
    new Map(urls.flatMap((url) => originFrom(url) ?? []).map(({ host, origin }) => [host, origin]));
  const plain = byHost([
    ...network.addresses.map((address) => onPort(isIPv6(address) ? `[${address}]` : address)),
    ...network.names.map(onPort),
  ]);
  const proxied = byHost(network.urls.filter((url) => url.startsWith("https://")));
  return {
    origins: new Set([own, ...plain.values(), ...proxied.values()]),
    originOf: (host, arrival) => {
      const asked = host?.toLowerCase();
      if (asked === undefined) return undefined;
      if (arrival === "proxy") return proxied.get(asked);
      return asked === ownHost ? (arrival === "here" ? own : undefined) : plain.get(asked);
    },
  };
}

import { hostname, networkInterfaces } from "node:os";

import { runCommand } from "../doctor/board.js";
import { isHomeNetwork, isNear, isOneOf, isTailnet, isUniqueLocal, isWithin } from "../../shared/address-ranges.js";

/** The addresses this computer is reached at on a home network: what the hub listens on, and what a person is told. */

export interface HostAddresses {
  readonly interfaces: () => ReturnType<typeof networkInterfaces>;
  readonly hostname: () => string | Promise<string>;
}

/** The name a Mac answers to on the network is its own setting, and not always its host name: a router may give it another. */
async function macName(): Promise<string> {
  return (await runCommand("/usr/sbin/scutil", ["--get", "LocalHostName"]))?.trim() || hostname();
}

export const HOST_ADDRESSES: HostAddresses = {
  interfaces: networkInterfaces,
  hostname: process.platform === "darwin" ? macName : hostname,
};

/** Interfaces no other device of the home is behind, by the names their makers give them: containers', virtual machines' and tunnels'. */
const INNER_INTERFACE =
  /^(?:docker|br-|veth|virbr|vmnet|vboxnet|vnet|bridge|cni|flannel|podman|lxc|lxd|utun|tun|tap|wg|ppp|tailscale|zt|vEthernet|cscotun|gpd|nordlynx|proton)|VMware|VirtualBox|VPN/iu;
/** An address alone on its network: a tunnel's end. */
const NO_NEIGHBOURS = "255.255.255.255";

/** Whether an address may be served on: the page is plain http, so one the internet reaches is not. */
export const isPrivateAddress = (address: string): boolean => isHomeNetwork(address) || isUniqueLocal(address) || isTailnet(address);

/**
 * Whether something else may be at `address` on the home's own networks, which may be several. An IPv6 that the internet knows
 * is one of them only beside one of this computer's.
 */
export function isBeside(address: string, { interfaces }: Pick<HostAddresses, "interfaces"> = HOST_ADDRESSES): boolean {
  const all = Object.entries(interfaces());
  if (isOneOf(all.flatMap(([, entries]) => (entries ?? []).map((one) => one.address)))(address)) return false;
  if (isNear(address)) return true;
  const own = all.flatMap(([name, entries]) => (INNER_INTERFACE.test(name) ? [] : (entries ?? [])));
  return (
    !isTailnet(address) &&
    own.some(({ cidr, family, internal }) => family === "IPv6" && !internal && cidr !== null && isWithin(cidr)(address))
  );
}

/** This computer's addresses on home networks, in the order it lists them. */
export function homeAddresses(host: HostAddresses): readonly string[] {
  const found = Object.entries(host.interfaces()).flatMap(([name, entries]) =>
    INNER_INTERFACE.test(name)
      ? []
      : (entries ?? []).flatMap(({ address, internal, netmask }) =>
          !internal && netmask !== NO_NEIGHBOURS && isHomeNetwork(address) ? [address] : [],
        ),
  );
  return [...new Set(found)];
}

/** The name other devices on a home network find this computer by (mDNS), when its own name can be one. */
export async function homeName(host: HostAddresses): Promise<string | undefined> {
  const label = (await host.hostname()).toLowerCase().split(".")[0] ?? "";
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label) && label !== "localhost" ? `${label}.local` : undefined;
}

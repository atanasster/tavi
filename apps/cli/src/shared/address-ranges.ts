import { BlockList, isIP } from "node:net";

/** Which kind of network an address belongs to. */

function ranges(...entries: readonly string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = "", bits] = entry.split("/");
    list.addSubnet(address, Number(bits), isIP(address) === 4 ? "ipv4" : "ipv6");
  }
  return (address) => isIP(address) !== 0 && list.check(address, isIP(address) === 4 ? "ipv4" : "ipv6");
}

/** Whether an address is in this one range: "192.168.1.0/24". */
export const isWithin = (range: string): ((address: string) => boolean) => ranges(range);
/** Whether an address is one of these, however it is written. */
export const isOneOf = (addresses: readonly string[]): ((address: string) => boolean) =>
  ranges(...addresses.map((address) => `${address}/${isIP(address) === 4 ? "32" : "128"}`));
/** Addresses Tailscale gives a tailnet's machines. */
export const isTailnet = ranges("100.64.0.0/10", "fd7a:115c:a1e0::/48");
/** Whether only a tailnet's own devices open `url`: at such an address, or a name of Tailscale's. */
export function isTailnetUrl(url: string): boolean {
  const hostname = new URL(url).hostname.replace(/^\[|\]$/gu, "");
  return hostname.endsWith(".ts.net") || isTailnet(hostname);
}
/** Addresses a home router hands out. */
export const isHomeNetwork = ranges("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16");
/** IPv6's like them. */
export const isUniqueLocal = ranges("fc00::/7");
/** Addresses good on one cable or Wi-Fi only. */
export const isLinkLocal = ranges("169.254.0.0/16", "fe80::/10");
/** On the home's own network, or a cable to this computer. Not what is further away, a tailnet's computers with it: whoever asks would reach it as this computer does. */
export const isNear = (address: string): boolean =>
  !isTailnet(address) && (isHomeNetwork(address) || isUniqueLocal(address) || isLinkLocal(address));

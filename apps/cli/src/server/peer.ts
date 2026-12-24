import { BlockList, isIP } from "node:net";

import type { SignInDevice, SignInVia } from "@tavi/contracts";
import { isLoopbackHostname, plainAddress } from "@tavi/node-kit";
import { failureKeyOf } from "@tavi/runtime";

/** What the bridge can say of a browser it has not met: how it reached Tavi, and what it calls itself. None of it is proof of anything. */

function ranges(...entries: readonly string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = "", bits] = entry.split("/");
    list.addSubnet(address, Number(bits), isIP(address) === 4 ? "ipv4" : "ipv6");
  }
  return (address) => isIP(address) !== 0 && list.check(address, isIP(address) === 4 ? "ipv4" : "ipv6");
}
/** Addresses Tailscale gives a tailnet's machines. */
const isTailnet = ranges("100.64.0.0/10", "fd7a:115c:a1e0::/48");
const isPrivate = ranges("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "fc00::/7", "fe80::/10");

/** The network a request came over, by the address it came from. */
export function viaOf(address: string): SignInVia {
  const plain = plainAddress(address);
  if (isLoopbackHostname(plain)) return "loopback";
  if (isTailnet(plain)) return "tailscale";
  return isPrivate(plain) ? "lan" : "public";
}

/** Whom an address is counted as: one household on IPv6 holds a /64 of them, and could use a new one for every try. */
export const countedAs = (address: string): string => failureKeyOf(plainAddress(address));

/** Each browser by what only it, or the ones listed after it, puts in its user agent. */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//u, "Edge"],
  [/\b(?:OPR|OPiOS|OPT)\//u, "Opera"],
  [/\bSamsungBrowser\//u, "Samsung Internet"],
  [/\bVivaldi\//u, "Vivaldi"],
  [/\b(?:Firefox|FxiOS)\//u, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//u, "Chrome"],
  [/\bSafari\//u, "Safari"],
];
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/u, "iPhone"],
  [/\biPad\b/u, "iPad"],
  [/\bAndroid\b/u, "Android"],
  [/\bCrOS\b/u, "Chromebook"],
  [/\bWindows\b/u, "Windows"],
  [/\bMac(?:intosh| OS X)\b/u, "Mac"],
  [/\bLinux\b/u, "Linux"],
];
const nameIn = (names: readonly (readonly [RegExp, string])[], userAgent: string): string | undefined =>
  names.find(([mark]) => mark.test(userAgent))?.[1];

/** What a person recognises a device by: "Safari on iPhone". */
export function deviceLabel(userAgent: string | undefined): string {
  const given = userAgent ?? "";
  const browser = nameIn(BROWSERS, given) ?? "Browser";
  const system = nameIn(SYSTEMS, given);
  return system === undefined ? browser : `${browser} on ${system}`;
}

export const deviceOf = (userAgent: string | undefined, address: string): SignInDevice => ({
  label: deviceLabel(userAgent),
  via: viaOf(address),
});

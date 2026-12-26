import type { IncomingMessage } from "node:http";

import type { SignInDevice, SignInVia } from "@tavi/contracts";
import { isLoopbackHostname, plainAddress } from "@tavi/node-kit";
import { clientAddressOf, failureKeyOf, type TrustedProxies } from "@tavi/runtime";

import { isHomeNetwork, isLinkLocal, isTailnet, isTailnetUrl, isUniqueLocal } from "../shared/address-ranges.js";

/** What the bridge can say of a browser it has not met: how it reached Tavi, and what it calls itself. None of it is proof of anything. */

/** The network a request came over, by the address it came from. */
export function viaOf(address: string): SignInVia {
  const plain = plainAddress(address);
  if (isLoopbackHostname(plain)) return "loopback";
  if (isTailnet(plain)) return "tailscale";
  return isHomeNetwork(plain) || isUniqueLocal(plain) || isLinkLocal(plain) ? "lan" : "public";
}

/**
 * Whom an address is counted as: one household on IPv6 holds a /64 of them, and could use a new one for every try. A
 * tailnet's devices have one each, all in the same /64.
 */
export function countedAs(address: string): string {
  const plain = plainAddress(address);
  return isTailnet(plain) ? plain : failureKeyOf(plain);
}

/** Who is at the other end of a request. */
export interface Peer {
  /** The browser's own, where what passed the request on named it; else whoever connected. */
  readonly address: string;
  readonly via: SignInVia;
}

/** What says that a request was passed on. */
const FORWARDED = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded"] as const;

/** Whether something trusted in front of the web UI passed a request on; from anybody else the headers say nothing. */
export const isForwarded = (request: IncomingMessage, proxies: TrustedProxies): boolean =>
  proxies.trusts(request.socket.remoteAddress ?? "") && FORWARDED.some((header) => request.headers[header] !== undefined);

/** Who made a request for a page of `origin`. */
export function peerOf(request: IncomingMessage, proxies: TrustedProxies, origin: string | undefined): Peer {
  const connected = request.socket.remoteAddress ?? "";
  if (!proxies.trusts(connected)) return { address: connected, via: viaOf(connected) };
  const address = clientAddressOf(request, proxies.trusts);
  const said = [request.headers["x-forwarded-for"] ?? []].flat().join(",").split(",").at(-1)?.trim();
  // Passed on by something that did not say for whom: the address asked at tells as much as can be told.
  if (said !== address && origin?.startsWith("https://") === true) return { address, via: isTailnetUrl(origin) ? "tailscale" : "public" };
  return { address, via: viaOf(address) };
}

/** Each browser by what only it, or the ones listed after it, puts in its user agent. */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  // The phone app, in its own words before its web view's.
  [/^TaviApp\//u, "Tavi app"],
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

export const deviceOf = (userAgent: string | undefined, via: SignInVia): SignInDevice => ({ label: deviceLabel(userAgent), via });

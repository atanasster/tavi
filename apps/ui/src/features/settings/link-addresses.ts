/**
 * Where a link's address can be opened: wherever the household's own proxy is reached, on a device in its Tailscale, at
 * home, or on this computer alone.
 */
export type Reach = "own" | "tailscale" | "home" | "here";

export interface LinkAddress {
  readonly reach: Reach;
  /** An origin: `http://192.168.1.20:8790`. */
  readonly url: string;
}

/** Tailscale's own addresses and names: 100.64.0.0/10, its IPv6 prefix, and `*.ts.net`. */
const TAILNET = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^\[fd7a:115c:a1e0:|\.ts\.net$/u;
const HERE = /^(?:localhost|127\.|\[::1\])/u;

const reachOf = (url: string): Reach => {
  const { hostname, protocol } = new URL(url);
  if (TAILNET.test(hostname)) return "tailscale";
  if (HERE.test(hostname)) return "here";
  return protocol === "https:" ? "own" : "home";
};

/** A name that is looked up by asking the home network itself (mDNS), which many phones and some routers do not do. */
const ASKED_OF_THE_NETWORK = /\.local$/u;

/**
 * An https address before a plain one: it opens in more places, with the microphone and the camera. The household's own
 * first. A `.local` name comes last: it may open where this page is read and nowhere the link is sent.
 */
const rankOf = (url: string): number => (url.startsWith("https:") ? (reachOf(url) === "own" ? 0 : 1) : isByName(url) ? 3 : 2);

/** `url` names its computer, and is found only where the network answers for such names. */
export const isByName = (url: string): boolean => ASKED_OF_THE_NETWORK.test(new URL(url).hostname);

/** `url` is a number on the home network. */
export const isHomeNumber = (url: string): boolean => reachOf(url) === "home" && !isByName(url);

/** By how many devices open it: the household's own https address, a number at home, Tailscale's, a name asked of the network. */
const devicesRankOf = (url: string): number => (isByName(url) ? 3 : { own: 0, home: 1, tailscale: 2, here: 4 }[reachOf(url)]);

/** Those that open on the most devices first: what a code that is scanned should carry. */
export const surestFirst = (urls: readonly string[]): readonly string[] =>
  urls.toSorted((one, other) => devicesRankOf(one) - devicesRankOf(other));

/**
 * The addresses a link can carry, one for each place it opens: https first, then the page's own, since it works for
 * whoever reads it, then the ones the owner gave, and a `.local` name only where there is no address in numbers. This computer's own is one only when there is no other.
 */
export function linkAddresses(origin: string, urls: readonly string[]): readonly LinkAddress[] {
  const found = new Map<Reach, string>();
  for (const url of [origin, ...urls].toSorted((one, other) => rankOf(one) - rankOf(other)))
    if (!found.has(reachOf(url))) found.set(reachOf(url), url);
  if (found.size > 1) found.delete("here");
  return [...found].map(([reach, url]) => ({ reach, url }));
}

/** Where a link's address can be opened: at home, on a device in the household's Tailscale, or on this computer alone. */
export type Reach = "home" | "tailscale" | "here";

export interface LinkAddress {
  readonly reach: Reach;
  /** An origin: `http://192.168.1.20:8790`. */
  readonly url: string;
}

/** Tailscale's own addresses and names: 100.64.0.0/10, its IPv6 prefix, and `*.ts.net`. */
const TAILNET = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^\[fd7a:115c:a1e0:|\.ts\.net$/u;
const HERE = /^(?:localhost|127\.|\[::1\])/u;

const reachOf = (url: string): Reach => {
  const { hostname } = new URL(url);
  return TAILNET.test(hostname) ? "tailscale" : HERE.test(hostname) ? "here" : "home";
};

/**
 * The addresses a link can carry, one for each place it opens: the page's own first, since it works for whoever reads
 * it, then the ones the owner gave. This computer's own is one only when there is no other.
 */
export function linkAddresses(origin: string, urls: readonly string[]): readonly LinkAddress[] {
  const found = new Map<Reach, string>();
  for (const url of [origin, ...urls]) if (!found.has(reachOf(url))) found.set(reachOf(url), url);
  if (found.size > 1) found.delete("here");
  return [...found].map(([reach, url]) => ({ reach, url }));
}

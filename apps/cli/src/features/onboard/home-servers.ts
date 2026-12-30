import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";

import { MODEL_PROVIDER_PRESETS, TaviError, isLocalEndpoint, type HomeServer } from "@tavi/contracts";
import { readJsonBody } from "../../shared/json-body.js";

/**
 * Model servers on other computers at home, for a computer that runs none well (a Raspberry Pi): looked for on the
 * home's own network when the person asks, or given by name or address. Only the ports the three known servers listen
 * on are asked, with the question any of their clients asks first: which models are there.
 */

const LOCAL_PRESETS = MODEL_PROVIDER_PRESETS.filter((preset) => preset.localOnly && preset.baseUrl !== "").map((preset) => ({
  id: preset.id,
  port: Number(new URL(preset.baseUrl).port),
}));

/** A computer at home answers in a few milliseconds, or in some tens over Wi-Fi. */
const FIND_MS = 700;
/** An address the person gave may be asleep or slow: it is worth more of a wait. */
const ASK_MS = 5_000;
const AT_ONCE = 64;

export interface HomeServerDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly interfaces?: typeof networkInterfaces;
  /** The addresses a name stands for. */
  readonly resolve?: (host: string) => Promise<readonly string[]>;
}

/** A name only the home's own network, or a private one between a person's computers, gives out; and an address in numbers. */
const HOME_NAME = /\.(?:local|lan|home|internal|home\.arpa|ts\.net)$|^[\d.]+$/iu;

/** An address only a home or office network uses: nothing on the internet is ever asked. */
export function isHomeAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^::ffff:/u, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(ip);
  if (v4 !== null) {
    const [a = 0, b = 0, c = 0, d = 0] = v4.slice(1).map(Number);
    if ([a, b, c, d].some((part) => part > 255)) return false;
    // The last is what private networks between a person's own computers (Tailscale) are given.
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return /^f[cd][0-9a-f]{2}:/u.test(ip) || /^fe[89ab][0-9a-f]:/u.test(ip);
}

/** The other addresses of each home network this computer is on: its last part only, as a home's router gives them out. */
function neighbours(interfaces: ReturnType<typeof networkInterfaces>): readonly string[] {
  const own = Object.values(interfaces)
    .flatMap((entries) => entries ?? [])
    // A tunnel's end has no neighbours, and 100.64 is a private network's between computers anywhere, or an internet provider's.
    .filter(
      (entry) =>
        !entry.internal &&
        entry.family === "IPv4" &&
        entry.netmask !== "255.255.255.255" &&
        isHomeAddress(entry.address) &&
        !/^(?:169\.254|100)\./u.test(entry.address),
    );
  const mine = new Set(own.map((entry) => entry.address));
  const nets = new Set(own.map((entry) => entry.address.slice(0, entry.address.lastIndexOf("."))));
  // A computer with containers on it is on many networks: the first few are the home's.
  return [...nets]
    .slice(0, 4)
    .flatMap((net) => Array.from({ length: 254 }, (_, at) => `${net}.${String(at + 1)}`).filter((ip) => !mine.has(ip)));
}

/** The models a server at `origin` lists, or undefined when none answers there. */
async function modelsAt(fetch: typeof globalThis.fetch, origin: string, timeoutMs: number): Promise<number | undefined> {
  try {
    // Never followed elsewhere: only the address asked may answer.
    const response = await fetch(`${origin}/v1/models`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const data = ((await readJsonBody(response)) as { readonly data?: unknown } | null)?.data;
    return Array.isArray(data) ? data.length : undefined;
  } catch {
    return undefined;
  }
}

/** The model servers on this computer's home networks, those with models first. */
export async function findHomeServers(deps: HomeServerDependencies): Promise<readonly HomeServer[]> {
  const asks = neighbours((deps.interfaces ?? networkInterfaces)()).flatMap((host) => LOCAL_PRESETS.map((preset) => ({ host, ...preset })));
  const found: HomeServer[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, asks.length) }, async () => {
      for (let ask = asks[next++]; ask !== undefined; ask = asks[next++]) {
        const address = `http://${ask.host}:${String(ask.port)}`;
        const models = await modelsAt(deps.fetch, address, FIND_MS);
        if (models !== undefined) found.push({ address, preset: ask.id, models });
      }
    }),
  );
  return found
    .toSorted((a, b) => Number(b.models > 0) - Number(a.models > 0) || a.address.localeCompare(b.address, "en", { numeric: true }))
    .slice(0, 20);
}

/**
 * The model server at an address as a person writes it (`192.168.1.20`, `studio.local`, `http://studio:11434/v1`):
 * at its port, or at the first of the known ones that answers. Refused when it is not on a home network.
 */
export async function homeServerAt(deps: HomeServerDependencies, written: string): Promise<HomeServer> {
  const text = written.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//iu.test(text) ? text : `http://${text}`);
  } catch {
    throw new TaviError("INVALID_INPUT", "that is not an address");
  }
  if (
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !["", "/", "/v1", "/v1/"].includes(url.pathname)
  )
    throw new TaviError("INVALID_INPUT", "that is not an address");
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const resolve = deps.resolve ?? (async (name) => (await lookup(name, { all: true })).map((entry) => entry.address));
  const addresses = await resolve(host).catch(() => [] as readonly string[]);
  if (addresses.length === 0) throw new TaviError("NOT_FOUND", "no computer has that name here");
  // This computer itself is as near as an address gets.
  if (!isLocalEndpoint(url.origin) && !addresses.every(isHomeAddress))
    throw new TaviError("NOT_AUTHORIZED", "that address is not on your home network");
  // Whoever keeps a name of the internet's could have it lead elsewhere tomorrow: the address it leads to now is used in its place.
  const [address = ""] = addresses;
  const named = url.protocol === "http:" && host.includes(".") && !HOME_NAME.test(host) && address !== host;
  if (named) url.hostname = address.includes(":") ? `[${address}]` : address;
  const known = LOCAL_PRESETS.map((preset) => ({ origin: `${url.protocol}//${url.hostname}:${String(preset.port)}`, id: preset.id }));
  const given =
    url.port === ""
      ? // With its scheme written out, the usual port may be meant: a proxy in front of the server.
        [...known, ...(/^https?:\/\//iu.test(text) ? [{ origin: url.origin, id: "custom" }] : [])]
      : [{ origin: url.origin, id: known.find((preset) => preset.origin === url.origin)?.id ?? "custom" }];
  const answers = await Promise.all(
    given.map(async ({ origin, id }) => ({ origin, id, models: await modelsAt(deps.fetch, origin, ASK_MS) })),
  );
  const answer = answers.toSorted((a, b) => (b.models ?? -1) - (a.models ?? -1))[0];
  if (answer?.models === undefined) throw new TaviError("UNAVAILABLE", "no model server answers there");
  return { address: answer.origin, preset: answer.id, models: answer.models };
}

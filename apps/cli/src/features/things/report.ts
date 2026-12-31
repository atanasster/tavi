import { setTimeout } from "node:timers/promises";

import type { HomeThings } from "./owner.js";
import type { MatterWays } from "./matter.js";

/** How the home's lights and plugs are reached, as `tavi doctor` says it: numbers alone, and no name of a thing. */
export interface ThingsReport {
  readonly ways: readonly {
    readonly by: string;
    readonly isDown: boolean;
    readonly why?: string;
    readonly things: number;
    /** Those that did not answer the last time. */
    readonly away: number;
  }[];
  /** Whether Tavi's own server has Bluetooth, where it runs. */
  readonly hasBluetooth?: boolean;
  /** Whether this computer is on a network by IPv6, which is how what speaks Matter is reached. */
  readonly hasIpv6: boolean;
  /** Whether what is said to everybody on one of those is heard, by which things are found. */
  readonly hasMulticast: boolean;
}

const reports = new WeakMap<object, () => Promise<ThingsReport | undefined>>();
export const reportThings = (runtime: object, report: () => Promise<ThingsReport | undefined>): void => void reports.set(runtime, report);
/** Undefined where the home has no way for things to come in, and where no owner runs. */
export const thingsReport = async (runtime: object): Promise<ThingsReport | undefined> => await reports.get(runtime)?.();

/** The longest a server is waited for that has just gone. */
const ABOUT_MS = 2_000;

export async function reportOf(
  things: Pick<HomeThings, "ways">,
  matter: Pick<MatterWays, "about">,
  checks?: { readonly networks: () => readonly string[]; readonly hears: (names: readonly string[]) => Promise<boolean> },
): Promise<ThingsReport | undefined> {
  const ways = things.ways();
  if (ways.length === 0) return undefined;
  const about = await Promise.race([matter.about().catch(() => undefined), setTimeout(ABOUT_MS, undefined, { ref: false })]);
  const { hearsAnybody, onIpv6 } = await import("./checks.js");
  const { networks, hears } = checks ?? { networks: onIpv6, hears: hearsAnybody };
  const names = networks();
  return {
    ways,
    ...(about === undefined ? {} : { hasBluetooth: about.hasBluetooth }),
    hasIpv6: names.length > 0,
    hasMulticast: await hears(names),
  };
}

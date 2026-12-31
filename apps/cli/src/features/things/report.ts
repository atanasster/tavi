import { networkInterfaces } from "node:os";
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
}

const reports = new WeakMap<object, () => Promise<ThingsReport | undefined>>();
export const reportThings = (runtime: object, report: () => Promise<ThingsReport | undefined>): void => void reports.set(runtime, report);
/** Undefined where the home has no way for things to come in, and where no owner runs. */
export const thingsReport = async (runtime: object): Promise<ThingsReport | undefined> => await reports.get(runtime)?.();

const onIpv6 = (interfaces: ReturnType<typeof networkInterfaces>): boolean =>
  Object.values(interfaces).some((addresses) => addresses?.some(({ family, internal }) => family === "IPv6" && !internal) === true);

/** The longest a server is waited for that has just gone. */
const ABOUT_MS = 2_000;

export async function reportOf(
  things: Pick<HomeThings, "ways">,
  matter: Pick<MatterWays, "about">,
  interfaces = networkInterfaces(),
): Promise<ThingsReport | undefined> {
  const ways = things.ways();
  if (ways.length === 0) return undefined;
  const about = await Promise.race([matter.about().catch(() => undefined), setTimeout(ABOUT_MS, undefined, { ref: false })]);
  return { ways, ...(about === undefined ? {} : { hasBluetooth: about.hasBluetooth }), hasIpv6: onIpv6(interfaces) };
}

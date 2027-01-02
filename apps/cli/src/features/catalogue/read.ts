import {
  capabilityAt,
  CHARGING,
  healthFigureAt,
  homeFactOf,
  isColoured,
  isThingTrait,
  partSensorId,
  settingNow,
  type Capability,
  type CapabilityRef,
  type CapabilityValue,
  type CatalogueEntry,
  type ControlNow,
  type ControlUntold,
  type DeviceFacts,
  type DeviceHealth,
  type HardwareReport,
  type HomeSensorFact,
  type HomeSensorKind,
  type ShownDeviceSetting,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { HomeSensorNow } from "@tavi/sensors";

import type { HomeThings } from "../things/owner.js";
import { saidPlain } from "../things/said.js";

/**
 * How capabilities of the home are now. Nothing keeps all of it: what a light is set to is with the things, what a thing
 * senses is in the home's ledger, what a board measures, watches and says of itself is in its facts, and what it is set to
 * is with its settings. Each is asked where it is kept, and that place's own rule of who is told holds: nothing is told
 * here that its own request would not tell whoever asks. When a thing last said what it is set to is an admin's, as when
 * a door opened is: a member's list of things has the value alone.
 */

/** Which device and which of its boards an entry is. */
export interface BoardOf {
  readonly device: string;
  readonly board: string | null;
}

export interface ReadSources {
  readonly isAdmin: boolean;
  /** The wall clock, which the ledger and a device's facts say their times by. */
  readonly nowMs: () => number;
  /** The clock that the things say theirs by. */
  readonly monotonicMs: () => number;
  readonly said: HomeThings["said"];
  readonly sensed: (sensor: string, is: HomeSensorFact["is"]) => HomeSensorNow | undefined;
  /**
   * A device's facts as its own request tells them to whoever asks; why not, where it tells them nothing. None where
   * the asking failed, as of an owner that is busy: what it would have told is not known now.
   */
  readonly facts: (device: string) => Promise<DeviceFacts | ControlUntold | undefined>;
  /** The same of its settings. */
  readonly settings: (device: string) => Promise<readonly ShownDeviceSetting[] | ControlUntold | undefined>;
}

type Told = Omit<ControlNow, "state">;

const ago = (ms: number): number => Math.max(0, Math.round(ms));
/** When a thing said what it is set to, for an admin. */
const saidAgo = (sources: ReadSources, atMs: number): Pick<Told, "ageMs"> =>
  sources.isAdmin ? { ageMs: ago(sources.monotonicMs() - atMs) } : {};

/**
 * What a board says of itself: its door keeps these under names of its own, and the catalogue has them by where they are
 * in the board's description. In the catalogue's units: volts, and whether it charges in the standard's word.
 */
function ofItself(
  figure: keyof DeviceHealth,
  { health, battery }: HardwareReport,
): { readonly value: CapabilityValue; readonly at: string } | undefined {
  // One that is away says nothing now: its facts keep the last that it said of its battery.
  const last: (DeviceHealth & { readonly at: string }) | undefined =
    battery === undefined ? undefined : { batteryPct: battery.pct, ...definedOnly({ charging: battery.charging }), at: battery.at };
  for (const from of [health, last]) {
    const said = from?.[figure];
    if (from === undefined || said === undefined) continue;
    if (typeof said === "boolean") return { value: said ? CHARGING.yes : CHARGING.no, at: from.at };
    return { value: figure === "batteryMv" ? said / 1_000 : said, at: from.at };
  }
  return undefined;
}

/** What one fact of the ledger says, as the value of what senses it. */
function factValue(fact: HomeSensorFact): CapabilityValue {
  if ("value" in fact) return fact.value;
  if ("open" in fact) return fact.open;
  if ("on" in fact) return fact.on;
  return "there" in fact ? fact.there : fact.pct;
}

function ofThing(sources: ReadSources, id: string, { name, part }: Capability): Told {
  if (isThingTrait(name)) {
    const said = sources.said(id, part ?? "", name);
    if (said === undefined) return {};
    // A lamp in a colour still says the white that it had.
    const isIdle = name === "colorTemp" && isColoured(sources.said(id, part ?? "", "color")?.value);
    return { value: saidPlain(name, said.value), ...saidAgo(sources, said.atMs), ...(isIdle ? { idle: true as const } : {}) };
  }
  // Who is in a room has a permit of its own, and is told to no page.
  if (name === "presence") return { untold: "nobody" };
  // A member reads what is on, and nothing that is measured or watched.
  if (!sources.isAdmin) return { untold: "admin" };
  const is = homeFactOf(name as HomeSensorKind);
  const now = sources.sensed(partSensorId(id, part), is);
  if (now === undefined) return {};
  const { fact, heardAt, sinceAt, lost } = now;
  return {
    value: factValue(fact),
    ...definedOnly({
      ageMs: heardAt === undefined ? undefined : ago(sources.nowMs() - heardAt),
      // A figure is not so since some moment: it is measured again and again.
      sinceMs: "value" in fact || "pct" in fact ? undefined : ago(sources.nowMs() - sinceAt),
      stale: lost ? (true as const) : undefined,
    }),
  };
}

/** A group is on where one of it that answers is, and is as bright as the first that says so. */
function ofGroup(sources: ReadSources, members: readonly CatalogueEntry[], { name }: Capability): Told {
  if (!isThingTrait(name)) return {};
  const said = members
    .filter(({ state }) => state === undefined || state === "there")
    .flatMap((member) =>
      member.capabilities.flatMap((one) => {
        const its = one.name === name ? sources.said(member.id, one.part ?? "", name) : undefined;
        return its === undefined ? [] : [its];
      }),
    );
  const [first] = name === "onOff" ? [said.find(({ value }) => value === true) ?? said[0]] : said;
  return first === undefined ? {} : { value: saidPlain(name, first.value), ...saidAgo(sources, first.atMs) };
}

function ofSetting(all: readonly ShownDeviceSetting[], board: string | null, { name }: Capability, nowMs: number): Told {
  const its = all.find((one) => one.board === board && one.id === name);
  if (its === undefined) return {};
  const { said } = its;
  return definedOnly({ ...settingNow(its), ageMs: said === undefined ? undefined : ago(nowMs - Date.parse(said.at)) });
}

function ofBoard(facts: DeviceFacts, board: string | null, { name, element, of }: Capability, nowMs: number): Told {
  const { now } = facts;
  // The household's, for somebody who is no admin: how it is now says who is at home and when.
  if (now === undefined) return { untold: "admin" };
  const since = (at: string): number => ago(nowMs - Date.parse(at));
  const report = now.reports.find((one) => one.board === board);
  const readings = report?.readings ?? [];
  // By its own name first: one that its maker gave no name goes by what it measures.
  const reading = readings.find((one) => one.id === name) ?? readings.find((one) => one.id === undefined && one.quantity === of);
  if (reading !== undefined) return { value: reading.value, ageMs: since(reading.at), ...(reading.stale ? { stale: true as const } : {}) };
  const watch = now.watches.find((one) => one.board === board && one.id === name);
  if (watch !== undefined || of === "presence") {
    if (watch === undefined || watch.is === "presence") return { untold: "nobody" };
    const { said } = watch;
    if (said === undefined) return {};
    return { value: said.on, ageMs: since(said.heard), sinceMs: since(said.since), ...(said.lost ? { stale: true as const } : {}) };
  }
  if (facts.can.measures?.some((one) => one.board === board && one.id === name) === true) return {};
  const figure = element === undefined ? undefined : healthFigureAt(element.cluster, element.id);
  // What its door keeps nothing of, as whether it was muted at its own button, is in no answer.
  if (figure === undefined) return { untold: "nobody" };
  const itself = report === undefined ? undefined : ofItself(figure, report);
  return itself === undefined ? {} : { value: itself.value, ageMs: since(itself.at) };
}

/** Asks once of each device, however many of its capabilities are read. */
export const once = <T>(ask: (device: string) => Promise<T>): ((device: string) => Promise<T>) => {
  const asked = new Map<string, Promise<T>>();
  return async (device) => {
    const known = asked.get(device) ?? ask(device);
    asked.set(device, known);
    return await known;
  };
};

/** How each of `refs` is now, in their order. One that whoever asks does not have is `gone`, and one that is no capability of what they have is `nothing`. */
export async function readNow(
  sources: ReadSources,
  { entries, boards }: { readonly entries: readonly CatalogueEntry[]; readonly boards: ReadonlyMap<string, BoardOf> },
  refs: readonly CapabilityRef[],
): Promise<readonly ControlNow[]> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const [facts, settings] = [once(sources.facts), once(sources.settings)];
  const told = async (entry: CatalogueEntry, capability: Capability): Promise<Told> => {
    if (capability.sort === "do") return {};
    if (entry.is === "group")
      return ofGroup(
        sources,
        (entry.members ?? []).flatMap((id) => byId.get(id) ?? []),
        capability,
      );
    const at = boards.get(entry.id);
    if (entry.is === "thing" || at === undefined) return ofThing(sources, entry.id, capability);
    if (capability.sort === "set") {
      const its = await settings(at.device);
      if (its === undefined) return {};
      return typeof its === "string" ? { untold: its } : ofSetting(its, at.board, capability, sources.nowMs());
    }
    const its = await facts(at.device);
    if (its === undefined) return {};
    return typeof its === "string" ? { untold: its } : ofBoard(its, at.board, capability, sources.nowMs());
  };
  return await Promise.all(
    refs.map(async (ref): Promise<ControlNow> => {
      const entry = byId.get(ref.entry);
      if (entry === undefined) return { untold: "gone" };
      const capability = capabilityAt([entry], ref);
      // The thing is there: that it has nothing of this name is not that it has gone.
      if (capability === undefined) return { untold: "nothing" };
      return { ...definedOnly({ state: entry.state }), ...(await told(entry, capability)) };
    }),
  );
}

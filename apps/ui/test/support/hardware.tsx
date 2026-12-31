import { IPC_PASSWORD_NEEDED } from "@tavi/contracts";
import type {
  AskingUnit,
  ChatsAnswer,
  ChatsPayload,
  DeviceFacts,
  DeviceWatch,
  HardwareDoor,
  HardwareHome,
  HardwareJoin,
  HardwareList,
  HardwareManifestReview,
  HardwarePayload,
  HardwarePurpose,
  HardwareRules,
  HardwareServer,
  HardwareFaultList,
  HardwareSettings,
  HardwareShown,
  HardwareUnit,
  NearbyUnit,
  ServedDeviceInfo,
} from "@tavi/contracts";
import { useState } from "react";
import { expect } from "vitest";

import { Hardware } from "../../src/features/settings/Hardware.js";
import type { SettingsClient } from "../../src/lib/ipc.js";
import { clickSettled, mountSettled, pageOf } from "./dom.js";
import { InWorkspace } from "./workspace.js";

export const AT = "2026-03-01T08:00:00.000Z";
const soon = (): string => new Date(Date.now() + 600_000).toISOString();
export const DIGEST = "5e".repeat(32);
const HOME_ACTIONS: readonly HardwarePayload["action"][] = ["room", "remember", "screen", "comfortable"];
export const declares = {
  device: { model: "comfort-coach", title: "Comfort coach", maker: "Example Works" },
  capabilities: ["inputs", "lights"],
  readings: ["air.temp"],
  events: [],
  tools: ["pose"],
  settings: [],
  buttons: [],
  confirms: [],
  faults: [],
};
export const pending: HardwareManifestReview = {
  board: "ear",
  state: "pending",
  digest: DIGEST,
  sentAt: AT,
  approvedAt: null,
  declares,
  texts: [
    { at: "about", text: "Measures the air around it.", marked: false },
    { at: "device.maker", text: "Example Works", marked: false },
  ],
  manifest: {},
  alsoOn: [],
};
export const device = (id: string, name: string, over: Partial<ServedDeviceInfo> = {}): ServedDeviceInfo => ({
  id,
  handle: id,
  name,
  area: null,
  about: null,
  approves: false,
  belongsTo: null,
  language: null,
  voice: null,
  voiceCore: null,
  shows: [],
  showsAsked: [],
  keepsSaid: true,
  keepsFaults: "month",
  missedAfterDays: 14,
  addedAt: AT,
  parts: [],
  manifests: [],
  buttons: [],
  reports: [],
  folder: `/devices/${id}`,
  answers: true,
  connected: true,
  ...over,
});
export const ear = { part: "ear", unitId: null, addedAt: AT, seenAt: AT, goneAt: null, cable: null };
const { texts: _texts, manifest: _manifest, alsoOn: _alsoOn, ...said } = pending;
export const listed = said;
export const HALL = device("hall", "Hall");
export const GREENHOUSE = device("greenhouse", "Greenhouse", { area: "Garden", parts: [ear], manifests: [listed] });

/** What a device is and can do, saying nothing but its name, with `over`. */
export const facts = (over: Partial<DeviceFacts> = {}): DeviceFacts => ({
  id: "greenhouse",
  name: "Greenhouse",
  connected: true,
  boards: [{ board: null }],
  can: {},
  now: { reports: [], watches: [] },
  ...over,
});

export interface HardwareState {
  devices: ServedDeviceInfo[];
  waiting: HardwareUnit[];
  asking: AskingUnit[];
  /** Those the number on its screen is among; none, it shows a code. */
  numbers: string[];
  server: HardwareServer;
  reads: { rules: number; settings: number };
  /** The reader's reminders that were set at the device before it was the household's. */
  left: NonNullable<HardwareShown["left"]>;
}

export async function hardware({
  devices = [HALL, GREENHOUSE],
  review = pending,
  door: doorNow = "on",
  unkept,
  answered,
  refuse = {},
  waiting = [],
  near = [],
  joins = [],
  asking = [],
  numbers = [],
  wait,
  server = { name: "Tavi 0123", given: false, door: "on", port: 9443, addresses: ["192.168.1.5"] },
  shares,
  ports = [],
  voices = [],
  permits = [],
  takers = { accountsOn: false, people: [{ id: "operator", name: "Maya" }] },
  left = [],
  named = [],
  rules = { rules: [], offers: { when: [], suggested: [], asks: false, devices: [], chats: [] } },
  settings = { settings: [], connected: true },
  faults = [],
  home,
  watches = [],
  tools = [],
  says = facts(),
  purpose = "",
  at,
  add,
}: {
  devices?: ServedDeviceInfo[];
  /** What it says of itself, or what each of its boards does. */
  review?: HardwareManifestReview | readonly HardwareManifestReview[];
  door?: HardwareList["door"];
  /** Why the door's program does not run once it is turned on. */
  unkept?: HardwareDoor["unkept"];
  left?: HardwareState["left"];
  /** The device a code is answered with, when the page's list is older. */
  answered?: ServedDeviceInfo;
  refuse?: Partial<Record<HardwarePayload["action"], { code: string; message: string }>>;
  waiting?: HardwareUnit[];
  near?: NearbyUnit[];
  /** What each try at a unit's code is answered with. */
  joins?: (HardwareJoin | "number-over" | "door-off" | "password" | "no-answer" | "no-unit" | Promise<HardwareJoin>)[];
  /** The units that ask to be added. */
  asking?: AskingUnit[];
  numbers?: string[];
  /** Before its word that a number was found nowhere is heard. */
  wait?: Promise<void>;
  server?: HardwareServer;
  /** The owner of another page: both are on the same Tavi. */
  shares?: HardwareState;
  /** The serial ports of Tavi's computer that are free. */
  ports?: string[];
  voices?: HardwareShown["voices"];
  permits?: HardwareShown["permits"];
  /** Who a device could be given to. */
  takers?: HardwareList["takers"];
  /** The chats of the reader's that have a short name. */
  named?: ChatsAnswer["chats"];
  /** What the devices set off by themselves, and can. */
  rules?: Pick<HardwareRules, "rules" | "offers">;
  /** What the devices are set to. */
  settings?: Pick<HardwareSettings, "settings" | "connected">;
  faults?: readonly HardwareFaultList[];
  /** What a device measures, and what that is in the home. */
  home?: Omit<HardwareHome, "device">;
  /** Its doors, alarms and presence sensors. */
  watches?: DeviceWatch[];
  /** The tools there are to pick from. */
  tools?: string[];
  /** What each of them is and can do. */
  says?: DeviceFacts;
  /** What every device is for. */
  purpose?: string;
  /** The page that is open: a device's (`hall`), or a part of it (`hall/screen`); none, the list. */
  at?: string;
  /** Opened to add a device. */
  add?: number;
} = {}) {
  /** What was said of whom a device may write to. */
  const reaches: object[] = [];
  const asked: HardwarePayload[] = [];
  const state: HardwareState = shares ?? { devices, waiting, asking, numbers, server, reads: { rules: 0, settings: 0 }, left };
  let door = doorNow;
  const answersAs = ({ belongsTo }: ServedDeviceInfo): string => belongsTo ?? (takers.accountsOn ? "household" : "operator");
  const request = async (command: string, given?: unknown) => {
    if (command === "chats") {
      const { action, ...payload } = given as ChatsPayload;
      if (action === "permit") reaches.push(payload);
      const chats: ChatsAnswer = { chats: named, devices: devices.map(({ id, handle, name }) => ({ id, handle, name })), permits: [] };
      return { ok: true, result: chats };
    }
    expect(command).toBe("hardware");
    const payload = given as HardwarePayload;
    if (payload.action === "list") return { ok: true, result: { devices: state.devices, door, takers } };
    const one = state.devices.find((each) => "id" in payload && each.id === payload.id) ?? HALL;
    if (payload.action === "facts") return refuse.facts === undefined ? { ok: true, result: says } : { ok: false, error: refuse.facts };
    if (payload.action === "show")
      return {
        ok: true,
        result: {
          device: one,
          reviews: one.manifests.length === 0 ? [] : [review].flat(),
          voices,
          tools,
          permits,
          whose: { ...takers, answersAs: answersAs(one) },
          left: state.left,
        },
      };
    if (payload.action === "purpose" && payload.text === undefined) {
      if (refuse.purpose !== undefined) return { ok: false, error: refuse.purpose };
      const current = purpose === "" ? null : { revision: 1, text: purpose, author: "operator:ui", recordedAt: AT };
      return {
        ok: true,
        result: { id: one.id, holder: answersAs(one), revision: current?.revision ?? 0, current } satisfies HardwarePurpose,
      };
    }
    if (payload.action === "belongs" && refuse.belongs === undefined)
      state.devices = state.devices.map((each) => (each.id === payload.id ? { ...each, belongsTo: payload.to } : each));
    if (payload.action === "give-reminders") state.left = state.left.filter(({ reminderId }) => !payload.reminders.includes(reminderId));
    if (payload.action === "units") return { ok: true, result: { units: state.waiting } };
    if (payload.action === "rules" || payload.action === "settings") state.reads[payload.action] += 1;
    if (payload.action === "rules") return { ok: true, result: { device: one, ...rules } };
    if (payload.action === "faults") {
      if ("level" in payload || payload.keeps !== undefined) asked.push(payload);
      return refuse.faults === undefined ? { ok: true, result: { device: one, lists: faults } } : { ok: false, error: refuse.faults };
    }
    if (payload.action === "settings") return { ok: true, result: { device: one, ...settings } };
    if (payload.action === "home" || (home !== undefined && HOME_ACTIONS.includes(payload.action))) {
      if (payload.action !== "home") asked.push(payload);
      const nothing = { readings: [], rooms: [], comfortable: {}, otherwise: [], screens: [], reads: true };
      return refuse[payload.action] === undefined
        ? { ok: true, result: { device: one, ...(home ?? nothing) } }
        : { ok: false, error: refuse[payload.action] };
    }
    if (payload.action === "watches" || payload.action === "place") {
      if (payload.action === "place") {
        asked.push(payload);
      }
      const refusal = refuse[payload.action];
      if (refusal?.code === "HANGS") await new Promise(() => undefined);
      if (refusal !== undefined) return { ok: false, error: refusal };
      return { ok: true, result: { device: one, watches, rooms: ["Kitchen"], reads: true } };
    }
    if (payload.action === "ports") return { ok: true, result: { ports } };
    if (payload.action === "asking") return { ok: true, result: { units: state.asking } };
    if (payload.action === "numbers" && payload.none === undefined) return { ok: true, result: { numbers: state.numbers } };
    if (payload.action === "server" && payload.name === undefined) return { ok: true, result: state.server };
    asked.push(payload);
    if (payload.action === "numbers") await wait;
    const error = refuse[payload.action];
    if (error !== undefined && !("password" in payload) && !("sounding" in payload)) return { ok: false, error };
    if (payload.action === "door") {
      door = !payload.on ? "off" : unkept === undefined ? "on" : "unheard";
      const kept = unkept === undefined ? { kept: "login" as const } : { unkept };
      return { ok: true, result: { door, ...(payload.on ? kept : {}) } satisfies HardwareDoor };
    }
    if (payload.action === "nearby") return { ok: true, result: { units: near } };
    if (payload.action === "server") {
      state.server = { ...state.server, given: payload.name !== null, name: payload.name ?? "Tavi 0123" };
      return { ok: true, result: state.server };
    }
    if (payload.action === "numbers") {
      state.asking = [];
      state.numbers = [];
      return { ok: true, result: { numbers: [] } };
    }
    if (payload.action === "turn-away") {
      state.asking = state.asking.filter(({ at, says: { unit } }) => at !== payload.at || unit !== payload.unit);
      return { ok: true, result: { units: state.asking } };
    }
    if (payload.action === "join") {
      const join = await joins.shift();
      if (join === "number-over") return { ok: false, error: { code: "CONFLICT", message: "That number is over" } };
      if (join === "door-off") return { ok: false, error: { code: "CONFLICT", message: "The door is off" } };
      if (join === "password") return { ok: false, error: { code: IPC_PASSWORD_NEEDED, message: "Your password again" } };
      if (join === "no-unit") return { ok: false, error: { code: "UNAVAILABLE", message: "It does not answer" } };
      if (join === "no-answer") throw new Error("Tavi did not answer");
      // As the owner does: one that was brought in, or whose code is worth nothing now, asks no more.
      if (join?.state === "joined" || (join?.state === "wrong" && join.left === 0))
        state.asking = state.asking.filter(({ says: { unit } }) => unit !== payload.unit);
      return { ok: true, result: join };
    }
    if (payload.action === "pair")
      return {
        ok: true,
        result: {
          device: answered ?? one,
          code: "123456",
          expiresAt: soon(),
          port: 9443,
          addresses: ["192.168.1.5", "fd00::5"],
          running: true,
        },
      };
    if (payload.action === "permit") {
      const [kind, id] = payload.who.split(":");
      return {
        ok: true,
        result: {
          device: one,
          permits: permits.map((each) => (each.holder.kind === kind && each.holder.id === id ? { ...each, can: payload.can } : each)),
        },
      };
    }
    if (payload.action === "add-rule" || payload.action === "remove-rule") return { ok: true, result: { device: one, ...rules } };
    if (payload.action === "set") return { ok: true, result: { device: one, ...settings } };
    if (payload.action === "measure") return { ok: true, result: { device: one, value: 21.34 } };
    if (payload.action === "correct")
      return {
        ok: true,
        result: { device: one, ...settings, ...(payload.shows === null ? { correction: 0 } : { correction: -2.7, measured: 21.34 }) },
      };
    if (payload.action === "listen") return { ok: true, result: { port: payload.cable.port, until: soon() } };
    if ((payload.action === "away" || payload.action === "approve") && payload.keepsSaid !== undefined) {
      const { keepsSaid } = payload;
      state.devices = state.devices.map((each) => (each.id === payload.id ? { ...each, keepsSaid } : each));
    }
    return { ok: true, result: { device: one } };
  };
  const where: { now?: string | undefined } = {};
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} timeZone="UTC">
      <Pages at={at} add={add} where={where} />
    </InWorkspace>,
  );
  return {
    reaches,
    view,
    /** The door is so from the next time the page reads it. */
    doorIs: (now: NonNullable<HardwareList["door"]>) => void (door = now),
    asked,
    state,
    /** Which page is open now. */
    where,
    /** Opens what the row that is called so leads to. */
    follow: async (label: string) => {
      const link = [...view.querySelectorAll<HTMLElement>("a")].find(
        (one) => (one.querySelector(".setting-name") ?? one).textContent?.replace("← ", "") === label,
      );
      if (link === undefined) throw new Error(`no link is called ${label}`);
      await clickSettled(link);
    },
    ...pageOf(view),
  };
}

/** The pages as Settings holds them: each opened by its address. */
function Pages({
  at,
  add,
  where,
}: {
  readonly at: string | undefined;
  readonly add: number | undefined;
  readonly where: { now?: string | undefined };
}) {
  const [sub, setSub] = useState(at);
  where.now = sub;
  return <Hardware sub={sub} add={add} onOpen={(_view, next) => setSub(next)} />;
}

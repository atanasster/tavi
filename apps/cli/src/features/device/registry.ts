import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  type ChatReachRepositoryPort,
  DEFAULT_WORKSPACE_ID,
  DEVICE_ABOUT_MAX,
  DeviceAboutSchema,
  DeviceAreaSchema,
  DEVICE_BUTTONS_MAX,
  DEVICE_PARTS_MAX,
  DeviceButtonSchema,
  DEVICES_MAX,
  deviceKey,
  freeDeviceHandle,
  HOME_HANDLE,
  HOME_OTHERS_SHOWN,
  isOtherKind,
  keyedError,
  LinkNameSchema,
  NamedDeviceIdSchema,
  NamedDeviceNameSchema,
  type DeviceButton,
  type DeviceChange,
  type DeviceManifestClaim,
  type DeviceManifestTexts,
  type DeviceRecord,
  type DeviceRegistryPort,
  type DoorControllerResult,
  manifestBodies,
  TaviError,
  UNITS_WAITING_MAX,
  type BoardCable,
  type NewDevice,
  type NewWaitingUnit,
  type PeopleRepositoryPort,
  type WaitingUnit,
  UNIT_SHOWN,
  DeviceVoiceSchema,
  VOICE_CORE_MAX,
  VoiceCoreSchema,
  showsInOrder,
  type HomeShow,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { serialLock, sha256Hex } from "@tavi/node-kit";
import type { DatabaseClient } from "@tavi/runtime";

import { approvedOf } from "./declared.js";
import { DEVICE_TIMERS_FILE, namedDeviceFolder, namedDeviceStateFolder, readListedDevices } from "./named.js";

/** Set once the list an earlier release kept in a file was read into the database. */
const IMPORTED_SETTING = "devices.imported";

type DeviceRegistryEvent = { readonly kind: "added" | "changed" | "removed"; readonly device: DeviceRecord };

/** What `speaks` is given, as a person wrote it. */
interface DeviceSpeech {
  readonly language?: Locale | null | undefined;
  readonly voice?: string | null | undefined;
  readonly tools?: readonly string[] | null | undefined;
}

/** What a device may be given as it is added. `by`: the person who lets it in, whose chats are told of it from then on. */
type DeviceStart = Pick<NewDevice, "by"> & { readonly area?: string | undefined; readonly about?: string | undefined };

/** What a unit that waits is to be: a board of `into`, or a device of its own. */
interface UnitPlace {
  readonly into: string | ({ readonly id: string; readonly name: string } & DeviceStart);
  /** When it came, as the person saw: one that joined again since is another, for all anybody knows. */
  readonly cameAt: string;
  /** What the household calls the board. */
  readonly board: string;
  readonly replaces?: string | undefined;
  /** The digest of the manifest that is approved with it. */
  readonly approves?: string | undefined;
}

/**
 * The devices the owner serves, as they are now: read at once wherever a request or a turn asks, and kept in the
 * database. Every change goes through here, so whoever holds something open for a device hears of it.
 */
export interface DeviceRegistry {
  readonly list: () => readonly DeviceRecord[];
  readonly get: (id: string) => DeviceRecord | undefined;
  /** Reads the device that has `id` now, as it is at each call: nothing once it was taken out, whatever is added under its id later. */
  readonly follow: (id: string) => () => DeviceRecord | undefined;
  /** Called `name`, or its id when none is given. `by` is the person who adds it, whose chats are told of it from then on. */
  readonly add: (id: string, name?: string, by?: string) => Promise<DeviceRecord>;
  readonly rename: (id: string, name: string) => Promise<DeviceRecord>;
  /** Says where it stands, or with null that nobody does. */
  readonly place: (id: string, area: string | null) => Promise<DeviceRecord>;
  /** The rooms were changed with the home's settings, and the devices that stand in them with it: whoever holds one hears. */
  readonly roomsChanged: () => Promise<void>;
  /** Keeps the household's sentence on it, beside its maker's; none with null. */
  readonly tell: (id: string, about: string | null) => Promise<DeviceRecord>;
  /** How it speaks, and the only tools its chat may use: what is given changes, and null is as the household has it. */
  readonly speaks: (id: string, next: DeviceSpeech) => Promise<DeviceRecord>;
  /** What its screen shows of the home's sensors, always and only when it is asked for, and nothing else of them. */
  readonly show: (
    id: string,
    shows: { readonly always?: readonly HomeShow[] | undefined; readonly asked?: readonly HomeShow[] | undefined },
  ) => Promise<DeviceRecord>;
  readonly setApprovals: (id: string, on: boolean) => Promise<DeviceRecord>;
  /**
   * Of one that comes and goes, when its person is told that it is missed; of that and one that says which faults it has,
   * whether what it last said is kept, and for how long a fault is once it is gone.
   */
  readonly away: (id: string, next: Partial<Pick<DeviceRecord, "missedAfterDays" | "keepsSaid" | "keepsFaults">>) => Promise<DeviceRecord>;
  /** Notes whose it is; null for nobody's in particular. Whether it may be given now is `giveDevice`'s to say. */
  readonly belongs: (id: string, to: string | null) => Promise<DeviceRecord>;
  /** Takes it out, and forgets which chat was its own: the chat stays, and a device added under the same id later begins another. */
  readonly remove: (id: string) => Promise<DeviceRecord>;
  /**
   * Lets a board in as part `part` of a device, in place of the one of that name, or of `replaces`: its token is known by
   * this digest.
   */
  readonly admit: (
    id: string,
    part: string,
    tokenSha256: string,
    more?: { readonly replaces?: string | undefined; readonly unitId?: string | undefined },
  ) => Promise<DeviceRecord>;
  /**
   * Says that part `part` of a device is the board on this cable: one of that name that is on another moves here. With no
   * name, it is the one that is on the port already, or the first name that is free. Answers which it is.
   */
  readonly plug: (id: string, cable: BoardCable, part?: string) => Promise<{ readonly device: DeviceRecord; readonly part: string }>;
  /** Takes one board out of a device, with what was approved of it. */
  readonly removeBoard: (id: string, part: string) => Promise<DeviceRecord>;
  /** Gives one of its buttons a question to ask in its chat. */
  readonly ask: (id: string, button: DeviceButton) => Promise<DeviceRecord>;
  readonly askNothing: (id: string, button: string) => Promise<DeviceRecord>;
  /** Takes up the manifests a device says it has: false for one whose text nobody has sent yet. */
  readonly claim: (id: string, claims: readonly DeviceManifestClaim[]) => Promise<readonly boolean[]>;
  /** Keeps the text of a manifest that a device sent, for a person to approve. It has been read, and is one. */
  readonly describe: (id: string, part: string | null, text: string) => Promise<DeviceRecord>;
  /** Puts the manifest that waits in force, when it is the one of this digest. */
  readonly approve: (id: string, part: string | null, digest: string) => Promise<DeviceRecord>;
  /** The manifests a device says it has whose text nobody has given, as it last said. */
  readonly named: (id: string) => readonly DeviceManifestClaim[];
  /** Its manifests as they were sent. */
  readonly manifests: (id: string) => Promise<readonly DeviceManifestTexts[]>;
  /** The board whose token has this digest, which is connected now. */
  readonly recognise: (tokenSha256: string) => Promise<{ readonly deviceId: string; readonly part: string } | undefined>;
  /** Notes that a board was connected until now. */
  readonly wasHere: (id: string, part: string) => Promise<void>;
  /** The board of a device that is on this port, which is here now. */
  readonly arrivedOn: (port: string) => Promise<{ readonly deviceId: string; readonly part: string } | undefined>;
  /**
   * The board on this port, which is no device's, as it waits for a person: the one it was the last time, or a new one when it
   * says it is another, or came on a `cable` that is listened to. Undefined where nobody waited for one.
   */
  readonly comesOnCable: (
    port: string,
    says: Pick<NewWaitingUnit, "client" | "board">,
    cable: () => BoardCable | undefined,
  ) => Promise<WaitingUnit | undefined>;
  /** Notes how the last check of a board's motion controller ended. */
  readonly controllerChecked: (id: string, board: string, controller: string, passed: boolean) => Promise<DoorControllerResult>;
  /** Notes that the board with this token trusts the root of this digest, which is to take the place of the household's. */
  readonly trusts: (tokenSha256: string, root: string) => Promise<void>;
  /** The boards that said so of it. */
  readonly trusting: (root: string) => Promise<readonly { readonly deviceId: string; readonly part: string }[]>;
  /** The boards that said themselves that they were reset: of any other that is gone, only somebody who named its unit did. */
  readonly saidGone: () => Promise<readonly { readonly deviceId: string; readonly part: string }[]>;
  /** The units that joined with a ticket, and the boards on cables, that wait for a person, in the order they came. */
  readonly units: () => Promise<readonly WaitingUnit[]>;
  /** Whether the token of this digest is of a unit that was released, and is to be told so. */
  readonly released: (tokenSha256: string) => Promise<boolean>;
  /** The unit with this token is being reset: its board is marked gone, or it waits no more. */
  readonly left: (tokenSha256: string) => Promise<void>;
  /** Lets one wait, in place of itself when it came before; a board it was is marked gone. */
  readonly awaits: (unit: Omit<NewWaitingUnit, "now">) => Promise<WaitingUnit>;
  /** The unit whose token has this digest, which is connected now. */
  readonly waitingUnit: (tokenSha256: string) => Promise<WaitingUnit | undefined>;
  /** Notes the manifest one says it has. False while nobody has its text; undefined once it waits no more. */
  readonly describeUnit: (unitId: string, digest: string, text?: string) => Promise<boolean | undefined>;
  /** Its manifest as it was sent. */
  readonly unitManifest: (unitId: string) => Promise<string | undefined>;
  /** Makes it what a person says it is to be. */
  readonly accept: (unitId: string, place: UnitPlace) => Promise<DeviceRecord>;
  /** Its token is good for nothing from now on, and it is released. */
  readonly decline: (unitId: string) => Promise<void>;
  /** Hears that a unit waits no more, and is waited for as `onChange` is. */
  readonly onSettled: (listener: () => void | Promise<void>) => () => void;
  /** Hears of every change once it is kept, in the order they began to listen, and is waited for before the change is answered. */
  readonly onChange: (listener: (event: DeviceRegistryEvent) => void | Promise<void>) => () => void;
}

export interface DeviceRegistryOptions {
  readonly repository: DeviceRegistryPort;
  readonly settings: Pick<DatabaseClient, "getMeta" | "setMeta">;
  readonly people: Pick<PeopleRepositoryPort, "list">;
  readonly chats: Pick<ChatReachRepositoryPort, "names">;
  readonly dataDirectory: string;
  readonly now: () => string;
  /** The list an earlier release kept could not be read: nothing of it is served, and the next start reads it again. */
  readonly onUnreadable: (error: unknown) => void;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/** Adds `listener` to those that hear; answers how to take it out. */
function hears<Listener>(listeners: Listener[], listener: Listener): () => void {
  listeners.push(listener);
  return () => {
    const at = listeners.indexOf(listener);
    if (at !== -1) listeners.splice(at, 1);
  };
}

/** For a board on a cable, whose port is all it is known by: nobody is given what this digest is of. */
const tokenOfNobody = (): string => sha256Hex(randomBytes(32).toString("hex"));

const same = (left: string, right: string): boolean => deviceKey(left) === deviceKey(right);

/** What a device shows once a person changed some of it: a kind is there always or only when it is asked for, and not in both. */
export function shownOf(
  device: Pick<DeviceRecord, "name" | "shows" | "showsAsked">,
  said: { readonly always?: readonly HomeShow[] | undefined; readonly asked?: readonly HomeShow[] | undefined },
): Pick<DeviceRecord, "shows" | "showsAsked"> {
  // The last day of presence says who is in now as well.
  const whole = (kinds: readonly HomeShow[]): readonly HomeShow[] => (kinds.includes("presence-day") ? [...kinds, "presence"] : kinds);
  const asked = said.asked === undefined ? undefined : whole(said.asked);
  // One list alone takes a kind out of the other, and with who is in now goes when somebody was.
  const always = whole(
    said.always ??
      device.shows.filter((kind) => asked?.includes(kind) !== true && !(kind === "presence-day" && asked?.includes("presence") === true)),
  );
  const only = whole(asked ?? device.showsAsked);
  // Once it is asked for one it shows both lists, and so much at once is all that it has room for.
  if (new Set([...always, ...only].filter(isOtherKind)).size > HOME_OTHERS_SHOWN)
    throw keyedError("CONFLICT", "error.home.screenFull", { name: device.name, most: String(HOME_OTHERS_SHOWN) });
  return {
    shows: showsInOrder(always),
    showsAsked: showsInOrder(only.filter((kind) => !always.includes(kind))),
  };
}

export async function openDeviceRegistry(options: DeviceRegistryOptions): Promise<DeviceRegistry> {
  const { repository, settings, dataDirectory, now } = options;
  const alone = serialLock();
  const listeners: ((event: DeviceRegistryEvent) => void | Promise<void>)[] = [];
  const settling: (() => void | Promise<void>)[] = [];
  let devices = await repository.list();
  /** By device, the manifests it named that nobody has given. */
  const unknown = new Map<string, readonly DeviceManifestClaim[]>();
  /** How many devices were taken out under each id: which of them one that is followed was. */
  const removals = new Map<string, number>();

  const existing = (id: string): DeviceRecord => {
    const device = devices.find((one) => one.id === id);
    if (device === undefined) throw keyedError("NOT_FOUND", "error.hardware.unknown", { id });
    return device;
  };
  const nameOf = (name: string, own?: string): string => {
    const parsed = NamedDeviceNameSchema.safeParse(name);
    if (!parsed.success) throw keyedError("INVALID_INPUT", "error.hardware.badName");
    const taken = devices.find((device) => device.id !== own && same(device.name, parsed.data));
    if (taken !== undefined) throw keyedError("CONFLICT", "error.hardware.nameTaken", { id: taken.id, name: taken.name });
    return parsed.data;
  };
  const kept = async (kind: DeviceRegistryEvent["kind"], device: DeviceRecord): Promise<DeviceRecord> => {
    devices = await repository.list();
    for (const listener of [...listeners])
      try {
        await listener({ kind, device });
      } catch (error) {
        // It is kept already: whoever changed it is told that it was.
        options.warn("not all that follows a device took up its change", { device: device.id, change: kind, error: errorMessage(error) });
      }
    return device;
  };
  const made = async (
    id: string,
    name: string,
    more: Partial<Pick<NewDevice, "area" | "about" | "approves" | "by">> = {},
  ): Promise<NewDevice> => ({
    id,
    // One word names one thing: neither Home's nor a chat's name is a device's.
    handle: freeDeviceHandle(id, [HOME_HANDLE, ...[...devices, ...(await options.chats.names())].map(({ handle }) => handle)]),
    name,
    area: more.area ?? null,
    about: more.about ?? null,
    approves: more.approves ?? false,
    by: more.by,
  });
  const areaOf = (area: string): string => {
    const parsed = DeviceAreaSchema.safeParse(area);
    if (!parsed.success) throw keyedError("INVALID_INPUT", "error.home.badRoom");
    return parsed.data;
  };
  const aboutOf = (about: string): string => {
    const parsed = DeviceAboutSchema.safeParse(about);
    if (!parsed.success) throw keyedError("INVALID_INPUT", "error.hardware.badAbout", { most: String(DEVICE_ABOUT_MAX) });
    return parsed.data;
  };
  const voiceOf = (voice: string): string => {
    const parsed = DeviceVoiceSchema.safeParse(voice);
    if (!parsed.success) throw keyedError("INVALID_INPUT", "error.hardware.badVoice");
    return parsed.data;
  };
  const coreOf = (tools: readonly string[]): string[] => {
    const parsed = VoiceCoreSchema.safeParse([...new Set(tools)]);
    if (!parsed.success) throw keyedError("INVALID_INPUT", "error.hardware.badTools", { most: String(VOICE_CORE_MAX) });
    return parsed.data;
  };
  /** What was kept of a device that is gone: one added under its id later is another. */
  const forgets = (id: string): void => {
    rmSync(namedDeviceStateFolder(dataDirectory, id), { recursive: true, force: true });
    rmSync(join(namedDeviceFolder(dataDirectory, id), DEVICE_TIMERS_FILE), { force: true });
  };
  /** A device under an id and a name that are both free, its folder empty of any before it. */
  const fresh = async (id: string, name: string, { area, about, by }: DeviceStart = {}): Promise<NewDevice> => {
    if (!NamedDeviceIdSchema.safeParse(id).success) throw keyedError("INVALID_INPUT", "error.hardware.badId");
    const taken = devices.find((device) => same(device.id, id));
    if (taken !== undefined) throw keyedError("CONFLICT", "error.hardware.idTaken", { id: taken.id });
    if (devices.length >= DEVICES_MAX) throw keyedError("CONFLICT", "error.hardware.tooMany", { most: String(DEVICES_MAX) });
    const device = await made(id, nameOf(name), {
      area: area === undefined ? null : areaOf(area),
      about: about === undefined ? null : aboutOf(about),
      by,
    });
    // Whatever a removal that was cut short left of the one before it.
    forgets(id);
    return device;
  };
  /** A unit waits no more: whoever holds its connection is told. */
  const settled = async (unitId: string): Promise<void> => {
    for (const listener of [...settling])
      try {
        await listener();
      } catch (error) {
        options.warn("not all that follows a unit heard that it waits no more", { unit: unitId, error: errorMessage(error) });
      }
  };
  const waits = async (unitId: string): Promise<WaitingUnit> => {
    const unit = (await repository.units()).find(({ id }) => id === unitId);
    if (unit === undefined) throw keyedError("NOT_FOUND", "error.hardware.noUnit", { unit: unitId.slice(0, UNIT_SHOWN) });
    return unit;
  };
  const change = async (id: string, next: (device: DeviceRecord) => DeviceChange): Promise<DeviceRecord> =>
    await alone(async () => await kept("changed", await repository.change(id, next(existing(id)))));

  const board = (id: string, part: string): void => {
    if (!existing(id).parts.some((one) => one.part === part)) throw keyedError("NOT_FOUND", "error.hardware.noBoard", { id, board: part });
  };
  /** The board called `part` is another now, or gone: what it named is no more to be waited for. */
  const unnamed = (id: string, part: string): void => {
    const claims = unknown.get(id);
    if (claims !== undefined)
      unknown.set(
        id,
        claims.filter((claim) => claim.part !== part),
      );
  };
  /** Undefined when the text is nobody's yet, and no event when the device had named this one before. */
  const taken = async (id: string, part: string | null, digest: string, text?: string): Promise<DeviceRecord | undefined> => {
    const before = existing(id);
    const known = before.manifests.find((one) => one.part === part);
    if (known !== undefined && (known.waiting ?? known.approved)?.digest === digest) return before;
    const device = await repository.takeManifest({ deviceId: id, part, digest, text, now: now() });
    return device === undefined ? undefined : await kept("changed", device);
  };

  /** Notes that a board is here, or was until now. */
  const came = async (id: string, part: string): Promise<void> => {
    await repository.seen(id, part, now());
    // Nobody is told: that a board is here is no change to its device.
    devices = await repository.list();
  };

  /** Only one at a time. */
  const letWait = async (unit: Omit<NewWaitingUnit, "now">): Promise<WaitingUnit> => {
    const others = (await repository.units()).filter(
      ({ id, cable }) => id !== unit.unit.id && (cable === null || cable.port !== unit.cable?.port),
    );
    if (others.length >= UNITS_WAITING_MAX)
      throw keyedError("CONFLICT", "error.hardware.tooManyUnits", { most: String(UNITS_WAITING_MAX) });
    const waiting = await repository.putUnit({ ...unit, now: now() });
    const was = devices.filter(({ parts }) => parts.some(({ unitId, goneAt }) => unitId === unit.unit.id && goneAt === null));
    // One that is connected after all is found to be here again as its device's change is taken up.
    for (const { id } of was) {
      const device = await repository.get(id);
      if (device !== undefined) await kept("changed", device);
    }
    return waiting;
  };

  /** Once: the file is left as it is, for the release before this one to find if it is put back. */
  const importListed = async (): Promise<void> => {
    if ((await settings.getMeta(IMPORTED_SETTING)) !== undefined) return;
    let listed: ReturnType<typeof readListedDevices>;
    try {
      listed = readListedDevices(dataDirectory);
    } catch (error) {
      options.onUnreadable(error);
      return;
    }
    const by = (await options.people.list(DEFAULT_WORKSPACE_ID)).find(({ primary }) => primary)?.principalId;
    for (const { id, name, approves } of listed) {
      if (devices.some((device) => same(device.id, id))) continue;
      const free = !devices.some((device) => same(device.name, name));
      try {
        await repository.add(await made(id, free ? name : id, { approves: approves === true, by }), now());
      } catch (error) {
        // One too many, or whose name another took since: it can be added by hand, and holds nothing else up.
        if (!(error instanceof TaviError)) throw error;
        options.warn("a device an earlier release listed was not taken over", { device: id, error: errorMessage(error) });
      }
      devices = await repository.list();
    }
    await settings.setMeta(IMPORTED_SETTING, "yes", now());
  };
  await importListed();

  return {
    list: () => devices,
    get: (id) => devices.find((device) => device.id === id),
    follow: (id) => {
      const before = removals.get(id);
      return () => (removals.get(id) === before ? devices.find((device) => device.id === id) : undefined);
    },
    add: async (id, name = id, by = undefined) =>
      await alone(async () => await kept("added", await repository.add(await fresh(id, name, { by }), now()))),
    rename: async (id, name) => await change(id, () => ({ name: nameOf(name, id) })),
    place: async (id, area) => await change(id, () => ({ area: area === null ? null : areaOf(area) })),
    roomsChanged: async () =>
      await alone(async () => {
        const stood = new Map(devices.map(({ id, area }) => [id, area]));
        for (const device of await repository.list())
          if (stood.has(device.id) && stood.get(device.id) !== device.area) await kept("changed", device);
      }),
    tell: async (id, about) => await change(id, () => ({ about: about === null ? null : aboutOf(about) })),
    speaks: async (id, { language, voice, tools }) =>
      await change(id, () =>
        definedOnly({
          language,
          voice: voice === undefined || voice === null ? voice : voiceOf(voice),
          voiceCore: tools === undefined || tools === null ? tools : coreOf(tools),
        }),
      ),
    show: async (id, shows) => await change(id, (device) => shownOf(device, shows)),
    setApprovals: async (id, on) => await change(id, () => ({ approves: on })),
    away: async (id, next) => await change(id, () => next),
    belongs: async (id, to) => await change(id, () => ({ belongsTo: to })),
    remove: async (id) =>
      await alone(async () => {
        existing(id);
        const removed = await repository.remove(id, now());
        unknown.delete(id);
        removals.set(id, (removals.get(id) ?? 0) + 1);
        const device = await kept("removed", removed);
        forgets(id);
        return device;
      }),
    admit: async (id, part, tokenSha256, { replaces, unitId = null } = {}) =>
      await alone(async () => {
        existing(id);
        const device = await repository.putPart({ deviceId: id, part, tokenSha256, unitId, replaces, now: now() });
        unnamed(id, part);
        if (replaces !== undefined) unnamed(id, replaces);
        return await kept("changed", device);
      }),
    plug: async (id, cable, name) =>
      await alone(async () => {
        const { parts } = existing(id);
        const holder = devices.flatMap((device) =>
          device.parts.filter((one) => one.cable?.port === cable.port).map(({ part }) => ({ id: device.id, part })),
        )[0];
        const part =
          name ??
          (holder?.id === id
            ? holder.part
            : freeDeviceHandle(
                "cable",
                parts.map((one) => one.part),
              ));
        if (!LinkNameSchema.safeParse(part).success) throw keyedError("INVALID_INPUT", "error.hardware.badBoard");
        if (holder !== undefined && (holder.id !== id || holder.part !== part))
          throw keyedError("CONFLICT", "error.hardware.portTaken", { port: cable.port, board: `${holder.id}/${holder.part}` });
        const before = parts.find((one) => one.part === part);
        // One that dials in would lose its token: it is taken out first, by whoever means that.
        if (before?.cable === null) throw keyedError("CONFLICT", "error.hardware.boardDials", { id, board: part });
        const device = await repository.putPart({ deviceId: id, part, tokenSha256: tokenOfNobody(), unitId: null, cable, now: now() });
        return { device: await kept("changed", device), part };
      }),
    removeBoard: async (id, part) =>
      await alone(async () => {
        board(id, part);
        const device = await repository.removePart(id, part, now());
        unnamed(id, part);
        return await kept("changed", device);
      }),
    ask: async (id, button) =>
      await alone(async () => {
        const { buttons } = existing(id);
        const parsed = DeviceButtonSchema.safeParse(button);
        if (!parsed.success) throw keyedError("INVALID_INPUT", "error.hardware.badButton");
        if (buttons.length >= DEVICE_BUTTONS_MAX && !buttons.some((one) => one.button === button.button))
          throw keyedError("CONFLICT", "error.hardware.tooManyButtons", { most: String(DEVICE_BUTTONS_MAX) });
        return await kept("changed", await repository.setButton(id, parsed.data));
      }),
    askNothing: async (id, button) =>
      await alone(async () => {
        existing(id);
        return await kept("changed", await repository.clearButton(id, button));
      }),
    claim: async (id, claims) =>
      await alone(async () => {
        const seen: boolean[] = [];
        for (const { part = null, digest } of claims) seen.push((await taken(id, part, digest)) !== undefined);
        const before = unknown.get(id) ?? [];
        const after = claims.filter((_, index) => seen[index] === false);
        unknown.set(id, after);
        // Until the text comes nothing goes by what was approved before, and once it is back at that all does.
        if (!isDeepStrictEqual(before, after)) await kept("changed", existing(id));
        return seen;
      }),
    describe: async (id, part, text) =>
      await alone(async () => {
        if (part !== null) board(id, part);
        const digest = sha256Hex(text);
        await taken(id, part, digest, text);
        // One model's is the same on every unit: any other that named it has it now too.
        for (const [other, claims] of [...unknown]) {
          const boards = devices.find((device) => device.id === other)?.parts.map((board) => board.part) ?? [];
          for (const claim of claims)
            if (claim.digest === digest && claim.part !== undefined && boards.includes(claim.part)) await taken(other, claim.part, digest);
          unknown.set(
            other,
            claims.filter((claim) => claim.digest !== digest),
          );
        }
        return existing(id);
      }),
    approve: async (id, part, digest) =>
      await alone(async () => {
        const waiting = existing(id).manifests.find((one) => one.part === part)?.waiting;
        if (waiting == null) throw keyedError("CONFLICT", "error.hardware.nothingWaits", { id });
        if (waiting.digest !== digest) throw keyedError("CONFLICT", "error.hardware.anotherWaits", { id });
        return await kept("changed", await repository.approveManifest({ deviceId: id, part, digest, now: now() }));
      }),
    named: (id) => unknown.get(id) ?? [],
    manifests: async (id) => await repository.manifests(id),
    recognise: async (tokenSha256) => {
      const found = await repository.partByToken(tokenSha256);
      if (found !== undefined) await came(found.deviceId, found.part);
      return found;
    },
    wasHere: async (id, part) =>
      await alone(async () => {
        const known = devices.find((device) => device.id === id)?.parts.find((one) => one.part === part);
        // One that was reset has said that it is gone, and another in its place was not here yet.
        if (known !== undefined && known.seenAt !== null && known.goneAt === null) await came(id, part);
      }),
    arrivedOn: async (port) => {
      for (const { id, parts } of devices) {
        const board = parts.find(({ cable }) => cable?.port === port);
        if (board === undefined) continue;
        await came(id, board.part);
        return { deviceId: id, part: board.part };
      }
      return undefined;
    },
    comesOnCable: async (port, { client, board: kind }, cable) => {
      const isThis = (unit: WaitingUnit | undefined): boolean =>
        unit?.client === client && unit.board === kind && (cable()?.baud ?? unit.cable?.baud) === unit.cable?.baud;
      const before = await repository.unitOnCable(port, now());
      // In no line for these two: the door asks them while whoever holds that line waits for the door.
      if (isThis(before) || (before === undefined && cable() === undefined)) return before;
      return await alone(async () => {
        // Meanwhile a person may have said what is on that port, or turned away what waited there.
        if (devices.some(({ parts }) => parts.some((one) => one.cable?.port === port))) return undefined;
        const waiting = await repository.unitOnCable(port, now());
        const on = cable() ?? waiting?.cable;
        if (isThis(waiting) || on == null) return waiting;
        const unit = { id: randomBytes(16).toString("hex"), kind: "bench", store: "open" } as const;
        return await letWait({ client, board: kind, unit, tokenSha256: tokenOfNobody(), cable: on });
      });
    },
    controllerChecked: async (id, part, controller, passed) =>
      await alone(async () => {
        board(id, part);
        const device = await repository.setController(id, part, controller, passed);
        await kept("changed", device);
        const manifest = (await approvedOf({ manifests: async (of) => await repository.manifests(of) }, device)).get(part);
        const says = (manifest === undefined ? [] : manifestBodies(manifest)).flatMap(
          ({ capabilities }) => capabilities?.moves?.stopMs ?? [],
        );
        return says.length === 0 ? {} : { stopMs: Math.min(...says) };
      }),
    trusts: async (tokenSha256, root) => await repository.putTrust(tokenSha256, root),
    trusting: async (root) => await repository.trusting(root),
    saidGone: async () => await repository.left(),
    units: async () => await repository.units(),
    awaits: async (unit) => await alone(async () => await letWait(unit)),
    waitingUnit: async (tokenSha256) => await repository.unitByToken(tokenSha256, now()),
    describeUnit: async (unitId, digest, text) => await repository.takeUnitManifest({ unitId, digest, text, now: now() }),
    unitManifest: async (unitId) => await repository.unitManifest(unitId),
    accept: async (unitId, { into, cameAt, board: part, replaces, approves }) =>
      await alone(async () => {
        const unit = await waits(unitId);
        if (unit.cameAt !== cameAt || (approves !== undefined && unit.manifest?.digest !== approves))
          throw keyedError("CONFLICT", "error.hardware.unitNotSeen", { unit: unitId.slice(0, UNIT_SHOWN) });
        if (!LinkNameSchema.safeParse(part).success) throw keyedError("INVALID_INPUT", "error.hardware.badBoard");
        const joins = { unitId, cameAt, part, replaces, approves, now: now() };
        let device: DeviceRecord;
        if (typeof into === "string") {
          const { parts } = existing(into);
          if (replaces !== undefined) board(into, replaces);
          // Two units of one model call themselves the same.
          if (part !== replaces && parts.some((one) => one.part === part))
            throw keyedError("CONFLICT", "error.hardware.boardTaken", { id: into, board: part });
          if (replaces === undefined && parts.length >= DEVICE_PARTS_MAX)
            throw keyedError("CONFLICT", "error.hardware.tooManyBoards", { id: into, most: String(DEVICE_PARTS_MAX) });
          device = await repository.acceptUnit({ ...joins, device: { id: into } });
          unnamed(into, part);
          if (replaces !== undefined) unnamed(into, replaces);
          await kept("changed", device);
        } else {
          device = await repository.acceptUnit({ ...joins, device: { add: await fresh(into.id, into.name, into) } });
          await kept("added", device);
        }
        await settled(unitId);
        return device;
      }),
    decline: async (unitId) =>
      await alone(async () => {
        await waits(unitId);
        await repository.removeUnit(unitId, now());
        await settled(unitId);
      }),
    released: async (tokenSha256) => await repository.released(tokenSha256),
    left: async (tokenSha256) =>
      await alone(async () => {
        const left = await repository.leave(tokenSha256, now());
        if (left === undefined) return;
        if ("device" in left) await kept("changed", left.device);
        else await settled(left.unitId);
      }),
    onSettled: (listener) => hears(settling, listener),
    onChange: (listener) => hears(listeners, listener),
  };
}

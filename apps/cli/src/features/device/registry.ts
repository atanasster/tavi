import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";

import {
  DeviceAreaSchema,
  DEVICE_BUTTONS_MAX,
  DeviceButtonSchema,
  DEVICES_MAX,
  deviceKey,
  freeDeviceHandle,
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
  TaviError,
  type BoardCable,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { serialLock, sha256Hex } from "@tavi/node-kit";
import type { DatabaseClient } from "@tavi/runtime";

import { namedDeviceStateFolder, readListedDevices } from "./named.js";

/** Set once the list an earlier release kept in a file was read into the database. */
const IMPORTED_SETTING = "devices.imported";

type DeviceRegistryEvent = { readonly kind: "added" | "changed" | "removed"; readonly device: DeviceRecord };

/**
 * The devices the owner serves, as they are now: read at once wherever a request or a turn asks, and kept in the
 * database. Every change goes through here, so whoever holds something open for a device hears of it.
 */
export interface DeviceRegistry {
  readonly list: () => readonly DeviceRecord[];
  readonly get: (id: string) => DeviceRecord | undefined;
  /** Reads the device that has `id` now, as it is at each call: nothing once it was taken out, whatever is added under its id later. */
  readonly follow: (id: string) => () => DeviceRecord | undefined;
  /** Called `name`, or its id when none is given. */
  readonly add: (id: string, name?: string) => Promise<DeviceRecord>;
  readonly rename: (id: string, name: string) => Promise<DeviceRecord>;
  /** Says where it stands, or with null that nobody does. */
  readonly place: (id: string, area: string | null) => Promise<DeviceRecord>;
  readonly setApprovals: (id: string, on: boolean) => Promise<DeviceRecord>;
  /** Takes it out, and forgets which chat was its own: the chat stays, and a device added under the same id later begins another. */
  readonly remove: (id: string) => Promise<DeviceRecord>;
  /**
   * Lets a board in as part `part` of a device, in place of the one of that name, or of `replaces`: its token is known by
   * this digest.
   */
  readonly admit: (id: string, part: string, tokenSha256: string, replaces?: string) => Promise<DeviceRecord>;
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
  /** Notes that the board on a cable is here; false when that board is on no cable, or gone. */
  readonly arrived: (id: string, part: string) => Promise<boolean>;
  /** Hears of every change once it is kept, in the order they began to listen, and is waited for before the change is answered. */
  readonly onChange: (listener: (event: DeviceRegistryEvent) => void | Promise<void>) => () => void;
}

export interface DeviceRegistryOptions {
  readonly repository: DeviceRegistryPort;
  readonly settings: Pick<DatabaseClient, "getMeta" | "setMeta">;
  readonly dataDirectory: string;
  readonly now: () => string;
  /** The list an earlier release kept could not be read: nothing of it is served, and the next start reads it again. */
  readonly onUnreadable: (error: unknown) => void;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

const same = (left: string, right: string): boolean => deviceKey(left) === deviceKey(right);

export async function openDeviceRegistry(options: DeviceRegistryOptions): Promise<DeviceRegistry> {
  const { repository, settings, dataDirectory, now } = options;
  const alone = serialLock();
  const listeners: ((event: DeviceRegistryEvent) => void | Promise<void>)[] = [];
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
  const insert = async (id: string, name: string, approves: boolean): Promise<DeviceRecord> =>
    await repository.add(
      {
        id,
        handle: freeDeviceHandle(
          id,
          devices.map((device) => device.handle),
        ),
        name,
        area: null,
        approves,
      },
      now(),
    );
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

  const came = async (id: string, part: string): Promise<void> => {
    await repository.seen(id, part, now());
    // Nobody is told: that a board is here is no change to its device.
    devices = await repository.list();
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
    for (const { id, name, approves } of listed) {
      if (devices.some((device) => same(device.id, id))) continue;
      const free = !devices.some((device) => same(device.name, name));
      try {
        await insert(id, free ? name : id, approves === true);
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
    add: async (id, name = id) =>
      await alone(async () => {
        if (!NamedDeviceIdSchema.safeParse(id).success) throw keyedError("INVALID_INPUT", "error.hardware.badId");
        const taken = devices.find((device) => same(device.id, id));
        if (taken !== undefined) throw keyedError("CONFLICT", "error.hardware.idTaken", { id: taken.id });
        if (devices.length >= DEVICES_MAX) throw keyedError("CONFLICT", "error.hardware.tooMany", { most: String(DEVICES_MAX) });
        const called = nameOf(name);
        // Whatever a removal that was cut short left of the one before it.
        rmSync(namedDeviceStateFolder(dataDirectory, id), { recursive: true, force: true });
        return await kept("added", await insert(id, called, false));
      }),
    rename: async (id, name) => await change(id, () => ({ name: nameOf(name, id) })),
    place: async (id, area) =>
      await change(id, () => {
        if (area === null) return { area };
        const parsed = DeviceAreaSchema.safeParse(area);
        if (!parsed.success) throw keyedError("INVALID_INPUT", "error.hardware.badArea");
        return { area: parsed.data };
      }),
    setApprovals: async (id, on) => await change(id, () => ({ approves: on })),
    remove: async (id) =>
      await alone(async () => {
        existing(id);
        const removed = await repository.remove(id);
        unknown.delete(id);
        removals.set(id, (removals.get(id) ?? 0) + 1);
        const device = await kept("removed", removed);
        rmSync(namedDeviceStateFolder(dataDirectory, id), { recursive: true, force: true });
        return device;
      }),
    admit: async (id, part, tokenSha256, replaces) =>
      await alone(async () => {
        existing(id);
        const device = await repository.putPart({ deviceId: id, part, tokenSha256, unitId: null, replaces, now: now() });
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
        // A port is all it is known by: nobody is given what this digest is of.
        const tokenSha256 = sha256Hex(randomBytes(32).toString("hex"));
        const device = await repository.putPart({ deviceId: id, part, tokenSha256, unitId: null, cable, now: now() });
        return { device: await kept("changed", device), part };
      }),
    removeBoard: async (id, part) =>
      await alone(async () => {
        board(id, part);
        const device = await repository.removePart(id, part);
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
        unknown.set(
          id,
          claims.filter((_, index) => seen[index] === false),
        );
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
    arrived: async (id, part) => {
      const board = devices.find((device) => device.id === id)?.parts.find((one) => one.part === part);
      if (board === undefined || board.cable === null) return false;
      await came(id, part);
      return true;
    },
    onChange: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at !== -1) listeners.splice(at, 1);
      };
    },
  };
}

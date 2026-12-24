import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { NamedDeviceIdSchema, NamedDeviceNameSchema, TaviError } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, writeJsonAtomic } from "@tavi/node-kit";
import { z } from "zod";

import { DEVICE_STATE_DIRECTORY } from "./state.js";

/**
 * The devices an ordinary owner serves by name (`tavi device add`): a list in the data directory, which the command
 * writes and the owner reads. Each has a device folder of its own, so which folder a request came through says which
 * device is speaking, and a folder only the owner enters for what is kept of it.
 */

/** The list, under the data directory. */
export const NAMED_DEVICES_FILE = "devices.json";
/** The folder of the devices' own device folders, under the data directory. */
const NAMED_DEVICES_DIRECTORY = "devices";
/** The most devices one owner serves: each holds a socket and up to three connections. */
export const NAMED_DEVICES_MAX = 16;

export interface NamedDevice {
  readonly id: string;
  readonly name: string;
  /** Its screen may approve what stays on this machine (`tavi device approvals`): off until the person turns it on. */
  readonly approves?: true;
}

const NamedDevicesSchema = z.object({
  devices: z
    .array(z.object({ id: NamedDeviceIdSchema, name: NamedDeviceNameSchema, approves: z.literal(true).optional() }))
    .max(NAMED_DEVICES_MAX),
});

/** The folder device `id`'s sidecar connects through: its socket, cookie and discovery record. */
export const namedDeviceFolder = (dataDirectory: string, id: string): string => join(dataDirectory, NAMED_DEVICES_DIRECTORY, id);

/** The folder the owner alone keeps device `id`'s chat and mute switch in. Apart from the main device's files, whose names an id could take. */
export const namedDeviceStateFolder = (dataDirectory: string, id: string): string =>
  join(dataDirectory, DEVICE_STATE_DIRECTORY, "named", id);

/** The devices listed, in the order they were added; none when there is no list. A list that cannot be read is an error, never an empty one. */
export function readNamedDevices(dataDirectory: string): readonly NamedDevice[] {
  const path = join(dataDirectory, NAMED_DEVICES_FILE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new TaviError("UNAVAILABLE", `the list of devices ${path} could not be read: ${errorMessage(error)}`);
  }
  try {
    return NamedDevicesSchema.parse(JSON.parse(text)).devices.map(({ id, name, approves }) => ({
      id,
      name,
      ...(approves === undefined ? {} : { approves }),
    }));
  } catch {
    throw new TaviError("UNAVAILABLE", `the list of devices ${path} is not one tavi wrote: mend it, or move it aside and add them again`);
  }
}

function writeNamedDevices(dataDirectory: string, devices: readonly NamedDevice[]): void {
  makePrivateDirectory(dataDirectory);
  writeJsonAtomic(join(dataDirectory, NAMED_DEVICES_FILE), { devices }, { mode: 0o600, indent: 2, trailingNewline: true });
}

/** Ids name folders, and some file systems ignore case; names tell chats apart, which case alone does not. */
const same = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

function nameOf(name: string, others: readonly NamedDevice[]): string {
  const parsed = NamedDeviceNameSchema.safeParse(name);
  if (!parsed.success) throw new TaviError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "that is not a device's name");
  const taken = others.find((device) => same(device.name, parsed.data));
  if (taken !== undefined)
    throw new TaviError("INVALID_INPUT", `${taken.id} is already called ${taken.name}: its chat could not be told from this one's`);
  return parsed.data;
}

function listed(devices: readonly NamedDevice[], id: string): NamedDevice {
  const device = devices.find((one) => one.id === id);
  if (device === undefined) throw new TaviError("INVALID_INPUT", `no device is called ${JSON.stringify(id)}: see tavi device list`);
  return device;
}

/** Adds device `id`, called `name` (its id when none is given). */
export function addNamedDevice(dataDirectory: string, id: string, name = id): NamedDevice {
  const parsed = NamedDeviceIdSchema.safeParse(id);
  if (!parsed.success) throw new TaviError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "that is not a device's id");
  const devices = readNamedDevices(dataDirectory);
  const taken = devices.find((device) => same(device.id, id));
  if (taken !== undefined) throw new TaviError("INVALID_INPUT", `there is a device ${taken.id} already`);
  if (devices.length >= NAMED_DEVICES_MAX)
    throw new TaviError("INVALID_INPUT", `one tavi serves at most ${String(NAMED_DEVICES_MAX)} devices: remove one first`);
  const device = { id, name: nameOf(name, devices) };
  writeNamedDevices(dataDirectory, [...devices, device]);
  return device;
}

/** Calls device `id` `name` from now on: its id, its folder and its chat stay. */
export function renameNamedDevice(dataDirectory: string, id: string, name: string): NamedDevice {
  const devices = readNamedDevices(dataDirectory);
  const device = {
    ...listed(devices, id),
    name: nameOf(
      name,
      devices.filter((one) => one.id !== id),
    ),
  };
  writeNamedDevices(
    dataDirectory,
    devices.map((one) => (one.id === id ? device : one)),
  );
  return device;
}

/** Whether the person lets device `id` approve on its own screen (`tavi device approvals`), as the list says now. */
export function deviceApproves(dataDirectory: string, id: string): boolean {
  return readNamedDevices(dataDirectory).some((device) => device.id === id && device.approves === true);
}

/** Lets device `id` approve on its own screen, or no longer. An owner that is running holds to it from the next answer. */
export function setNamedDeviceApprovals(dataDirectory: string, id: string, on: boolean): NamedDevice {
  const devices = readNamedDevices(dataDirectory);
  const { approves: _before, ...rest } = listed(devices, id);
  const device: NamedDevice = on ? { ...rest, approves: true } : rest;
  writeNamedDevices(
    dataDirectory,
    devices.map((one) => (one.id === id ? device : one)),
  );
  return device;
}

/**
 * Takes device `id` off the list, and forgets which chat was its own: the chat stays, and a device added under the
 * same id later begins another. An owner that is running refuses it from its next request.
 */
export function removeNamedDevice(dataDirectory: string, id: string): NamedDevice {
  const devices = readNamedDevices(dataDirectory);
  const device = listed(devices, id);
  writeNamedDevices(
    dataDirectory,
    devices.filter((one) => one.id !== id),
  );
  rmSync(namedDeviceStateFolder(dataDirectory, id), { recursive: true, force: true });
  return device;
}

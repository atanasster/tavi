import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DEVICES_MAX, NamedDeviceIdSchema, NamedDeviceNameSchema, TaviError } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { z } from "zod";

import { DEVICE_STATE_DIRECTORY } from "./state.js";

/**
 * Where a device served by name (`tavi device add`) has its files. Each has a device folder of its own, so which folder
 * a request came through says which device is speaking, and a folder only the owner enters for what is kept of it.
 */

/** The list of devices an earlier release kept, under the data directory: read into the database once, and left as it is. */
export const LISTED_DEVICES_FILE = "devices.json";
/** The folder of the devices' own device folders, under the data directory. */
export const NAMED_DEVICES_DIRECTORY = "devices";
interface ListedDevice {
  readonly id: string;
  readonly name: string;
  readonly approves?: true;
}

const ListedDevicesSchema = z.object({
  devices: z
    .array(z.object({ id: NamedDeviceIdSchema, name: NamedDeviceNameSchema, approves: z.literal(true).optional() }))
    .max(DEVICES_MAX),
});

/** The folder device `id`'s sidecar connects through: its socket, cookie and discovery record. */
export const namedDeviceFolder = (dataDirectory: string, id: string): string => join(dataDirectory, NAMED_DEVICES_DIRECTORY, id);

/** When device `id`'s timers run out, which the door keeps in the folder it connects through. */
export const DEVICE_TIMERS_FILE = "timers.json";

/** The folder the owner alone keeps device `id`'s chat and mute switch in. Apart from the main device's files, whose names an id could take. */
export const namedDeviceStateFolder = (dataDirectory: string, id: string): string =>
  join(dataDirectory, DEVICE_STATE_DIRECTORY, "named", id);

/** The devices listed, in the order they were added; none when there is no list. A list that cannot be read is an error, never an empty one. */
export function readListedDevices(dataDirectory: string): readonly ListedDevice[] {
  const path = join(dataDirectory, LISTED_DEVICES_FILE);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new TaviError("UNAVAILABLE", `the list of devices ${path} could not be read: ${errorMessage(error)}`);
  }
  try {
    return ListedDevicesSchema.parse(JSON.parse(text)).devices.map(({ id, name, approves }) => ({
      id,
      name,
      ...(approves === undefined ? {} : { approves }),
    }));
  } catch {
    throw new TaviError("UNAVAILABLE", `the list of devices ${path} is not one tavi wrote: mend it, or move it aside`);
  }
}

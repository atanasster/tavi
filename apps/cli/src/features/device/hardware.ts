import { join } from "node:path";

import {
  DEVICE_SOCKET_FILE,
  deviceKey,
  freeDeviceHandle,
  type HardwareList,
  TaviError,
  type DeviceRecord,
  type HardwarePayload,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { socketPathTooLong } from "../../server/device-endpoint.js";
import { refusalFrom, refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import type { Door } from "../door/owner.js";
import { isPage, type Caller } from "../people/caller.js";
import { manifestReviews, manifestsOf, takeHandedManifest } from "./manifests.js";
import { namedDeviceFolder } from "./named.js";
import type { DeviceRegistry } from "./registry.js";

export interface HardwareDependencies {
  readonly registry: DeviceRegistry;
  readonly dataDirectory: string;
  readonly platform: NodeJS.Platform;
  /** Whether device `id`'s endpoint is open; while the owner starts, once that is known. */
  readonly answers: (id: string) => Promise<boolean>;
  /** Why what lets a board in, puts a description in force or takes a device out waits for the caller's password again. */
  readonly unproven: (password: string | undefined) => Promise<IpcRefusal | undefined>;
  /** What it, or each of its boards, says now. */
  readonly reports: (device: DeviceRecord) => Promise<ServedDeviceInfo["reports"]>;
  /** Whether boards can dial in; undefined with no owner. */
  readonly door: () => Promise<HardwareList["door"]>;
  /** A `tavi door serve` is running. */
  readonly doorRuns: () => Promise<boolean>;
  /** Device `id` has a sidecar of its own, connected now. */
  readonly hasSidecar: (id: string) => boolean;
  /** A code for a board of device `id`, or for one in the place of `replaces`; undefined with no owner, when nobody could take the board in. */
  readonly pair: ((id: string, replaces?: string) => Promise<ReturnType<Door["pair"]>>) | undefined;
}

/** `hardware`: the devices the owner serves, for whoever runs this computer. */
export async function hardwareCommand(deps: HardwareDependencies, payload: HardwarePayload, caller: Caller): Promise<IpcAnswer<unknown>> {
  const { registry } = deps;
  // Who may approve at all is the host's to say: whoever holds a page's sign-in could then approve on a device.
  if (payload.action === "approvals" && isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.hardware.terminalOnly");
  // A port is a file of this computer's, and what is on it is trusted for being there.
  if (payload.action === "plug" && isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.hardware.plugAtTerminal");
  const shown = async (device: DeviceRecord): Promise<ServedDeviceInfo> => ({
    ...device,
    manifests: await manifestsOf(registry, device),
    reports: await deps.reports(device),
    folder: namedDeviceFolder(deps.dataDirectory, device.id),
    answers: await deps.answers(device.id),
  });
  const changed = async (device: Promise<DeviceRecord>): Promise<IpcAnswer<unknown>> => ({
    ok: true,
    result: { device: await shown(await device) },
  });
  /** Why device `id` takes no boards: one watch each, and a board's would take the reminders and cards from its sidecar. */
  const takesNoBoards = (id: string): IpcRefusal | undefined => {
    const device = registry.get(id);
    if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
    return device.parts.length === 0 && deps.hasSidecar(id) ? refuseKeyed("CONFLICT", "error.hardware.hasSidecar", { id }) : undefined;
  };
  try {
    switch (payload.action) {
      case "list":
        return {
          ok: true,
          result: { devices: await Promise.all(registry.list().map(shown)), ...definedOnly({ door: await deps.door() }) },
        };
      case "show": {
        const device = registry.get(payload.id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id: payload.id });
        return { ok: true, result: { device: await shown(device), reviews: await manifestReviews(registry, device) } };
      }
      case "add": {
        // Said now, and not by an owner that then serves without it.
        const tooLong = (id: string): TaviError | undefined =>
          deps.platform === "win32"
            ? undefined
            : socketPathTooLong(
                join(namedDeviceFolder(deps.dataDirectory, id), DEVICE_SOCKET_FILE),
                "The device folder",
                "id, or --data-dir",
              );
        const { name } = payload;
        let { id } = payload;
        if (id === undefined) {
          if (name === undefined) return refuseKeyed("INVALID_INPUT", "error.hardware.badName");
          const taken = registry.list().map((device) => deviceKey(device.id));
          id = freeDeviceHandle(name, taken);
          // Whoever gave the name alone cannot give a shorter id.
          if (tooLong(id) !== undefined) id = freeDeviceHandle("", taken);
        }
        const refused = tooLong(id);
        if (refused !== undefined) throw refused;
        return await changed(registry.add(id, name));
      }
      case "rename":
        return await changed(registry.rename(payload.id, payload.name));
      case "area":
        return await changed(registry.place(payload.id, payload.area));
      case "button": {
        const { id, button, say, lang = null, on = "hold" } = payload;
        return await changed(say === null ? registry.askNothing(id, button) : registry.ask(id, { button, say, lang, on }));
      }
      case "approvals":
        return await changed(registry.setApprovals(payload.id, payload.on));
      case "remove":
        return (await deps.unproven(payload.password)) ?? (await changed(registry.remove(payload.id)));
      case "forget":
        return (await deps.unproven(payload.password)) ?? (await changed(registry.removeBoard(payload.id, payload.board)));
      case "plug": {
        if (deps.platform === "win32") return refuseKeyed("UNSUPPORTED", "error.hardware.noCables");
        const taken = takesNoBoards(payload.id);
        if (taken !== undefined) return taken;
        const { device, part } = await registry.plug(payload.id, payload.cable, payload.board);
        return { ok: true, result: { device: await shown(device), board: part, running: await deps.doorRuns() } };
      }
      case "describe":
        return await changed(takeHandedManifest(registry, payload.id, payload.board, payload.text));
      case "approve": {
        const { id, board = null, digest } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        const review = (await manifestReviews(registry, device)).find((one) => one.board === board && one.digest === digest);
        if (review === undefined || review.state === "approved") return refuseKeyed("CONFLICT", "error.hardware.anotherWaits", { id });
        const which = board === null ? id : `${id}/${board}`;
        if (review.declares === undefined) return refuseKeyed("CONFLICT", "error.hardware.unreadable", { id: which });
        if (review.texts.some(({ marked }) => marked) && payload.marked !== true)
          return refuseKeyed("CONFLICT", "error.hardware.marked", { id, which });
        return (await deps.unproven(payload.password)) ?? (await changed(registry.approve(id, board, digest)));
      }
      case "pair": {
        const device = registry.get(payload.id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id: payload.id });
        if (deps.pair === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        const taken = takesNoBoards(device.id);
        if (taken !== undefined) return taken;
        const { replaces } = payload;
        if (replaces !== undefined && !device.parts.some(({ part }) => part === replaces))
          return refuseKeyed("NOT_FOUND", "error.hardware.noBoard", { id: device.id, board: replaces });
        const refused = await deps.unproven(payload.password);
        if (refused !== undefined) return refused;
        const code = await deps.pair(device.id, replaces);
        if (!code.ok) return code;
        return { ok: true, result: { device: await shown(device), ...code.result } };
      }
    }
  } catch (error) {
    if (error instanceof TaviError) return refusalFrom(error);
    throw error;
  }
}

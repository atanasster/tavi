import { join } from "node:path";

import { DEVICE_SOCKET_FILE, TaviError, type DeviceRecord, type HardwarePayload, type ServedDeviceInfo } from "@tavi/contracts";

import { socketPathTooLong } from "../../server/device-endpoint.js";
import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import type { Door } from "../door/owner.js";
import { isPage, type Caller } from "../people/caller.js";
import { manifestReviews, manifestsOf } from "./manifests.js";
import { namedDeviceFolder } from "./named.js";
import type { DeviceRegistry } from "./registry.js";

export interface HardwareDependencies {
  readonly registry: DeviceRegistry;
  readonly dataDirectory: string;
  readonly platform: NodeJS.Platform;
  /** Whether device `id`'s endpoint is open; while the owner starts, once that is known. */
  readonly answers: (id: string) => Promise<boolean>;
  /** Device `id` has a sidecar of its own, connected now. */
  readonly hasSidecar: (id: string) => boolean;
  /** A code for a board of device `id`, or for one in the place of `replaces`; undefined with no owner, when nobody could take the board in. */
  readonly pair: ((id: string, replaces?: string) => Promise<ReturnType<Door["pair"]>>) | undefined;
}

/** `hardware`: the devices the owner serves, for whoever runs this computer. */
export async function hardwareCommand(deps: HardwareDependencies, payload: HardwarePayload, caller: Caller): Promise<IpcAnswer<unknown>> {
  const { registry } = deps;
  if (isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.hardware.terminalOnly");
  const shown = async (device: DeviceRecord): Promise<ServedDeviceInfo> => ({
    ...device,
    manifests: await manifestsOf(registry, device),
    folder: namedDeviceFolder(deps.dataDirectory, device.id),
    answers: await deps.answers(device.id),
  });
  const changed = async (device: Promise<DeviceRecord>): Promise<IpcAnswer<unknown>> => ({
    ok: true,
    result: { device: await shown(await device) },
  });
  try {
    switch (payload.action) {
      case "list":
        return { ok: true, result: { devices: await Promise.all(registry.list().map(shown)) } };
      case "show": {
        const device = registry.get(payload.id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id: payload.id });
        return { ok: true, result: { device: await shown(device), reviews: await manifestReviews(registry, device) } };
      }
      case "add": {
        // Said now, and not by an owner that then serves without it.
        const socket = join(namedDeviceFolder(deps.dataDirectory, payload.id), DEVICE_SOCKET_FILE);
        const tooLong = deps.platform === "win32" ? undefined : socketPathTooLong(socket, "The device folder", "id, or --data-dir");
        if (tooLong !== undefined) throw tooLong;
        return await changed(registry.add(payload.id, payload.name));
      }
      case "rename":
        return await changed(registry.rename(payload.id, payload.name));
      case "area":
        return await changed(registry.place(payload.id, payload.area));
      case "approvals":
        return await changed(registry.setApprovals(payload.id, payload.on));
      case "remove":
        return await changed(registry.remove(payload.id));
      case "forget":
        return await changed(registry.removeBoard(payload.id, payload.board));
      case "approve": {
        const { id, board = null, digest } = payload;
        const device = registry.get(id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id });
        const review = (await manifestReviews(registry, device)).find((one) => one.board === board && one.digest === digest);
        // Another came while this one was looked at, or this is none that waits: the registry's refusals, before anything is judged.
        if (review === undefined || review.state === "approved") return refuseKeyed("CONFLICT", "error.hardware.anotherWaits", { id });
        const which = board === null ? id : `${id}/${board}`;
        if (review.declares === undefined) return refuseKeyed("CONFLICT", "error.hardware.unreadable", { id: which });
        if (review.texts.some(({ marked }) => marked) && payload.marked !== true)
          return refuseKeyed("CONFLICT", "error.hardware.marked", { id, which });
        return await changed(registry.approve(id, board, digest));
      }
      case "pair": {
        const device = registry.get(payload.id);
        if (device === undefined) return refuseKeyed("NOT_FOUND", "error.hardware.unknown", { id: payload.id });
        if (deps.pair === undefined) return refuseKeyed("UNAVAILABLE", "error.hardware.pairNeedsOwner");
        // One watch each: a board's would take the reminders and cards from it.
        if (device.parts.length === 0 && deps.hasSidecar(device.id))
          return refuseKeyed("CONFLICT", "error.hardware.hasSidecar", { id: device.id });
        const { replaces } = payload;
        if (replaces !== undefined && !device.parts.some(({ part }) => part === replaces))
          return refuseKeyed("NOT_FOUND", "error.hardware.noBoard", { id: device.id, board: replaces });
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

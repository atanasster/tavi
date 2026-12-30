import type { HardwareShown, ServedDeviceInfo } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { ask } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";
import { saidKey } from "./use-device-home.js";

/** What a device and its boards say they are, with who may use it: read again when `device`, where the reader has it, says something else. */
export function useDeviceShown(id: string, device?: ServedDeviceInfo) {
  const { client } = useWorkspace();
  return useLoaded(
    () => ask<HardwareShown>(client, "hardware", { action: "show", id }),
    [id, device === undefined ? undefined : saidKey(device), device?.belongsTo],
  );
}

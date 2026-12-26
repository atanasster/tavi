import { actsOf, type DeviceAct } from "./declared.js";
import { toolsOf, type DeviceTool } from "./declared-tools.js";
import type { WatchedDevice } from "./last-heard.js";

/** What a chat can have `watched` do: the acts of any device, and the tools it declares itself. In the chat that is its own (`itself`) the answer is what it says and shows. */
export function doesFor(
  watched: Pick<WatchedDevice, "device" | "approved" | "changedTools" | "catalogs">,
  itself: string | undefined,
): { readonly acts: readonly DeviceAct[]; readonly tools: readonly DeviceTool[] } {
  const acts = actsOf(watched.device, watched.approved);
  return { acts: watched.device.id === itself ? [] : acts, tools: toolsOf(watched, acts) };
}

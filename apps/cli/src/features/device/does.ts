import { manifestBodies, type DeviceManifest } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { actsOf, type DeviceAct } from "./declared.js";
import { toolsOf, type DeviceTool } from "./declared-tools.js";
import type { WatchedDevice } from "./last-heard.js";
import { movesAtAll, type Movement } from "./movers.js";

type Doer = Pick<WatchedDevice, "device" | "approved" | "changedTools" | "catalogs">;

/** What a rule, or a device's note of the others, can have `watched` do: the acts of any device, and the tools it declares itself, but for those that move it about. In the chat that is its own (`itself`) the answer is what it says and shows. */
export function doesFor(
  watched: Doer,
  itself: string | undefined,
): { readonly acts: readonly DeviceAct[]; readonly tools: readonly DeviceTool[] } {
  const acts = actsOf(watched.device, watched.approved);
  return { acts: watched.device.id === itself ? [] : acts, tools: toolsOf(watched, acts) };
}

/** What a chat may have a device do: of one that moves also to point its head, and to stop. */
export type ChatAct = DeviceAct | "look_at" | "stop";

/** A head that a chat may point: its controller passed its check, and a person approved that it is one. */
export interface DeviceHead {
  readonly controller: string;
  /** How far from straight ahead it goes, to either side. */
  readonly panDeg: number;
  readonly tiltDeg: number;
  /** It stands still so soon once it is told to, by what it says of itself. */
  readonly stopMs?: number | undefined;
  readonly movement: Movement & { readonly board: string };
  /** It says that it notices people by itself, which nobody has checked. */
  readonly detectsPeople: boolean;
  /** Its camera sees where it points. */
  readonly sees: boolean;
}

/** How far the head of a device that does not say goes at most, as `motion.look_at` takes it. */
const HEAD_LIMITS = { panDeg: 180, tiltDeg: 90 } as const;

function headOf({ device: { parts }, approved }: Doer): DeviceHead | undefined {
  for (const { part: board, controllers = [] } of parts) {
    const [controller] = controllers;
    const manifest = approved.get(board);
    if (controller === undefined || manifest === undefined) continue;
    const body = manifestBodies(manifest).find(
      ({ capabilities }) => capabilities?.moves?.kind === "head" && capabilities.moves.goals.includes("look_at"),
    );
    const moves = body?.capabilities?.moves;
    if (moves === undefined) continue;
    const { limits, detectsPeople, stopMs } = moves;
    return {
      controller,
      panDeg: Math.min(limits?.panDeg ?? HEAD_LIMITS.panDeg, HEAD_LIMITS.panDeg),
      tiltDeg: Math.min(limits?.tiltDeg ?? HEAD_LIMITS.tiltDeg, HEAD_LIMITS.tiltDeg),
      ...definedOnly({ stopMs }),
      // A controller is told where to point and nothing else: whatever announces it is not on its line.
      movement: { kind: "gesture", board },
      detectsPeople: detectsPeople === true,
      sees: manifestBodies(manifest).some(({ capabilities }) => capabilities?.sees !== undefined),
    };
  }
  return undefined;
}

/** The boards that declare a `stop` of their own, of whatever class, that takes nothing it must be given. */
export const stopsOf = (
  approved: ReadonlyMap<string | null, DeviceManifest>,
  { parts }: Pick<Doer["device"], "parts">,
): readonly (string | null)[] =>
  (parts.length === 0 ? [null] : parts.map(({ part }) => part)).filter((board) => {
    const manifest = approved.get(board);
    return (
      manifest !== undefined &&
      manifestBodies(manifest).some(({ tools = [] }) =>
        tools.some(({ name, inputSchema }) => name === "stop" && (inputSchema.required ?? []).length === 0),
      )
    );
  });

/** What a chat can have `watched` do, once a person agreed where one has to. */
export function doesForChat(
  watched: Doer,
  itself: string | undefined,
): { readonly acts: readonly ChatAct[]; readonly tools: readonly DeviceTool[]; readonly head?: DeviceHead } {
  const head = headOf(watched);
  const canStop = [...watched.approved.values()].some(movesAtAll) || stopsOf(watched.approved, watched.device).length > 0;
  const own = actsOf(watched.device, watched.approved);
  const moving: readonly ChatAct[] = [...(head === undefined ? [] : (["look_at"] as const)), ...(canStop ? (["stop"] as const) : [])];
  return {
    acts: [...(watched.device.id === itself ? [] : own), ...moving],
    tools: toolsOf(watched, [...own, ...moving], { moving: true }),
    ...(head === undefined ? {} : { head }),
  };
}

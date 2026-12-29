import type { HardwareHome, HardwarePayload, ServedDeviceInfo } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";

type Asked = Extract<HardwarePayload, { readonly action: "room" | "remember" | "screen" | "comfortable" }>;
/** A change of the home, or of what a device is in it, without which device is asked. */
export type HomeChange = Asked extends infer One ? (One extends Asked ? Omit<One, "id"> : never) : never;

/** Changes when a device or a board of it says something else of itself, or somebody approves what it said. */
export const saidKey = ({ manifests }: Pick<ServedDeviceInfo, "manifests">): string =>
  manifests.map(({ board, digest, state }) => `${board ?? ""}:${digest}:${state}`).join("\n");

/** What device `id` measures and shows in the home, read again when `said` (`saidKey`) changes, beside what the home has: its rooms, what it remembers, what is comfortable. */
export function useDeviceHome(
  id: string,
  said = "",
): {
  readonly home: HardwareHome | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly reload: () => void;
  readonly change: (asked: HomeChange) => Promise<Outcome<HardwareHome>>;
} {
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareHome>(client, "hardware", { action: "home", id } satisfies HardwarePayload),
    [id, said],
  );
  const change = async (asked: HomeChange): Promise<Outcome<HardwareHome>> => {
    const answer = await ask<HardwareHome>(client, "hardware", { ...asked, id } as Asked);
    if (answer.ok) replace(answer.value);
    return answer;
  };
  return { home: data, error, loading: loading && data === undefined, reload, change };
}

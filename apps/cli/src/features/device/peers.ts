import {
  DEVICE_KINDS,
  DEVICE_PEERS_MAX,
  LinkNameSchema,
  manifestBodies,
  type AsyncPersistenceRepositories,
  type DeviceKind,
  type DevicePeer,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { nameOf, nobodyIsAsked } from "./call-tool.js";
import { hasChat } from "./declared.js";
import { doesFor, doesForChat } from "./does.js";
import type { WatchedDevice } from "./last-heard.js";
import { readable } from "./reach.js";
import type { DeviceRegistry } from "./registry.js";

/** Which other devices one may reach, for code of its own that acts with no agent: what a person said, and no more. */

export interface PeersDependencies {
  readonly registry: Pick<DeviceRegistry, "get" | "list" | "manifests">;
  readonly repositories: {
    readonly permits: Pick<AsyncPersistenceRepositories["permits"], "list">;
    readonly chatReach: Pick<AsyncPersistenceRepositories["chatReach"], "permits">;
    readonly deviceRules: Pick<AsyncPersistenceRepositories["deviceRules"], "list">;
  };
  readonly look: (deviceId: string) => Promise<WatchedDevice | undefined>;
}

/** Whether a device is of each kind, by what was approved of it. */
const IS: Record<DeviceKind, (watched: WatchedDevice) => boolean> = {
  mover: ({ approved }) =>
    [...approved.values()].some((manifest) =>
      manifestBodies(manifest).some(
        ({ capabilities, tools = [] }) => capabilities?.moves !== undefined || tools.some(({ exec }) => exec.class === "move"),
      ),
    ),
  speaker: (watched) => doesFor(watched, undefined).acts.includes("say"),
  screen: (watched) => doesFor(watched, undefined).acts.includes("show"),
  camera: (watched) => doesFor(watched, undefined).acts.includes("look"),
  // How full its battery is, or what is wrong with it, is no measuring of anything else.
  sensor: (watched) => readable({ ...watched, can: ["read", "presence"] }).some((one) => one !== "battery" && one !== "faults"),
};
export const isOfKind = (watched: WatchedDevice, kind: DeviceKind): boolean => IS[kind](watched);

/** In the order of their handles. A device that only a rule acts on takes what the rule does, and nothing else. */
export async function peersOf({ registry, repositories, look }: PeersDependencies, deviceId: string): Promise<readonly DevicePeer[]> {
  const from = { kind: "device", id: deviceId } as const;
  const [permits, chats, rules] = await Promise.all([
    repositories.permits.list(from),
    repositories.chatReach.permits(from),
    repositories.deviceRules.list(deviceId),
  ]);
  const peerOf = async (id: string, handle: string): Promise<readonly DevicePeer[]> => {
    // One that hears of its faults alone is told of nothing else about it.
    const permit = permits.find((one) => one.device === id && one.can.includes("see"));
    const chat = chats.find(({ to }) => to.kind === "device" && to.id === id);
    const ruled = rules.flatMap(({ does }) => {
      if (does.do === "tell") return does.to.kind === "device" && does.to.id === id ? ["send"] : [];
      if (does.do === "ask" || does.device !== id) return [];
      return [does.do === "stop" ? "stop" : does.tool];
    });
    if (permit === undefined && chat === undefined && ruled.length === 0) return [];
    const watched = await look(id);
    if (watched === undefined) return [];
    const { acts, tools } = doesFor(watched, undefined);
    const canStop = doesForChat(watched, undefined).acts.includes("stop");
    const can = permit?.can ?? [];
    const free = [...acts, ...tools].filter((one) => nobodyIsAsked({ ...watched, can }, deviceId, one));
    const talks = await hasChat(registry, watched.device);
    // What a rule or a permit says stays when a new manifest leaves the device without it, and is no use until it has it again.
    const has = (name: string): boolean => {
      if (name === "stop") return true;
      return name === "send" || name === "ask" ? talks : [...acts, ...tools].some((one) => nameOf(one) === name);
    };
    const takes = [
      // Whoever is told of a device that can may have it stop. It is first, since a short line leaves out the last.
      ...((can.length > 0 && canStop) || ruled.includes("stop") ? ["stop"] : []),
      ...can.filter((one) => one === "read" || one === "presence"),
      ...free.map(nameOf),
      ...[...(chat?.can ?? []).filter((one) => one !== "wake"), ...ruled].filter(has),
    ].filter((name) => LinkNameSchema.safeParse(name).success);
    const kind = DEVICE_KINDS.find((one) => isOfKind(watched, one));
    return [{ handle, ...definedOnly({ kind }), takes: [...new Set(takes)].slice(0, 16) }];
  };
  const others = registry
    .list()
    .filter(({ id }) => id !== deviceId)
    .toSorted((one, other) => (one.handle < other.handle ? -1 : 1));
  const peers = await Promise.all(others.map(async ({ id, handle }) => await peerOf(id, handle)));
  return peers.flat().slice(0, DEVICE_PEERS_MAX);
}

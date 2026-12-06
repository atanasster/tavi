import type { ChannelsPayload } from "@tavi/contracts";

import { channelsCommand } from "../../src/features/channels/owner.js";
import type { TaviRuntime } from "../../src/runtime/types.js";

type ChannelsDependencies = Parameters<typeof channelsCommand>[0];

/** What the owner's `channels` command is handed, from a composed runtime; `extra` adds or replaces any of it. */
function channelsDependencies(runtime: TaviRuntime, extra: Partial<ChannelsDependencies> = {}): ChannelsDependencies {
  return {
    dataDirectory: runtime.dataDirectory,
    repositories: runtime.store.asPort().repositories,
    channels: runtime.channels,
    messaging: runtime.messaging,
    reload: (workspaceId) => runtime.reloadChannels(workspaceId),
    applyIngress: () => runtime.applyIngress(),
    pairings: runtime.pairings,
    oauth: runtime.oauthFlows,
    revokeToken: (connection, revokeOptions) => runtime.oauthBroker.revoke(connection, revokeOptions),
    now: () => runtime.clock.now(),
    ...extra,
  };
}

/** One `channels` request, answered by the owner's own command. */
export const channels = async <T>(runtime: TaviRuntime, payload: ChannelsPayload, extra?: Partial<ChannelsDependencies>): Promise<T> =>
  (await channelsCommand(channelsDependencies(runtime, extra), payload)).result as T;

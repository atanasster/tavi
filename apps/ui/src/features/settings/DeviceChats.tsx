import type { ChatsAnswer, ServedDeviceInfo } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChatPermits, reachableFrom } from "../chat/ChatPermits.js";
import { useWorkspace } from "../shell/Workspace.js";

/** Whom a device's own chat may write to. Nobody stands there to say yes: it reaches what is ticked here, and nothing else. */
export function DeviceChats({ device: { id, name } }: { readonly device: Pick<ServedDeviceInfo, "id" | "name"> }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<ChatsAnswer>(client, "chats", { action: "list", workspaceId }),
    [id],
  );
  const { busy, note, tone, run } = useAction(() => undefined);
  const reachable = data === undefined ? undefined : reachableFrom(data, { kind: "device", id });
  const alone = reachable !== undefined && reachable.chats.length + reachable.devices.length === 0;
  const isShared = data?.devices.find((one) => one.id === id)?.household === true;
  const none = isShared ? "settings.hardware.chatsNoneShared" : "settings.hardware.chatsNone";
  // One that answers nobody, measures nothing and does nothing has no chat; another person's is theirs alone to write to.
  if (data !== undefined && !data.devices.some((one) => one.id === id)) return null;
  return (
    <SettingGroup
      title={t("settings.hardware.chats")}
      about={t(alone ? none : isShared ? "settings.hardware.chatsHintShared" : "settings.hardware.chatsHint")}
    >
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined || alone ? null : (
        <ChatPermits
          label={t("settings.hardware.chatsOf", { name })}
          from={{ kind: "device", id }}
          answer={data}
          busy={busy !== undefined}
          change={(payload, done) =>
            void run("permit", async () => {
              const saved = await ask<ChatsAnswer>(client, "chats", { ...payload, workspaceId });
              if (saved.ok) replace(saved.value);
              return mapOutcome(saved, done);
            })
          }
        />
      )}
    </SettingGroup>
  );
}

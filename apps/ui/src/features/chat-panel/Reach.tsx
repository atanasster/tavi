import { CHAT_HANDLE_MAX, ChatHandleSchema, type ChatsAnswer, type ChatsPayload } from "@tavi/contracts";
import { useState } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type SettingsClient } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { FieldParts } from "../../ui/Field.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { ChatPermits } from "../chat/ChatPermits.js";
import type { ChatReach } from "../chat/shared-chat.js";
import { useWorkspace } from "../shell/Workspace.js";

/** What the reader's other chats call this one, and which of them it may write to without asking them first. */
export function Reach({ client, taskId, reach }: { readonly client: SettingsClient; readonly taskId: string; readonly reach: ChatReach }) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const {
    data: answer,
    error,
    loading,
    reload,
    replace,
  } = useLoaded(() => ask<ChatsAnswer>(client, "chats", { action: "list", workspaceId }), [taskId]);
  const { busy, note, tone, run } = useAction(() => undefined);
  const named = answer?.chats.find((chat) => chat.taskId === taskId);
  const [typed, setTyped] = useState<string>();
  /** Whether what was typed was tried and is no name. */
  const [bad, setBad] = useState(false);
  const change = async (payload: ChatsPayload, done: () => string): Promise<void> =>
    await run(payload.action, async () => {
      const saved = await ask<ChatsAnswer>(client, "chats", payload);
      if (saved.ok) {
        replace(saved.value);
        setTyped(undefined);
      }
      return mapOutcome(saved, done);
    });
  const name = (handle: string | null): void =>
    void change({ action: "name", workspaceId, chat: taskId, handle }, () =>
      handle === null ? translateNow("chatPanel.reach.unnamed") : translateNow("chatPanel.reach.named", { name: handle }),
    );
  const others = [...(answer?.chats ?? []).filter((chat) => chat.taskId !== taskId), ...(answer?.devices ?? [])];
  const handle = typed ?? named?.handle ?? "";
  return (
    <section aria-label={t("chatPanel.reach.label")}>
      <LoadState error={error} reload={reload} loading={loading && answer === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {reach.name ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (handle === "" || handle === named?.handle) return;
            const fits = ChatHandleSchema.safeParse(handle).success;
            setBad(!fits);
            if (fits) name(handle);
          }}
        >
          <FieldParts
            label={t("chatPanel.reach.name")}
            hint={t("chatPanel.reach.nameHint")}
            error={bad ? t("chatPanel.reach.badName") : undefined}
          >
            <input
              type="text"
              value={handle}
              maxLength={CHAT_HANDLE_MAX}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              onChange={({ target }) => {
                setBad(false);
                setTyped(target.value.toLowerCase().replace(/[\s_]+/g, "-"));
              }}
            />
          </FieldParts>
          <p className="actions">
            <Button type="submit" size="sm" disabled={busy !== undefined || answer === undefined}>
              {t("chatPanel.reach.save")}
            </Button>
            {named === undefined ? null : (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy !== undefined}
                onClick={() => {
                  setBad(false);
                  name(null);
                }}
              >
                {t("chatPanel.reach.takeBack")}
              </Button>
            )}
          </p>
        </form>
      ) : (
        <p className="muted">{t("chatPanel.reach.home")}</p>
      )}
      {!reach.writes ? (
        <p className="muted">{t("chatPanel.reach.sharedWrites")}</p>
      ) : others.length === 0 ? null : (
        <>
          <p className="muted">{t("chatPanel.reach.mayHint")}</p>
          {answer === undefined ? null : (
            <ChatPermits
              label={t("chatPanel.reach.label")}
              from={{ kind: "chat", id: taskId }}
              answer={answer}
              busy={busy !== undefined}
              change={(payload, done) => void change({ ...payload, workspaceId }, done)}
            />
          )}
          {answer?.devices.length === 0 ? null : <p className="muted">{t("chatPanel.reach.devicesHint")}</p>}
        </>
      )}
    </section>
  );
}

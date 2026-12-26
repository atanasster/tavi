import {
  CHAT_PERMITS,
  chatPermitsWhole,
  HOME_HANDLE,
  sameChatEnd,
  type ChatEnd,
  type ChatPermitName,
  type ChatsAnswer,
  type ChatsPayload,
} from "@tavi/contracts";

import { translateNow, useT } from "../../lib/i18n.js";

const WORDS = {
  send: "chatPermits.send",
  wake: "chatPermits.wake",
  ask: "chatPermits.ask",
} as const satisfies Record<ChatPermitName, string>;
/** Each message to a device is answered there at once: there is no turn of its own to wait for. */
const OF_A_DEVICE = { send: "chatPermits.tell", ask: "chatPermits.ask" } as const;

/** Whom `from`, a chat or a device, may write to without anybody being asked: each of the reader's other named chats and each device. */
export function ChatPermits({
  from,
  answer,
  busy,
  change,
}: {
  readonly from: ChatEnd;
  readonly answer: Pick<ChatsAnswer, "chats" | "devices" | "permits">;
  readonly busy: boolean;
  /** Asks the owner for it, and says `done` once it is kept. */
  readonly change: (payload: Extract<ChatsPayload, { readonly action: "permit" }>, done: () => string) => void;
}) {
  const t = useT();
  const others = [
    ...answer.chats.map(({ taskId, handle, title, of }) => ({
      end: { kind: "chat", id: taskId } as const,
      handle,
      label: of === undefined ? handle : t("chatPermits.of", { name: handle, who: of }),
      more: handle === HOME_HANDLE ? undefined : title,
    })),
    ...answer.devices.map(({ id, handle, name }) => ({
      end: { kind: "device", id } as const,
      handle,
      label: t("chatPermits.device", { name: handle }),
      more: name.toLowerCase() === handle ? undefined : name,
    })),
  ].filter(({ end }) => !sameChatEnd(end, from));
  return (
    <>
      {others.map(({ end, handle, label, more }) => {
        const can = answer.permits.find((one) => sameChatEnd(one.from, from) && sameChatEnd(one.to, end))?.can ?? [];
        const words: Partial<Record<ChatPermitName, (typeof WORDS)[ChatPermitName] | "chatPermits.tell">> =
          end.kind === "device" ? OF_A_DEVICE : WORDS;
        const permit = (one: ChatPermitName, on: boolean): void => {
          // A message that begins a turn is a message left.
          const next = on ? chatPermitsWhole([...can, one]) : can.filter((had) => had !== one && !(one === "send" && had === "wake"));
          change({ action: "permit", from: from.id, to: end.id, can: [...next] }, () =>
            translateNow("chatPermits.permitted", { name: handle }),
          );
        };
        return (
          <fieldset className="choices" key={`${end.kind}:${end.id}`}>
            <legend>
              {label}
              {more === undefined ? null : <span className="muted"> · {more}</span>}
            </legend>
            {CHAT_PERMITS.map((one) => {
              const word = words[one];
              return word === undefined ? null : (
                <label key={one}>
                  <input
                    type="checkbox"
                    checked={can.includes(one)}
                    disabled={busy}
                    onChange={({ target }) => permit(one, target.checked)}
                  />
                  {t(word)}
                </label>
              );
            })}
          </fieldset>
        );
      })}
    </>
  );
}

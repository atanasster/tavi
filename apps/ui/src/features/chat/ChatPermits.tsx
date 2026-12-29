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
import { TickTable } from "../../ui/TickTable.js";

const WORDS = {
  send: "chatPermits.send",
  wake: "chatPermits.wake",
  ask: "chatPermits.ask",
} as const satisfies Record<ChatPermitName, string>;
/** What `from` could write to: a person's chat to every other end, a device to what is of whoever it belongs to. */
export function reachableFrom(
  { chats, devices }: Pick<ChatsAnswer, "chats" | "devices">,
  from: ChatEnd,
): Pick<ChatsAnswer, "chats" | "devices"> {
  if (from.kind === "chat") return { chats: chats.filter(({ taskId }) => taskId !== from.id), devices };
  const isShared = devices.find(({ id }) => id === from.id)?.household;
  return {
    chats: isShared === true ? [] : chats,
    devices: devices.filter(({ id, household }) => id !== from.id && household === isShared),
  };
}

/** Whom `from`, a chat or a device, may write to without anybody being asked: each of the reader's other named chats and each device. */
export function ChatPermits({
  label,
  from,
  answer,
  busy,
  change,
}: {
  readonly label: string;
  readonly from: ChatEnd;
  readonly answer: Pick<ChatsAnswer, "chats" | "devices" | "permits">;
  readonly busy: boolean;
  /** Asks the owner for it, and says `done` once it is kept. */
  readonly change: (payload: Extract<ChatsPayload, { readonly action: "permit" }>, done: () => string) => void;
}) {
  const t = useT();
  const { chats, devices } = reachableFrom(answer, from);
  const others = [
    ...chats.map(({ taskId, handle, title, of }) => ({
      end: { kind: "chat", id: taskId } as const,
      handle,
      label: of === undefined ? handle : t("chatPermits.of", { name: handle, who: of }),
      more: handle === HOME_HANDLE ? undefined : title,
    })),
    ...devices.map(({ id, handle, name }) => ({
      end: { kind: "device", id } as const,
      handle,
      label: t("chatPermits.device", { name: handle }),
      more: name.toLowerCase() === handle ? undefined : name,
    })),
  ];
  const canOf = (end: ChatEnd): readonly ChatPermitName[] =>
    answer.permits.find((one) => sameChatEnd(one.from, from) && sameChatEnd(one.to, end))?.can ?? [];
  const permit = (to: string, one: ChatPermitName, on: boolean): void => {
    const other = others.find(({ end }) => end.id === to);
    if (other === undefined) return;
    const can = canOf(other.end);
    // A message that begins a turn is a message left. To a device each is answered there at once: it has no turn to wait for.
    const next = on ? chatPermitsWhole([...can, one]) : can.filter((had) => had !== one && !(one === "send" && had === "wake"));
    change({ action: "permit", from: from.id, to, can: [...next] }, () => translateNow("chatPermits.permitted", { name: other.handle }));
  };
  return (
    <TickTable
      label={label}
      who={t("chatPermits.who")}
      columns={CHAT_PERMITS.map((key) => ({ key, label: t(WORDS[key]) }))}
      rows={others.map(({ end, label: name, more }) => ({
        key: end.id,
        name,
        more,
        ticks: Object.fromEntries(
          CHAT_PERMITS.filter((one) => end.kind === "chat" || one !== "wake").map((one) => [
            one,
            { on: canOf(end).includes(one), ...(end.kind === "device" && one === "send" ? { label: t("chatPermits.tell") } : {}) },
          ]),
        ),
      }))}
      busy={busy}
      onTick={permit}
    />
  );
}

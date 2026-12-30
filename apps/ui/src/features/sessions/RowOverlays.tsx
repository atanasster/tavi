import { useEffect, useRef, useState } from "react";

import { focusPage } from "../../hooks/page.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Failure } from "../../ui/Parts.js";
import { ToastBody } from "../../ui/ToastBody.js";
import { TOAST_MS, type useToast } from "../../hooks/use-toast.js";
import { focusRowMenu } from "../../lib/focus-row-menu.js";
import { rowTitle } from "../center/model.js";
import { listedChat } from "../chat/shared-chat.js";
import { ChatPeople } from "../chat/ShareChat.js";
import type { CanvasState } from "../chat/store/types.js";
import { useAtHome } from "../shell/AtHome.js";
import type { RowSaid, useRowDeeds } from "./use-row-deeds.js";

/** What a row's menu shows over the page: who is in a chat, whether to leave one, and what was just done with its Undo. */
export function RowOverlays({
  shown: { toast, people, leaving, onChanged, onLeft },
  state,
}: {
  readonly shown: ReturnType<typeof useRowDeeds>;
  readonly state: CanvasState;
}) {
  const home = useAtHome();
  return (
    <>
      <RowToast toast={toast} />
      {people === undefined || home === undefined ? null : (
        <ChatPeople
          // As the list has it now: who is in it changes while this is open.
          row={listedChat(state, people.row.taskId) ?? people.row}
          home={home}
          anchor={people.beside}
          onChanged={onChanged}
          onLeft={() => {
            people.close(false);
            onLeft(people.row.taskId);
          }}
          onClose={people.close}
        />
      )}
      {leaving === undefined ? null : <LeaveChat title={rowTitle(leaving.row)} onLeave={leaving.leave} onClose={leaving.close} />}
    </>
  );
}

function LeaveChat({
  title,
  onLeave,
  onClose,
}: {
  readonly title: string;
  readonly onLeave: () => Promise<string | undefined>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [refused, setRefused] = useState<string>();
  return (
    <Confirm
      title={t("sessions.leave.title", { title })}
      message={t("sessions.leave.goes")}
      action={t("sessions.leave")}
      onConfirm={async () => {
        const why = await onLeave();
        setRefused(why);
        return why === undefined;
      }}
      onClose={onClose}
    >
      <Failure message={refused} />
    </Confirm>
  );
}

/**
 * What was just done to a row, with Undo where there is a way back; the page's one announcer says it aloud. Undo takes
 * focus when the row that had it is gone; the page's main part does once the toast goes with it.
 */
function RowToast({ toast: { shown, close, wait } }: { readonly toast: ReturnType<typeof useToast<RowSaid>> }) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false);
  const given = useRef(false);
  const key = shown?.key;
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) {
      given.current = true;
      if (key !== undefined) button.current?.focus();
      else if (hadFocus.current) focusPage();
      given.current = false;
    }
    hadFocus.current = false;
  }, [key]);
  const back = shown?.what.back;
  return (
    <>
      {shown === undefined ? null : (
        <ToastBody key={shown.key} wait={wait} hadFocus={hadFocus} given={given}>
          <span className="undo-toast-text">{shown.what.text}</span>
          {back === undefined ? null : (
            <Button
              ref={button}
              size="sm"
              variant="ghost"
              onClick={() => {
                back.undo();
                close();
                focusRowMenu(back.rowKey, back.within);
              }}
            >
              {t("sessions.undo")}
            </Button>
          )}
          <span className="need-undo-bar" aria-hidden="true" style={{ animationDuration: `${TOAST_MS}ms` }} />
        </ToastBody>
      )}
    </>
  );
}

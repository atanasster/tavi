import { useEffect, useRef, useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Modal } from "../../ui/Modal.js";
import { NewNaming } from "../chat-panel/Naming.js";
import { PurposeField } from "../chat-panel/Purpose.js";
import { BLANK_CHAT, isSetUp, isTooLong, type NewChat } from "./new-chat.js";

/** *New chat with a purpose…*: its icon, its name and what it is for, before anything is said in it. */
export function NewPurposeChat({ onStart, onClose }: { readonly onStart: (chat: NewChat) => void; readonly onClose: () => void }) {
  const t = useT();
  const [chat, setChat] = useState<NewChat>(BLANK_CHAT);
  const name = useRef<HTMLInputElement>(null);
  // After the dialog's own first focus, which is the icon's button.
  useEffect(() => name.current?.focus(), []);
  return (
    <Modal title={t("chat.newPurpose.title")} onClose={onClose}>
      <form
        className="new-purpose-chat"
        onSubmit={(event) => {
          event.preventDefault();
          if (isSetUp(chat) && !isTooLong(chat)) onStart(chat);
        }}
      >
        <NewNaming chat={chat} field={name} onChange={setChat} />
        <PurposeField text={chat.purpose} onText={(purpose) => setChat({ ...chat, purpose })} />
        <div className="actions">
          <Button type="submit" variant="primary" disabled={!isSetUp(chat) || isTooLong(chat)}>
            {t("chat.newPurpose.start")}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t("chat.newPurpose.cancel")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

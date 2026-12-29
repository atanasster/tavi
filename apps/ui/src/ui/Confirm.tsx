import { useId, useState, type ReactNode } from "react";

import { useT } from "../lib/i18n.js";
import { Modal } from "./Modal.js";
import { Button } from "./Button.js";

/** Ask before an action, saying what it does: one that cannot be undone, or (`grave` false) one that sends something out. */
export function Confirm({
  title,
  message,
  more,
  action,
  working: workingLabel,
  grave = true,
  onConfirm,
  onClose,
  children,
}: {
  readonly title: string;
  readonly message: ReactNode;
  /** What the message goes on to say, lines of it: read out with it as the dialog opens. */
  readonly more?: ReactNode;
  /** A choice the confirm also asks, under its message. */
  readonly children?: ReactNode;
  readonly action: string;
  /** What the action's button says while it is on its way, for one that may take a moment. */
  readonly working?: string;
  /** It destroys something: its button says so. */
  readonly grave?: boolean;
  /** False keeps the dialog open: it was refused, and what is under the message says why. */
  readonly onConfirm: () => Promise<boolean | void>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [working, setWorking] = useState(false);
  const messageId = useId();
  return (
    <Modal title={title} busy={working} describedBy={messageId} onClose={onClose}>
      {more === undefined ? (
        <p id={messageId}>{message}</p>
      ) : (
        <div id={messageId}>
          <p>{message}</p>
          {more}
        </div>
      )}
      {children}
      <div className="actions">
        <Button variant="ghost" disabled={working} onClick={onClose}>
          {t("ui.confirm.cancel")}
        </Button>
        <Button
          variant={grave ? "destructive" : "primary"}
          disabled={working}
          onClick={() => {
            setWorking(true);
            void onConfirm().then((done) => (done === false ? setWorking(false) : onClose()));
          }}
        >
          {working ? (workingLabel ?? action) : action}
        </Button>
      </div>
    </Modal>
  );
}

import { useEffect, useRef, useState } from "react";

import { NAMED_DEVICE_NAME_MAX, TASK_TITLE_MAX } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Failure } from "../../ui/Parts.js";
import { listedName } from "./RowMenu.js";
import type { Listed } from "./sidebar-layout.js";

/**
 * A row's name as a field in its place: Enter or leaving it saves, Escape leaves the name as it was. An empty one gives a
 * chat its own title back, and changes nothing of a device.
 */
export function RowName({
  item,
  onSave,
  onDone,
}: {
  readonly item: Listed;
  /** Answers why the name was refused, or nothing when it was kept. */
  readonly onSave: (name: string) => Promise<string | undefined>;
  /** `refocus`: by the keyboard, so focus goes back to the row. */
  readonly onDone: (refocus: boolean) => void;
}) {
  const t = useT();
  const before = listedName(item);
  const [draft, setDraft] = useState(before);
  const [failure, setFailure] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  /** Saving, or done with: leaving the field then saves nothing more. */
  const settled = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const done = (refocus: boolean): void => {
    settled.current = true;
    onDone(refocus);
  };
  const save = async (refocus: boolean): Promise<void> => {
    if (settled.current) return;
    const name = draft.trim();
    if (name === before || (name === "" && item.kind === "device")) {
      done(refocus);
      return;
    }
    settled.current = true;
    const refused = await onSave(name);
    if (refused === undefined) {
      onDone(refocus);
      return;
    }
    settled.current = false;
    setFailure(refused);
  };
  return (
    <form
      className="session-rename"
      onSubmit={(event) => {
        event.preventDefault();
        void save(true);
      }}
    >
      <input
        ref={field}
        value={draft}
        maxLength={item.kind === "device" ? NAMED_DEVICE_NAME_MAX : TASK_TITLE_MAX}
        aria-label={t("sessions.rename.field", { title: before })}
        aria-invalid={failure === undefined ? undefined : true}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          // Handled here: it does not stop the turn as well.
          event.preventDefault();
          event.stopPropagation();
          done(true);
        }}
      />
      <Failure message={failure} />
    </form>
  );
}

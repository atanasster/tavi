import { HomeNameSchema } from "@tavi/contracts";
import { useState } from "react";

import { useFormSubmit } from "../../hooks/use-action.js";
import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { translateCore, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { ChoiceRow } from "../../ui/SettingRow.js";

const ANOTHER = "\u0000another";

/** Which room a device, or something of it, is in: one there is, a new one, or none. */
export function RoomRow({
  label,
  help,
  now,
  suggested,
  rooms,
  deletes = false,
  save,
}: {
  readonly label: string;
  readonly help: string;
  readonly now: string | undefined;
  /** What a new room for it may be called. */
  readonly suggested?: string | undefined;
  readonly rooms: readonly string[];
  /** What is remembered of it goes once it is in no room any more. */
  readonly deletes?: boolean;
  readonly save: (room: string | null) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const [open, setOpen] = useState<"new" | "leaves">();
  const setting = useSetting(now ?? "", async (room) => {
    if (room === ANOTHER || (room === "" && deletes)) {
      setOpen(room === "" ? "leaves" : "new");
      return ASKED;
    }
    return await save(room === "" ? null : room);
  });
  return (
    <>
      <ChoiceRow label={label} help={help} setting={setting}>
        <option value="">{t("settings.device.noRoom")}</option>
        {[...rooms, ...(now === undefined || rooms.includes(now) ? [] : [now])].map((room) => (
          <option key={room} value={room}>
            {room}
          </option>
        ))}
        <option value={ANOTHER}>{t("settings.device.anotherRoom")}</option>
      </ChoiceRow>
      {open === "new" ? (
        <NewRoom suggested={HomeNameSchema.safeParse(suggested).data ?? ""} save={save} onClose={() => setOpen(undefined)} />
      ) : null}
      {open === "leaves" ? <Leaves save={async () => await save(null)} onClose={() => setOpen(undefined)} /> : null}
    </>
  );
}

/** Takes it out of its room, once somebody knows what goes with that. */
function Leaves({ save, onClose }: { readonly save: () => Promise<Outcome<unknown>>; readonly onClose: () => void }) {
  const t = useT();
  const [failure, setFailure] = useState<string>();
  return (
    <Confirm
      title={t("settings.device.noRoomSure")}
      message={t("settings.device.noRoomDeletes")}
      action={t("settings.device.delete")}
      onConfirm={async () => {
        const left = await save();
        setFailure(left.ok ? undefined : left.message);
        return left.ok;
      }}
      onClose={onClose}
    >
      <Failure message={failure} />
    </Confirm>
  );
}

function NewRoom({
  suggested,
  save,
  onClose,
}: {
  readonly suggested: string;
  readonly save: (room: string) => Promise<Outcome<unknown>>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(suggested);
  const valid = HomeNameSchema.safeParse(name.trim()).success;
  const { saving, failure, submit } = useFormSubmit(
    valid,
    async () => {
      const made = await save(name.trim());
      return made.ok ? undefined : made.message;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.device.newRoom")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t("settings.device.roomName")} error={valid || name.trim() === "" ? undefined : translateCore("things.tick.roomBad")}>
          <input name="room" value={name} autoComplete="off" onChange={({ target }) => setName(target.value)} />
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving || !valid}>
            {t("settings.device.addRoom")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

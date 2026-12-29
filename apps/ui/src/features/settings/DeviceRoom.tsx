import { HomeNameSchema } from "@tavi/contracts";
import { useState } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";

const ANOTHER = "\u0000another";

/** Which room a device, or something of it, is in: one there is, or a new one. */
export function DeviceRoom({
  of,
  now,
  suggested,
  rooms,
  hint,
  deletes = false,
  save,
}: {
  /** What of the device, where that is not all of it. */
  readonly of?: string;
  readonly now: string | undefined;
  /** What a room for it may be called, of a device that was only just let in. */
  readonly suggested?: string | undefined;
  readonly rooms: readonly string[];
  readonly hint: string;
  /** What is remembered of it goes as it is in no room any more. */
  readonly deletes?: boolean;
  readonly save: (room: string | null) => Promise<boolean>;
}) {
  const t = useT();
  const [another, setAnother] = useState(now === undefined ? HomeNameSchema.safeParse(suggested).data : undefined);
  const [leaves, setLeaves] = useState(false);
  return (
    <>
      <Field label={of === undefined ? t("settings.device.room") : t("settings.device.roomOf", { reading: of })} hint={hint}>
        {(control) => (
          <Select
            {...control}
            value={another === undefined ? (now ?? "") : ANOTHER}
            onChange={({ target: { value } }) => {
              if (value === ANOTHER) return setAnother("");
              setAnother(undefined);
              if (value === "" && deletes) return setLeaves(true);
              void save(value === "" ? null : value);
            }}
          >
            <option value="">{t("settings.device.noRoom")}</option>
            {rooms.map((room) => (
              <option key={room} value={room}>
                {room}
              </option>
            ))}
            <option value={ANOTHER}>{t("settings.device.anotherRoom")}</option>
          </Select>
        )}
      </Field>
      {another === undefined ? null : (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            if (another.trim() !== "") void save(another).then((done) => done && setAnother(undefined));
          }}
        >
          <Field label={t("settings.device.roomName")}>
            <input value={another} maxLength={32} onChange={({ target }) => setAnother(target.value)} />
          </Field>
          <div className="actions">
            <Button type="submit" disabled={another.trim() === ""}>
              {t("settings.device.addRoom")}
            </Button>
          </div>
        </form>
      )}
      {leaves ? (
        <Confirm
          title={t("settings.device.noRoomSure")}
          message={t("settings.device.noRoomDeletes")}
          action={t("settings.device.delete")}
          onConfirm={async () => {
            await save(null);
            setLeaves(false);
          }}
          onClose={() => setLeaves(false)}
        />
      ) : null}
    </>
  );
}

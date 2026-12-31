import {
  HOUSEHOLD_PRINCIPAL_ID,
  isHousehold,
  type DeviceTakers,
  type DeviceWhose,
  type HardwarePayload,
  type HardwareShown,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { useState, type ReactNode } from "react";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { CheckList } from "../../ui/CheckList.js";
import { Field } from "../../ui/Field.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import { MAIN_ADMIN, usePerson } from "../shell/Workspace.js";

/** Everybody at home, then each person, the reader as "me": the `<option>`s of a select, which reads them itself. */
export function useTakers({ people }: Pick<DeviceTakers, "people">): readonly ReactNode[] {
  const t = useT();
  const me = usePerson();
  return [
    <option key={HOUSEHOLD_PRINCIPAL_ID} value={HOUSEHOLD_PRINCIPAL_ID}>
      {t("settings.hardware.whose.everyone")}
    </option>,
    ...people.map(({ id, name }) => (
      <option key={id} value={id}>
        {id === me ? t("settings.hardware.whose.me") : name}
      </option>
    )),
  ];
}

/** What it comes to that a device is this person's, or everybody's. */
function useMeaning({ people }: Pick<DeviceTakers, "people">): (whose: string) => string {
  const t = useT();
  const me = usePerson();
  return (whose) =>
    isHousehold(whose)
      ? t("settings.hardware.whose.everyoneHint")
      : whose === me
        ? t("settings.hardware.whose.meHint")
        : t("settings.hardware.whose.personHint", { name: people.find(({ id }) => id === whose)?.name ?? whose });
}

/**
 * Whose a device is: whom it answers as, and what that means for whoever stands in front of it. With no accounts there is
 * one person to have it, so nothing to choose but for one that is still the household's.
 */
export function DeviceWhoseRow({
  whose,
  give,
}: {
  /** Undefined until it is read. */
  readonly whose: DeviceWhose | undefined;
  readonly give: (to: string) => Promise<Outcome<unknown>>;
}) {
  return whose === undefined || !(whose.accountsOn || isHousehold(whose.answersAs)) ? null : <WhoseChoice whose={whose} give={give} />;
}

function WhoseChoice({ whose, give }: { readonly whose: DeviceWhose; readonly give: (to: string) => Promise<Outcome<unknown>> }) {
  const t = useT();
  const setting = useSetting(whose.answersAs, give);
  const meaning = useMeaning(whose);
  const takers = useTakers(whose);
  return (
    <ChoiceRow label={t("settings.hardware.whose")} help={meaning(setting.value)} setting={setting}>
      {takers}
    </ChoiceRow>
  );
}

/** The same, asked of a device that is let in. */
export function DeviceWhoseField({
  takers,
  value,
  onChange,
}: {
  readonly takers: DeviceTakers;
  readonly value: string;
  readonly onChange: (whose: string) => void;
}) {
  const t = useT();
  const meaning = useMeaning(takers);
  const options = useTakers(takers);
  return (
    <Field label={t("settings.hardware.whose")} hint={meaning(value)}>
      {(control) => (
        <Select {...control} value={value} onChange={({ target }) => onChange(target.value)}>
          {options}
        </Select>
      )}
    </Field>
  );
}

/**
 * Said to whoever set Tavi up of a device that became the household's though nobody chose that, until they do: it answered from
 * what is theirs before.
 */
function DeviceBecameShared({
  device: { name, belongsTo },
  whose: { accountsOn, answersAs },
  give,
}: {
  readonly device: Pick<ServedDeviceInfo, "name" | "belongsTo">;
  readonly whose: DeviceWhose;
  readonly give: (to: string) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const me = usePerson();
  const { busy, failed, run } = useDeed();
  if (!accountsOn || belongsTo !== null || !isHousehold(answersAs) || me !== MAIN_ADMIN) return null;
  return (
    <Notice as="div" className="hardware-asks">
      <p>{t("settings.hardware.whose.new", { name })}</p>
      <Failure message={failed} />
      <div className="actions">
        <Button disabled={busy} onClick={() => run(async () => await give(me))}>
          {t("settings.hardware.whose.makeMine")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => run(async () => await give(HOUSEHOLD_PRINCIPAL_ID))}>
          {t("settings.hardware.whose.keepShared")}
        </Button>
      </div>
    </Notice>
  );
}

/** The reader's reminders that were set at a device before it was the household's: those they leave ticked can be given to it. */
function DeviceLeftReminders({
  name,
  left,
  give,
}: {
  readonly name: string;
  readonly left: NonNullable<HardwareShown["left"]>;
  readonly give: (reminders: string[]) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const { busy, failed, run } = useDeed();
  const [kept, setKept] = useState<readonly string[]>([]);
  const count = left.length;
  if (count === 0) return null;
  const all = left.map(({ reminderId }) => reminderId);
  const given = all.filter((id) => !kept.includes(id));
  return (
    <Notice as="div" className="hardware-asks">
      <p>{t("settings.hardware.left", { count, name })}</p>
      <CheckList
        label={t("settings.hardware.leftWhich")}
        options={left.map(({ reminderId, text, prompt }) => ({
          value: reminderId,
          label: text,
          help: prompt === undefined ? undefined : t("settings.hardware.leftStarts", { prompt }),
        }))}
        chosen={given}
        onChange={(chosen) => setKept(all.filter((id) => !chosen.includes(id)))}
      />
      <p>{t("settings.hardware.leftHint", { count, name })}</p>
      <Failure message={failed} />
      <div className="actions">
        <Button disabled={busy || given.length === 0} onClick={() => run(async () => await give(given))}>
          {t("settings.hardware.leftGive", { count: given.length || count })}
        </Button>
      </div>
    </Notice>
  );
}

/** What to know of a device whose it is that changed: everybody hears it now, or reminders of the reader's stayed behind. */
export function DeviceWhoseNotices({
  device,
  shown,
  change,
  give,
}: {
  readonly device: ServedDeviceInfo;
  /** Undefined until it is read. */
  readonly shown: HardwareShown | undefined;
  readonly change: (payload: HardwarePayload) => Promise<Outcome<unknown>>;
  readonly give: (to: string) => Promise<Outcome<unknown>>;
}) {
  if (shown === undefined) return null;
  const { id, name } = device;
  return (
    <>
      <DeviceBecameShared device={device} whose={shown.whose} give={give} />
      <DeviceLeftReminders
        name={name}
        left={shown.left ?? []}
        give={async (reminders) => await change({ action: "give-reminders", id, reminders })}
      />
    </>
  );
}

/** One thing asked at a time, and why it was refused. */
function useDeed() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const run = (deed: () => Promise<Outcome<unknown>>): void => {
    setBusy(true);
    void deed().then((done) => {
      setBusy(false);
      setFailed(done.ok || done === ASKED ? undefined : done.message);
    });
  };
  return { busy, failed, run };
}

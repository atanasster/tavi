import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";

/** What a new Tavi is given next, side by side: another person, and a device. Both are added on this page, in no terminal. */
export function AddNext({
  onPerson,
  onDevice,
}: {
  readonly onPerson: () => void;
  /** Absent where the owner has no devices. */
  readonly onDevice?: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <div className="actions">
      <Button onClick={onPerson}>{t("center.adds.person")}</Button>
      {onDevice === undefined ? null : <Button onClick={onDevice}>{t("center.adds.device")}</Button>}
    </div>
  );
}

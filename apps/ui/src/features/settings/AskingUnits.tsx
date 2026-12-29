import { UNIT_SHOWN, type AskingUnit } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { when } from "../../lib/time.js";
import { Details } from "../../ui/Details.js";
import { RowAction } from "../../ui/RowAction.js";
import { useTimeZone } from "../shell/Workspace.js";
import { titleOf, unitFacts } from "./units.js";

/** The units whose person picked this Tavi on their screen: each shows a number there, to be found here, or a code, to be typed. */
export function AskingUnits({
  units,
  nameOf,
  busy,
  onAdd,
  onNotMine,
}: {
  readonly units: readonly AskingUnit[];
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  readonly busy: boolean;
  readonly onAdd: (unit: AskingUnit) => void;
  readonly onNotMine: (unit: AskingUnit) => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  if (units.length === 0) return null;
  return (
    <ul className="rows" aria-label={t("settings.hardware.asks.list")}>
      {units.map((unit) => {
        const { at, says, sameAs, since } = unit;
        const title = titleOf(unit);
        // Two may call themselves the same: a button says which it is of.
        const named = { title, unit: says.unit.slice(0, UNIT_SHOWN), at };
        return (
          <li key={`${at} ${says.unit}`} className="row">
            <span className="credential-name">
              <strong>{t("settings.hardware.asks.title", { title })}</strong>
              <span className="meta-sm">
                {[
                  t("settings.hardware.asks.itsWord"),
                  ...(says.device.maker === undefined ? [] : [says.device.maker]),
                  ...unitFacts(t, says),
                  ...(sameAs.length === 0 ? [] : [t("settings.hardware.find.same", { names: sameAs.map(nameOf).join(", ") })]),
                  t("settings.hardware.asks.since", { when: when(since, timeZone) }),
                ].join(" · ")}
              </span>
              <Details of={title}>
                <p>
                  <code>{named.unit}</code> <code>{at}</code>
                </p>
              </Details>
            </span>
            <span className="actions">
              <RowAction
                tone="awaited"
                aria-label={t("settings.hardware.asks.addLabel", named)}
                disabled={busy}
                onClick={() => onAdd(unit)}
              >
                {t("settings.hardware.asks.add")}
              </RowAction>
              <RowAction aria-label={t("settings.hardware.asks.notMineLabel", named)} disabled={busy} onClick={() => onNotMine(unit)}>
                {t("settings.hardware.asks.notMine")}
              </RowAction>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

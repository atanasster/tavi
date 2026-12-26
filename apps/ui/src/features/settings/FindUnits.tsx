import { useState } from "react";

import { UNIT_SHOWN, type HardwareNearby, type NearbyUnit } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { ask } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { LoadState, Notice } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { withParts } from "../../ui/with-parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import { PluggedPorts } from "./PluggedPorts.js";
import { titleOf, unitFacts, type AskHardware } from "./units.js";

/** Finds the units that can be joined over the home network, for the person to pick one; and the boards on this server's cables. */
export function FindUnits({
  askHardware,
  nameOf,
  onCables,
  onPlugged,
  onPick,
  onClose,
}: {
  readonly askHardware: AskHardware;
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  /** The ports of the boards on cables that wait for the person. */
  readonly onCables: readonly string[];
  /** What is on this port said who it is, and waits. */
  readonly onPlugged: (port: string) => void;
  /** The person wants this one. */
  readonly onPick: (unit: NearbyUnit) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  /** The address that was asked; undefined for whoever announces itself. */
  const [at, setAt] = useState<string>();
  const [typed, setTyped] = useState("");
  const { data, error, loading, reload } = useLoaded(
    () => ask<HardwareNearby>(client, "hardware", { action: "nearby", ...(at === undefined ? {} : { at }) }),
    [at],
  );
  // An answer for another address than the one asked now is not shown.
  const units = loading || error !== undefined ? undefined : data?.units;
  return (
    <Modal title={t("settings.hardware.find.title")} onClose={onClose}>
      <p>{t("settings.hardware.find.about")}</p>
      <div role="status">
        {loading ? <p className="muted">{t("settings.hardware.find.looking")}</p> : null}
        {units?.length === 0 ? <Notice>{t("settings.hardware.find.none")}</Notice> : null}
      </div>
      <LoadState error={loading ? undefined : error} reload={reload} loading={false}>
        <ul className="rows">
          {(units ?? []).map((unit) => {
            const { says, sameAs } = unit;
            const title = titleOf(unit);
            return (
              <li key={says.unit} className="row">
                <span className="credential-name">
                  <strong>{title}</strong>
                  <span className="meta-sm">
                    {[
                      ...(says.device.maker === undefined ? [] : [says.device.maker]),
                      says.unit.slice(0, UNIT_SHOWN),
                      ...unitFacts(t, says),
                      ...(sameAs.length === 0 ? [] : [t("settings.hardware.find.same", { names: sameAs.map(nameOf).join(", ") })]),
                      ...(says.state === "joined" ? [t("settings.hardware.find.hasHome")] : []),
                      ...(says.network ? [] : [t("settings.hardware.find.noNetwork")]),
                    ].join(" · ")}
                  </span>
                </span>
                {says.state === "joined" || !says.network ? null : (
                  <span className="actions">
                    <RowAction tone="awaited" aria-label={t("settings.hardware.find.joinLabel", { title })} onClick={() => onPick(unit)}>
                      {t("settings.hardware.find.join")}
                    </RowAction>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </LoadState>
      <PluggedPorts askHardware={askHardware} waiting={onCables} onFound={onPlugged} />
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const next = typed.trim() === "" ? undefined : typed.trim();
          if (next === at) reload();
          else setAt(next);
        }}
      >
        <Field label={t("settings.hardware.find.address")} hint={t("settings.hardware.find.addressHint")}>
          <input name="address" value={typed} autoComplete="off" inputMode="url" onChange={(event) => setTyped(event.target.value)} />
        </Field>
        <p className="muted">
          {withParts(t("settings.hardware.find.cable"), { command: <Command>{"tavi device join --cable <port>"}</Command> })}
        </p>
        <div className="actions">
          <Button type="submit" disabled={loading}>
            {t(typed.trim() === "" ? "settings.hardware.find.again" : "settings.hardware.find.ask")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

import { useEffect, useRef, useState } from "react";

import {
  readSetupCode,
  UNIT_SHOWN,
  type HardwareJoin,
  type HardwareNearby,
  type HardwarePayload,
  type NearbyUnit,
  type UnitFacts,
} from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { ask, type AskOptions, type Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, LoadState, Notice } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { withParts } from "../../ui/with-parts.js";
import { CameraButton } from "../chat/CameraButton.js";
import { useWorkspace } from "../shell/Workspace.js";
import type { Translate } from "./hardware-now.js";
import { PluggedPorts } from "./PluggedPorts.js";
import { scanLabel } from "./scan-label.js";

/** A small board proves a code in some seconds, and each of its answers may take as long. */
const JOIN_WAIT_MS = 120_000;

/** What to know of a unit before letting it in: who signs for it, and what whoever holds it can read. */
export const unitFacts = (t: Translate, { kind, store }: Pick<UnitFacts, "kind" | "store">): string[] => [
  t(kind === "bench" ? "settings.hardware.unit.bench" : "settings.hardware.unit.product"),
  ...(store === "open" ? [t("settings.hardware.unit.openStore")] : []),
];

export type AskHardware = <T>(payload: HardwarePayload, options?: AskOptions) => Promise<Outcome<T>>;

const titleOf = ({ says }: NearbyUnit): string => says.device.title ?? says.device.model;

/** Finds the units that can be joined over the home network, and proves the code of the one the person picks; and the boards on this server's cables. */
export function FindUnits({
  askHardware,
  nameOf,
  onCables,
  onPlugged,
  onJoined,
  onClose,
}: {
  readonly askHardware: AskHardware;
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  /** The ports of the boards on cables that wait for the person. */
  readonly onCables: readonly string[];
  /** What is on this port said who it is, and waits. */
  readonly onPlugged: (port: string) => void;
  readonly onJoined: (title: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  /** The address that was asked; undefined for whoever announces itself. */
  const [at, setAt] = useState<string>();
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState<NearbyUnit>();
  const { data, error, loading, reload } = useLoaded(
    () => ask<HardwareNearby>(client, "hardware", { action: "nearby", ...(at === undefined ? {} : { at }) }),
    [at],
  );
  if (picked !== undefined)
    return (
      <ProveUnit
        unit={picked}
        join={async (code) =>
          await askHardware<HardwareJoin>(
            { action: "join", at: picked.at, unit: picked.says.unit, ...(code === undefined ? {} : { code }) },
            { timeoutMs: JOIN_WAIT_MS },
          )
        }
        onJoined={() => onJoined(titleOf(picked))}
        onClose={onClose}
      />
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
                    <RowAction tone="awaited" aria-label={t("settings.hardware.find.joinLabel", { title })} onClick={() => setPicked(unit)}>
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

/** Asks for the code of one unit, typed or off a photo of its label, or for a press of its button when it has none. */
function ProveUnit({
  unit,
  join,
  onJoined,
  onClose,
}: {
  readonly unit: NearbyUnit;
  /** With no code, by its button. */
  readonly join: (code: string | undefined) => Promise<Outcome<HardwareJoin>>;
  readonly onJoined: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const title = titleOf(unit);
  const button = unit.says.proof === "button";
  const whatIsWrong = (result: Exclude<HardwareJoin, { readonly state: "joined" }>): string => {
    if (result.state === "wrong")
      return result.left === 0 ? t("settings.hardware.find.wrongLast") : t("settings.hardware.find.wrong", { count: result.left });
    if (result.state === "refused") return t(`settings.hardware.find.refused.${result.why}`);
    return t(button ? "settings.hardware.find.notPressed" : "settings.hardware.find.later");
  };
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  /** With `busy` said already: one code at a time, and the dialog stays until it is known. */
  const prove = async (given: string): Promise<void> => {
    const answer = await join(button ? undefined : given);
    if (!here.current) return;
    setBusy(false);
    if (answer.ok && answer.value.state === "joined") onJoined();
    else setProblem(answer.ok ? whatIsWrong(answer.value as Exclude<HardwareJoin, { readonly state: "joined" }>) : answer.message);
  };
  const begin = (): void => {
    setBusy(true);
    setProblem(undefined);
  };
  const submit = async (): Promise<void> => {
    if (busy || (!button && code.trim() === "")) return;
    begin();
    await prove(code);
  };
  const scan = async (photo: File | undefined): Promise<void> => {
    if (photo === undefined || busy) return;
    begin();
    const read = await scanLabel(photo).catch(() => undefined);
    if (!here.current) return;
    // A box has other codes on it than the label's.
    if (read === undefined || readSetupCode(read) === undefined) {
      setBusy(false);
      setProblem(t("settings.hardware.find.noCode"));
      return;
    }
    setCode(read);
    await prove(read);
  };
  return (
    <Modal title={t("settings.hardware.find.proveTitle", { title })} busy={busy} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {button ? (
          <p>{t("settings.hardware.find.press")}</p>
        ) : (
          <Field label={t("settings.hardware.find.code")} hint={t("settings.hardware.find.codeHint")}>
            {(control) => (
              <span className="hardware-code-entry">
                <input {...control} name="code" value={code} autoComplete="off" onChange={(event) => setCode(event.target.value)} />
                <CameraButton
                  disabled={busy}
                  label={t("settings.hardware.find.scan")}
                  onPicture={(photo) => void scan(photo)}
                  onPhoto={([photo]) => void scan(photo)}
                />
              </span>
            )}
          </Field>
        )}
        <div role="status">{busy ? <p className="muted">{t("settings.hardware.find.proving")}</p> : null}</div>
        <Failure message={problem} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={busy || (!button && code.trim() === "")}>
            {t("settings.hardware.find.joinYes")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

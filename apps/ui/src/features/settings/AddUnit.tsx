import { useEffect, useRef, useState } from "react";

import {
  readSetupCode,
  type HardwareAsking,
  type HardwareJoin,
  type HardwareNumbers,
  type HardwareUnit,
  type NearbyUnit,
} from "@tavi/contracts";

import { usePoll } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { CameraButton } from "../chat/CameraButton.js";
import { MatchNumber } from "./MatchNumber.js";
import { scanLabel } from "./scan-label.js";
import { isSameUnit, titleOf, type AskHardware } from "./units.js";
import { UnitLetIn, type UnitActions } from "./WaitingUnits.js";

/** A small board proves a code in some seconds, and each of its answers may take as long. */
const JOIN_WAIT_MS = 120_000;
/** One that has its ticket starts anew and comes to the door by itself: how often it is looked for, and when it is late. */
const COME_LOOK_MS = 1_000;
const COMES_MS = 60_000;

/** Whether everything a unit says of itself is here, or it says nothing. */
const saidAll = ({ manifest }: HardwareUnit): boolean => manifest === null || manifest.held;

/**
 * Brings one unit in, in one window: its number or its code, then the wait until it comes by itself, then what it is to be. Closed
 * meanwhile, the unit waits in the page's list.
 */
export function AddUnit({
  unit,
  asks,
  waiting,
  askHardware,
  look,
  notMine,
  onClose,
  ...actions
}: UnitActions & {
  readonly unit: NearbyUnit;
  /** Its person picked this Tavi on its screen: `now` while it still asks, `over` once it does no more. Absent for one that was found. */
  readonly asks?: "now" | "over" | undefined;
  /** The unit as it waits for a person, once it came. */
  readonly waiting: HardwareUnit | undefined;
  readonly askHardware: AskHardware;
  /** Reads again who waits. */
  readonly look: () => void;
  readonly notMine: () => void;
  /** `comes`: it was given what it needs, and is not here yet. */
  readonly onClose: (comes: boolean) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  /** One that asks shows a number to find here, until it is known to show a code. */
  const [byCode, setByCode] = useState(asks === undefined || unit.says.proof === "button");
  const asksNow = asks === "now";
  useEffect(() => {
    // It asks anew, and may show the other of the two.
    if (asksNow && unit.says.proof === "code") setByCode(false);
  }, [asksNow, unit.says.proof]);
  const opened = useRef(waiting?.cameAt);
  /** When it was given its ticket, and when the one that waited before had come, if one of its id did. */
  const [given, setGiven] = useState<{ readonly before: string | undefined }>();
  const [late, setLate] = useState(false);
  /** It was here: one that waits no more was let in, or turned away, by somebody else. */
  const [wasHere, setWasHere] = useState(false);
  const came = given !== undefined && waiting?.cameAt !== given.before ? waiting : undefined;
  const ready = came !== undefined && (saidAll(came) || late) ? came : undefined;
  const step = given === undefined ? "code" : ready !== undefined ? "in" : wasHere ? "gone" : "comes";
  usePoll(look, COME_LOOK_MS, { enabled: step === "comes" });
  useEffect(() => {
    if (given === undefined) return undefined;
    const timer = setTimeout(() => setLate(true), COMES_MS);
    return () => clearTimeout(timer);
  }, [given]);
  // The form that held the focus is gone with each step.
  const steps = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (step !== "code") steps.current?.focus();
    if (step === "in") setWasHere(true);
  }, [step]);
  const join = async (by: { readonly code?: string; readonly number?: string }): Promise<Outcome<HardwareJoin>> =>
    await askHardware<HardwareJoin>({ action: "join", at: unit.at, unit: unit.says.unit, ...by }, { timeoutMs: JOIN_WAIT_MS });
  const joined = (): void => {
    // It may have come before the answer did.
    setGiven({ before: opened.current });
    look();
  };
  return (
    <Modal
      title={t("settings.hardware.find.proveTitle", { title: titleOf(unit) })}
      busy={busy}
      wide={step === "in"}
      onClose={() => onClose(step === "comes")}
    >
      <div ref={steps} tabIndex={-1} className="hardware-steps">
        {step === "code" ? (
          byCode || asks === undefined ? (
            <ProveUnit
              unit={unit}
              asks={asks}
              busy={busy}
              setBusy={setBusy}
              join={async (code) => await join(code === undefined ? {} : { code })}
              onJoined={joined}
              notMine={notMine}
            />
          ) : (
            <MatchNumber
              asks={asks}
              setBusy={setBusy}
              numbers={async (none) =>
                await askHardware<HardwareNumbers>({
                  action: "numbers",
                  at: unit.at,
                  unit: unit.says.unit,
                  ...(none === undefined ? {} : { none }),
                })
              }
              stillAsks={async () => {
                const asking = await askHardware<HardwareAsking>({ action: "asking" });
                return asking.ok && asking.value.units.some((one) => isSameUnit(one, unit));
              }}
              join={async (number) => await join({ number })}
              onJoined={joined}
              onCode={() => setByCode(true)}
              notMine={notMine}
              look={look}
            />
          )
        ) : null}
        <div role="status">
          {step === "comes" ? <p>{t("settings.hardware.add.comes")}</p> : null}
          {step === "comes" && late ? <Notice>{t("settings.hardware.add.late")}</Notice> : null}
          {step === "in" ? <p>{t("settings.hardware.add.here")}</p> : null}
          {step === "gone" ? <Notice>{t("settings.hardware.add.gone")}</Notice> : null}
        </div>
        {ready === undefined ? null : <UnitLetIn key={`${ready.cameAt}:${ready.review?.digest ?? ""}`} unit={ready} {...actions} />}
      </div>
    </Modal>
  );
}

/** Asks for the code of one unit, typed or off a photo of its label, or for a press of its button when it has none. */
function ProveUnit({
  unit,
  asks,
  busy,
  setBusy,
  join,
  onJoined,
  notMine,
}: {
  readonly unit: NearbyUnit;
  readonly asks: "now" | "over" | undefined;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  /** With no code, by its button. */
  readonly join: (code: string | undefined) => Promise<Outcome<HardwareJoin>>;
  readonly onJoined: () => void;
  readonly notMine: () => void;
}) {
  const t = useT();
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string>();
  const button = unit.says.proof === "button";
  const asksNow = asks === "now";
  // What the last try came to says why better, where there was one.
  const over = asks === "over" && !busy;
  useEffect(() => {
    // It asks anew, with another code on its screen.
    if (!asksNow) return;
    setCode("");
    setProblem(undefined);
  }, [asksNow]);
  const whatIsWrong = (result: Exclude<HardwareJoin, { readonly state: "joined" }>): string => {
    if (result.state === "wrong")
      return result.left === 0
        ? t(asks === undefined ? "settings.hardware.find.wrongLast" : "settings.hardware.asks.wrongLast")
        : t("settings.hardware.find.wrong", { count: result.left });
    if (result.state === "refused") return t(`settings.hardware.find.refused.${result.why}`);
    return t(button ? "settings.hardware.find.notPressed" : "settings.hardware.find.later");
  };
  const typed = useRef<HTMLInputElement>(null);
  // It comes after the window opened, which put the focus elsewhere.
  useEffect(() => typed.current?.focus(), []);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  /** With `busy` said already: one code at a time, and the dialog stays until it is known. */
  const prove = async (given: string): Promise<void> => {
    const answer = await join(button ? undefined : given);
    setBusy(false);
    // Also where it asked anew meanwhile, and its number stands in the place of this.
    if (answer.ok && answer.value.state === "joined") onJoined();
    else if (here.current)
      setProblem(answer.ok ? whatIsWrong(answer.value as Exclude<HardwareJoin, { readonly state: "joined" }>) : answer.message);
  };
  const begin = (): void => {
    setBusy(true);
    setProblem(undefined);
  };
  const empty = !button && code.trim() === "";
  const submit = async (): Promise<void> => {
    if (busy || over || empty) return;
    begin();
    await prove(code);
  };
  const scan = async (photo: File | undefined): Promise<void> => {
    if (photo === undefined || busy || over) return;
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
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {asks === undefined ? null : <p>{t("settings.hardware.asks.yours")}</p>}
      {button ? (
        <p>{t("settings.hardware.find.press")}</p>
      ) : (
        <Field
          label={t("settings.hardware.find.code")}
          hint={t(asks === undefined ? "settings.hardware.find.codeHint" : "settings.hardware.asks.codeHint")}
        >
          {(control) => (
            <span className="hardware-code-entry">
              <input
                {...control}
                ref={typed}
                name="code"
                value={code}
                autoComplete="off"
                onChange={(event) => setCode(event.target.value)}
              />
              <CameraButton
                disabled={busy || over}
                label={t(asks === undefined ? "settings.hardware.find.scan" : "settings.hardware.asks.scan")}
                onPicture={(photo) => void scan(photo)}
                onPhoto={([photo]) => void scan(photo)}
              />
            </span>
          )}
        </Field>
      )}
      <div role="status">
        {busy ? <p className="muted">{t("settings.hardware.find.proving")}</p> : null}
        {asks === "now" && !button ? <p className="muted">{t("settings.hardware.match.sixDigits")}</p> : null}
        {over && problem === undefined ? <Notice>{t("settings.hardware.asks.over")}</Notice> : null}
      </div>
      <Failure message={problem} />
      <div className="actions">
        <Button variant="primary" type="submit" disabled={busy || over || empty}>
          {t("settings.hardware.find.joinYes")}
        </Button>
        {asks === undefined ? null : (
          <Button variant="danger" disabled={busy || over} onClick={notMine}>
            {t("settings.hardware.asks.notMine")}
          </Button>
        )}
      </div>
    </form>
  );
}

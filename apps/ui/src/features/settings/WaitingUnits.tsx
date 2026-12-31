import { useRef, useState } from "react";

import {
  canonicalJson,
  freeDeviceHandle,
  freeDeviceName,
  HOUSEHOLD_PRINCIPAL_ID,
  makersDeviceName,
  MANIFEST_MAX_BYTES,
  UNIT_SHOWN,
  type DeviceTakers,
  type HardwareUnit,
  type ServedDeviceInfo,
} from "@tavi/contracts";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useT } from "../../lib/i18n.js";
import { when } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { useTimeZone } from "../shell/Workspace.js";
import { DeviceFields, NAME_MAX, trimmed, type DeviceWords } from "./DeviceFields.js";
import { DeviceWhoseField } from "./DeviceWhose.js";
import { pluggedWords } from "./hardware-now.js";
import { KeepsField, keptOf } from "./DeviceKeeps.js";
import { HardwareReview, type Approving } from "./HardwareReview.js";
import { unitFacts } from "./units.js";

/** What a unit is to be: a device by itself, or a board of one there is, maybe in the place of another board. */
type UnitPlacing =
  | { readonly as: "device"; readonly words: DeviceWords /** Whose it is; not asked where one person lives. */; readonly whose?: string }
  | { readonly as: "board"; readonly into: string; readonly replaces: string }
  | { readonly as: "board"; readonly into: string; readonly board: string };

export interface LetIn extends Approving {
  readonly placing: UnitPlacing;
}

/** What a person can do about one that waits; each answers the reason when it could not be done. */
export interface UnitActions {
  readonly devices: readonly ServedDeviceInfo[];
  /** Who a new device can be given to; undefined until it is read. */
  readonly takers: DeviceTakers | undefined;
  /** The home's, for where it stands. */
  readonly rooms: readonly string[];
  readonly accept: (unit: HardwareUnit, how: LetIn) => Promise<string | undefined>;
  readonly decline: (unit: HardwareUnit) => Promise<string | undefined>;
  /** Gives one that cannot send it its description. */
  readonly describe: (unit: HardwareUnit, text: string) => Promise<string | undefined>;
}

/** The units that joined, and the boards on cables, that wait for a person to say what each is to be. */
export function WaitingUnits({ units, ...actions }: UnitActions & { readonly units: readonly HardwareUnit[] }) {
  const t = useT();
  if (units.length === 0) return null;
  return (
    <ul className="rows" aria-label={t("settings.hardware.unit.list")}>
      {units.map((unit) => (
        // One that joined again, or says something else, is looked at afresh.
        <WaitingUnit key={`${unit.id}:${unit.cameAt}:${unit.review?.digest ?? ""}`} unit={unit} {...actions} />
      ))}
    </ul>
  );
}

const nameFor = ({ review, client }: HardwareUnit): string => [...makersDeviceName(review, client)].slice(0, NAME_MAX).join("");

/** The one form of the description in `file` that a digest is of; undefined for a file that holds none. */
async function descriptionIn(file: File): Promise<string | undefined> {
  // Laid out for a person it is longer, but never this long.
  if (file.size > 16 * MANIFEST_MAX_BYTES) return undefined;
  try {
    const text = canonicalJson(JSON.parse(await file.text()));
    return new TextEncoder().encode(text).length > MANIFEST_MAX_BYTES ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Asks for the description of a board whose cable is too narrow for it: the file made with its sketch. */
function GiveDescription({ give }: { readonly give: (text: string) => Promise<string | undefined> }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const take = async (file: File): Promise<void> => {
    setBusy(true);
    const text = await descriptionIn(file);
    setProblem(text === undefined ? t("settings.hardware.unit.notDescription") : await give(text));
    setBusy(false);
  };
  return (
    <>
      <p className="muted">{t("settings.hardware.unit.cannotSend")}</p>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const [file] = event.target.files ?? [];
          event.target.value = "";
          if (file !== undefined) void take(file);
        }}
      />
      <Failure message={problem} />
      <div className="actions">
        <Button disabled={busy} onClick={() => input.current?.click()}>
          {t("settings.hardware.unit.giveDescription")}
        </Button>
      </div>
    </>
  );
}

/** The place a unit had before it was reset, where that is still there. */
const placeBefore = ({ was }: HardwareUnit, devices: readonly ServedDeviceInfo[]) => devices.find((device) => device.id === was?.device);

/** What a unit says it is, and what it is to be: a device or a board of one, or turned away. */
export function UnitLetIn({ unit, devices, takers, rooms, accept, decline, describe }: UnitActions & { readonly unit: HardwareUnit }) {
  const t = useT();
  const { review, manifest, cable, was } = unit;
  /** Its place before it was reset, where that is still there: the person sees it chosen. */
  const before = placeBefore(unit, devices);
  const title = nameFor(unit);
  const [into, setInto] = useState(before?.id ?? "");
  const [replaces, setReplaces] = useState(was?.board ?? "");
  /** What the person called it, and else a name nobody has now: another of its model may have been let in meanwhile. */
  const [named, setNamed] = useState<string>();
  const [rest, setRest] = useState({ area: "", about: "" });
  const [whose, setWhose] = useState(HOUSEHOLD_PRINCIPAL_ID);
  const asksWhose = takers?.accountsOn === true;
  const [boardNamed, setBoardNamed] = useState<string>();
  const [read, setRead] = useState(false);
  /** Whether what it said is kept, once the person said so: until then it stays as the device has it, and is on for a new one. */
  const [keeps, setKeeps] = useState<boolean>();
  const [turning, setTurning] = useState(false);
  const [notTurned, setNotTurned] = useState<string>();
  const marked = review?.texts.some((text) => text.marked) === true;
  const home = devices.find((device) => device.id === into);
  const kept = keptOf(review?.declares);
  const words: DeviceWords = {
    ...rest,
    name:
      named ??
      freeDeviceName(
        title,
        devices.map((device) => device.name),
      ),
  };
  const boards = (home?.parts ?? []).map(({ part }) => part);
  const board = boardNamed ?? (boards.includes(unit.client) ? freeDeviceHandle(unit.client, boards) : unit.client);
  const placing: UnitPlacing =
    home === undefined
      ? { as: "device", words: trimmed(words), ...(asksWhose ? { whose } : {}) }
      : { as: "board", into: home.id, ...(boards.includes(replaces) ? { replaces } : { board: board.trim() }) };
  const called = placing.as === "device" ? placing.words.name : "board" in placing ? placing.board : placing.replaces;
  const allowed = (!marked || read) && called !== "";
  const { saving, failure, submit } = useFormSubmit(
    allowed && !turning,
    async () => await accept(unit, { placing, marked, ...(kept !== undefined && keeps !== undefined ? { keepsSaid: keeps } : {}) }),
    () => undefined,
  );
  const turnAway = async (): Promise<void> => {
    setTurning(true);
    setNotTurned(await decline(unit));
    setTurning(false);
  };
  return (
    <>
      {review === undefined && cable !== null && manifest !== null ? (
        <GiveDescription give={async (text) => await describe(unit, text)} />
      ) : review === undefined ? (
        <p className="muted">{t(manifest === null ? "settings.hardware.saidNothing" : "settings.hardware.unit.undescribed")}</p>
      ) : (
        <HardwareReview
          review={review}
          nameOf={(other) => devices.find((device) => device.id === other)?.name ?? other}
          read={read}
          onRead={setRead}
        />
      )}
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {devices.length === 0 ? null : (
          <Field label={t("settings.hardware.unit.what")}>
            {(control) => (
              <Select {...control} value={into} onChange={(event) => setInto(event.target.value)}>
                <option value="">{t("settings.hardware.unit.own")}</option>
                {devices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {t("settings.hardware.unit.partOf", { name: device.name })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {home === undefined ? (
          <>
            <DeviceFields
              value={words}
              rooms={rooms}
              onChange={({ name, ...next }) => {
                if (name !== words.name) setNamed(name);
                setRest(next);
              }}
            />
            {asksWhose ? <DeviceWhoseField takers={takers} value={whose} onChange={setWhose} /> : null}
          </>
        ) : home.parts.length === 0 ? null : (
          <Field label={t("settings.hardware.unit.which")}>
            {(control) => (
              <Select {...control} value={replaces} onChange={(event) => setReplaces(event.target.value)}>
                <option value="">{t("settings.hardware.unit.another")}</option>
                {home.parts.map(({ part }) => (
                  <option key={part} value={part}>
                    {t("settings.hardware.unit.placeOf", { board: part })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {placing.as === "board" && "board" in placing ? (
          <Field label={t("settings.hardware.unit.boardName")}>
            <input name="board" value={board} autoComplete="off" onChange={(event) => setBoardNamed(event.target.value)} />
          </Field>
        ) : null}
        {kept === undefined ? null : <KeepsField kept={kept} on={keeps ?? home?.keepsSaid ?? true} onChange={setKeeps} />}
        <Failure message={failure ?? notTurned} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving || turning || !allowed}>
            {t("settings.hardware.unit.letIn")}
          </Button>
          <Button disabled={saving || turning} onClick={() => void turnAway()}>
            {t("settings.hardware.unit.turnAway")}
          </Button>
        </div>
      </form>
    </>
  );
}

function WaitingUnit({ unit, ...actions }: UnitActions & { readonly unit: HardwareUnit }) {
  const t = useT();
  const timeZone = useTimeZone();
  const { id, review, cable, cameAt, was } = unit;
  const before = placeBefore(unit, actions.devices);
  return (
    <li className="row household-person">
      <span className="credential-name">
        <strong>{nameFor(unit)}</strong>
        <span className="meta-sm">
          {[
            id.slice(0, UNIT_SHOWN),
            ...(cable === null ? unitFacts(t, unit) : [pluggedWords(t, cable.port)]),
            t("settings.hardware.unit.came", { when: when(cameAt, timeZone) }),
            ...(was === undefined || before === undefined
              ? []
              : [t("settings.hardware.unit.was", { board: was.board, name: before.name })]),
          ].join(" · ")}
        </span>
      </span>
      {/* What it says it is carries its own, once that is here. */}
      {review?.declares === undefined ? <span className="badge badge-warning">{t("settings.hardware.waits")}</span> : null}
      <div className="household-detail">
        <UnitLetIn unit={unit} {...actions} />
      </div>
    </li>
  );
}

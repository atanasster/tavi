import {
  figureTyped,
  figureWords,
  HOME_COMFORT_RANGE,
  HOME_COMFORTABLE,
  HOME_COMFORT_KINDS,
  HOME_HISTORY_KEEPS,
  HOME_READING_KINDS,
  HomeComfortableSchema,
  unitWords,
  type DeviceReading,
  type HardwareCorrected,
  type HardwareHome,
  type HardwarePayload,
  type HomeComfortKind,
  type HomeHistoryKeep,
  type HomeReadingKind,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { useState, type ReactNode } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useLocale, useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Field } from "../../ui/Field.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { useWorkspace } from "../shell/Workspace.js";

type Translate = ReturnType<typeof useT>;
type Device = Pick<ServedDeviceInfo, "id" | "name">;
type Asked = Extract<HardwarePayload, { readonly action: "room" | "remember" | "screen" | "comfortable" }>;

/** Beside how long its measuring may take, so long is waited for the reading to come and the device to take its correction. */
const CORRECTING_MS = 20_000;
/** What a reading is called: as a room has it, or else as its maker does. */
const called = (t: Translate, { is, id, board }: DeviceReading): string => {
  const name = is === undefined ? id : t(`settings.device.reads.${is}`);
  return board === null ? name : t("settings.device.ofBoard", { name, board });
};
/** The kinds that these readings are, each once. */
const kindsOf = (readings: readonly DeviceReading[]): readonly HomeReadingKind[] =>
  HOME_READING_KINDS.filter((kind) => readings.some(({ is }) => is === kind));

const ANOTHER = "\u0000another";

/** Which room it measures, or one of its readings does: one there is, or a new one. */
function Room({
  of,
  now,
  rooms,
  deletes,
  save,
}: {
  /** The reading, where those of the device are in several rooms. */
  readonly of?: string;
  readonly now: string | undefined;
  readonly rooms: readonly string[];
  /** What is remembered of it goes as it is in no room any more. */
  readonly deletes: boolean;
  readonly save: (room: string | null) => Promise<boolean>;
}) {
  const t = useT();
  const [another, setAnother] = useState<string>();
  const [leaves, setLeaves] = useState(false);
  return (
    <>
      <Field
        label={of === undefined ? t("settings.device.room") : t("settings.device.roomOf", { reading: of })}
        hint={t("settings.device.roomHint")}
      >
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

/** Which of what it measures the home remembers, and for how long: that is one choice for every room. */
function Remembered({
  home: { history, readings },
  save,
}: {
  readonly home: HardwareHome;
  readonly save: (asked: Pick<Extract<Asked, { readonly action: "remember" }>, "on" | "off" | "keep">) => Promise<boolean>;
}) {
  const t = useT();
  /** What is asked about first, for it deletes: a kind that is turned off, or the year. */
  const [deletes, setDeletes] = useState<HomeReadingKind | "year">();
  const kinds = kindsOf(readings);
  return (
    <fieldset className="choices">
      <legend>{t("settings.device.remember")}</legend>
      <p className="meta-sm">{t("settings.device.rememberHint")}</p>
      {kinds.map((kind) => (
        <label key={kind}>
          <input
            type="checkbox"
            checked={history?.kinds.includes(kind) === true}
            onChange={({ target }) => (target.checked ? void save({ on: [kind] }) : setDeletes(kind))}
          />
          {t(`settings.device.reads.${kind}`)}
        </label>
      ))}
      {kinds.includes("co2") ? <p className="meta-sm">{t("settings.device.co2Tells")}</p> : null}
      {history === undefined ? null : (
        <Field label={t("settings.device.keep")}>
          {(control) => (
            <Select
              {...control}
              value={history.keep}
              onChange={({ target: { value } }) =>
                history.keep === "year" && value !== "year" ? setDeletes("year") : void save({ keep: value as HomeHistoryKeep })
              }
            >
              {HOME_HISTORY_KEEPS.map((one) => (
                <option key={one} value={one}>
                  {t(`settings.device.keep.${one}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {deletes === undefined ? null : (
        <Confirm
          title={t("settings.device.forgetSure")}
          message={
            deletes === "year"
              ? t("settings.device.forgetYear")
              : t("settings.device.forgetKind", { reading: t(`settings.device.reads.${deletes}`) })
          }
          action={t("settings.device.delete")}
          onConfirm={async () => {
            await save(deletes === "year" ? { keep: "month" } : { off: [deletes] });
            setDeletes(undefined);
          }}
          onClose={() => setDeletes(undefined)}
        />
      )}
    </fieldset>
  );
}

/** From where to where one kind of reading is comfortable. */
function Comfortable({
  kind,
  range,
  save,
}: {
  readonly kind: HomeComfortKind;
  readonly range: readonly [number, number] | undefined;
  readonly save: (range: readonly [number, number] | null) => Promise<boolean>;
}) {
  const t = useT();
  const locale = useLocale();
  const [low, high] = range ?? HOME_COMFORTABLE[kind];
  const [typed, setTyped] = useState<readonly [string, string]>();
  const [from, to] = typed ?? [String(low), String(high)];
  const chosen = HomeComfortableSchema.shape[kind].safeParse([figureTyped(from), figureTyped(to)]).data;
  const { min, max, step } = HOME_COMFORT_RANGE[kind];
  const name = t(`settings.device.reads.${kind}`);
  const unit = kind === "temperature" ? "°C" : "%";
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen !== undefined) void save(chosen).then((done) => done && setTyped(undefined));
      }}
    >
      <Field
        label={t("settings.device.comfortFrom", { reading: name, unit })}
        hint={t("settings.device.comfortRange", { min, max, unit, step: figureWords(locale, step, undefined) })}
      >
        <input inputMode="decimal" value={from} onChange={({ target }) => setTyped([target.value, to])} />
      </Field>
      <Field label={t("settings.device.comfortTo", { reading: name, unit })}>
        <input inputMode="decimal" value={to} onChange={({ target }) => setTyped([from, target.value])} />
      </Field>
      <div className="actions">
        <Button type="submit" aria-label={t("settings.device.setLabel", { setting: name })} disabled={chosen === undefined}>
          {t("settings.device.set")}
        </Button>
        {range === undefined ? null : (
          <Button
            aria-label={t("settings.device.usualLabel", { reading: name })}
            onClick={() => void save(null).then((done) => done && setTyped(undefined))}
          >
            {t("settings.device.usual")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** One reading put right by a better instrument beside it. */
function Correct({
  reading,
  busy,
  save,
}: {
  readonly reading: DeviceReading;
  readonly busy: boolean;
  readonly save: (shows: number | null) => Promise<boolean>;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const shows = figureTyped(typed);
  const name = called(t, reading);
  const unit = unitWords(reading.unit);
  return (
    <form
      className="form"
      noValidate
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (shows !== undefined && !busy) void save(shows).then((done) => done && setTyped(""));
      }}
    >
      <Field label={t("settings.device.shows", { reading: unit === undefined ? name : `${name}, ${unit}` })}>
        <input value={typed} onChange={({ target }) => setTyped(target.value)} />
      </Field>
      <div className="actions">
        <Button type="submit" aria-label={t("settings.device.correctLabel", { reading: name })} disabled={shows === undefined}>
          {t(busy ? "settings.device.measuring" : "settings.device.correct")}
        </Button>
        <Button
          aria-label={t("settings.device.uncorrectLabel", { reading: name })}
          aria-disabled={busy}
          onClick={() => void (busy || save(null))}
        >
          {t("settings.device.uncorrect")}
        </Button>
      </div>
    </form>
  );
}

/** What a device measures: which room that is of, what of it is remembered and shown, and one of its readings put right. */
export function DeviceHome({ device: { id, name } }: { readonly device: Device }) {
  const t = useT();
  const locale = useLocale();
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareHome>(client, "hardware", { action: "home", id } satisfies HardwarePayload),
    [id],
  );
  const { busy, note, tone, run } = useAction(() => undefined);
  if (data !== undefined && data.readings.length === 0) return null;
  const change = async (asked: Asked): Promise<boolean> => {
    let done = false;
    await run("home", async () => {
      const answer = await ask<HardwareHome>(client, "hardware", asked);
      done = answer.ok;
      if (answer.ok) replace(answer.value);
      return mapOutcome(answer, () => t("settings.hardware.saved", { name }));
    });
    return done;
  };
  const correct = async (one: DeviceReading, shows: number | null): Promise<boolean> => {
    let done = false;
    await run(`correct ${one.id}`, async () => {
      const { board, id: reading, unit, measureMs = 0 } = one;
      const answer = await ask<HardwareCorrected>(
        client,
        "hardware",
        {
          ...{ action: "correct", id, reading, shows },
          ...(board === null ? {} : { board }),
        } satisfies HardwarePayload,
        // It may measure once more, where its correction was changed meanwhile.
        { timeoutMs: 2 * measureMs + CORRECTING_MS },
      );
      done = answer.ok;
      return mapOutcome(answer, ({ correction, measured, waits }) => {
        const said =
          measured === undefined
            ? t("settings.device.uncorrected", { reading: called(t, one) })
            : t("settings.device.corrected", {
                reading: called(t, one),
                measured: figureWords(locale, measured, unit),
                correction: figureWords(locale, correction, unit),
              });
        return waits === true ? `${said} ${t("settings.device.correctionWaits", { name })}` : said;
      });
    });
    return done;
  };
  const placeable = data?.readings.filter(({ is }) => is !== undefined) ?? [];
  const correctable = data?.readings.filter(({ correctedBy }) => correctedBy !== undefined) ?? [];
  const kinds = kindsOf(placeable);
  const placed = [...new Set(placeable.flatMap(({ room }) => (room === undefined ? [] : [room])))];
  // One room for all that it measures, but where some of it is elsewhere, or there are two of a kind: then each has its own.
  const isOne = placed.length <= 1 && placeable.length === kinds.length;
  const remembers = (is: HomeReadingKind | undefined): boolean => is !== undefined && data?.history?.kinds.includes(is) === true;
  const roomChoices = (rooms: readonly string[]): ReactNode =>
    isOne ? (
      <Room
        now={placed[0]}
        rooms={rooms}
        deletes={placeable.some(({ is }) => remembers(is))}
        save={async (room) => await change({ action: "room", id, room })}
      />
    ) : (
      placeable.map((one) => {
        const { board, id: reading, is, room: now } = one;
        return (
          <Room
            key={`${board ?? ""}/${reading}`}
            of={
              is === undefined || placeable.filter((other) => other.is === is).length === 1
                ? called(t, one)
                : `${called(t, one)} (${reading})`
            }
            now={now}
            rooms={rooms}
            deletes={remembers(is)}
            save={async (room) => await change({ action: "room", id, reading, room, ...(board === null ? {} : { board }) })}
          />
        );
      })
    );
  return (
    <section aria-label={t("settings.device.measuresOf", { name })}>
      <h4>{t("settings.device.measures")}</h4>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined || data.reads ? null : <p className="meta-sm">{t("settings.device.notRead")}</p>}
      {data === undefined || placeable.length === 0 ? null : (
        <>
          {roomChoices(data.rooms)}
          <Remembered home={data} save={async (asked) => await change({ action: "remember", id, ...asked })} />
          {data.screens.length === 0 ? null : (
            <fieldset className="choices">
              <legend>{t("settings.device.screens")}</legend>
              <p className="meta-sm">{t("settings.device.screensHint")}</p>
              {data.screens.map(({ id: screen, name: its, shows }) => {
                const some = kinds.filter((kind) => shows.includes(kind));
                const isAll = some.length === kinds.length;
                return (
                  <label key={screen}>
                    <input
                      type="checkbox"
                      checked={some.length > 0}
                      onChange={() => void change({ action: "screen", id, screen, on: some.length === 0 })}
                    />
                    {isAll || some.length === 0
                      ? its
                      : t("settings.device.screenSome", {
                          name: its,
                          readings: some.map((kind) => t(`settings.device.reads.${kind}`)).join(", "),
                        })}
                  </label>
                );
              })}
            </fieldset>
          )}
          {HOME_COMFORT_KINDS.some((kind) => kinds.includes(kind)) ? (
            <fieldset className="choices">
              <legend>{t("settings.device.comfortable")}</legend>
              <p className="meta-sm">{t("settings.device.comfortableHint")}</p>
              {HOME_COMFORT_KINDS.filter((kind) => kinds.includes(kind)).map((kind) => (
                <Comfortable
                  key={kind}
                  kind={kind}
                  range={data.comfortable[kind]}
                  save={async (range) =>
                    await change({ action: "comfortable", id, [kind]: range === null ? null : [...range] } as Extract<
                      Asked,
                      { action: "comfortable" }
                    >)
                  }
                />
              ))}
            </fieldset>
          ) : null}
        </>
      )}
      {correctable.length === 0 ? null : (
        <fieldset className="choices">
          <legend>{t("settings.device.correcting")}</legend>
          <p className="meta-sm">{t("settings.device.correctingHint")}</p>
          {correctable.map((one) => (
            <Correct
              key={`${one.board ?? ""}/${one.id}`}
              reading={one}
              busy={busy === `correct ${one.id}`}
              save={async (shows) => await correct(one, shows)}
            />
          ))}
        </fieldset>
      )}
    </section>
  );
}

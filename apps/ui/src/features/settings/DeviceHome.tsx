import {
  correctionToCome,
  figureTyped,
  figureWords,
  HOME_COMFORT_RANGE,
  HOME_COMFORTABLE,
  HOME_ASKED_FOR_MS,
  HOME_COMFORT_KINDS,
  HOME_HISTORY_KEEPS,
  HOME_OTHERS_SHOWN,
  HomeComfortableSchema,
  HomeNameSchema,
  isOtherKind,
  kindsMeasured,
  kindsToShow,
  readingName,
  SCREEN_ASKS,
  SCREEN_SHOWS_WHEN,
  unitWords,
  whenShown,
  type DeviceReading,
  type HardwareCorrected,
  type HardwareHome,
  type HardwareMeasured,
  type HardwarePayload,
  type HomeComfortKind,
  type HomeHistoryKeep,
  type HomeReadingKind,
  type HomeShow,
  type ScreenShowsWhen,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { useRef, useState, type ReactNode } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useLocale, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome } from "../../lib/ipc.js";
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
/** What a reading is called, and by which board where the device has several. */
const called = (t: Translate, locale: ReturnType<typeof useLocale>, one: DeviceReading, all: readonly DeviceReading[]): string => {
  const name = readingName(locale, one, all);
  return one.board === null ? name : t("settings.device.ofBoard", { name, board: one.board });
};

/** What could have a room and is not in that one, however it is written. */
const notIn = (room: string, readings: readonly DeviceReading[]): readonly DeviceReading[] =>
  readings.filter((one) => one.is !== undefined && one.room?.toLowerCase() !== room.trim().toLowerCase());
/** With the unit it is in, where that has a name. */
const withUnit = (name: string, unit: string): string => {
  const said = unitWords(unit);
  return said === undefined ? name : `${name} (${said})`;
};

const ANOTHER = "\u0000another";

/** Which room it measures, or one of its readings does: one there is, or a new one. */
function Room({
  of,
  now,
  suggested,
  rooms,
  deletes,
  save,
}: {
  /** The reading, where those of the device are in several rooms. */
  readonly of?: string;
  readonly now: string | undefined;
  /** What a room for it may be called, of a device that was only just let in. */
  readonly suggested?: string | undefined;
  readonly rooms: readonly string[];
  /** What is remembered of it goes as it is in no room any more. */
  readonly deletes: boolean;
  readonly save: (room: string | null) => Promise<boolean>;
}) {
  const t = useT();
  const [another, setAnother] = useState(now === undefined ? HomeNameSchema.safeParse(suggested).data : undefined);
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
  const locale = useLocale();
  /** What is asked about first, for it deletes: a kind that is turned off, or the year. */
  const [deletes, setDeletes] = useState<HomeReadingKind | "year">();
  const kinds = kindsMeasured(locale, readings);
  return (
    <fieldset className="choices">
      <legend>{t("settings.device.remember")}</legend>
      <p className="meta-sm">{t("settings.device.rememberHint")}</p>
      {kinds.map(({ kind, name }) => (
        <label key={kind}>
          <input
            type="checkbox"
            checked={history?.kinds.includes(kind) === true}
            onChange={({ target }) => (target.checked ? void save({ on: [kind] }) : setDeletes(kind))}
          />
          {name}
        </label>
      ))}
      {kinds.some(({ kind }) => kind === "co2") ? <p className="meta-sm">{t("settings.device.co2Tells")}</p> : null}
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
              : t("settings.device.forgetKind", { reading: kinds.find(({ kind }) => kind === deletes)?.name ?? "" })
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

/** From where to where one kind of reading is comfortable, in the whole home or in one room. */
function Range({
  kind,
  name,
  range,
  usual,
  back,
  save,
}: {
  readonly kind: HomeComfortKind;
  readonly name: string;
  readonly range: readonly [number, number] | undefined;
  /** What it is while nobody says, and what saying that is called. */
  readonly usual: readonly [number, number];
  readonly back: string;
  readonly save: (range: readonly [number, number] | null) => Promise<boolean>;
}) {
  const t = useT();
  const locale = useLocale();
  const [low, high] = range ?? usual;
  const [typed, setTyped] = useState<readonly [string, string]>();
  const [from, to] = typed ?? [String(low), String(high)];
  const chosen = HomeComfortableSchema.shape[kind].safeParse([figureTyped(from), figureTyped(to)]).data;
  const { min, max, step } = HOME_COMFORT_RANGE[kind];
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
          <Button aria-label={`${name}: ${back}`} onClick={() => void save(null).then((done) => done && setTyped(undefined))}>
            {back}
          </Button>
        )}
      </div>
    </form>
  );
}

/** What is comfortable in the home, and in a room of this device by itself; in one that is outside, nothing is. */
function Comfortable({
  home: { comfortable, otherwise },
  kinds,
  rooms,
  save,
}: {
  readonly home: HardwareHome;
  readonly kinds: readonly { readonly kind: HomeComfortKind; readonly name: string }[];
  /** Those that this device measures one of `kinds` in. */
  readonly rooms: readonly string[];
  readonly save: (asked: Omit<Extract<Asked, { readonly action: "comfortable" }>, "action" | "id">) => Promise<boolean>;
}) {
  const t = useT();
  const [chosen, setChosen] = useState("");
  const own = (room: string) => otherwise.find((one) => one.room === room);
  const inside = rooms.filter((room) => own(room)?.outside !== true);
  const room = inside.find((one) => one === chosen);
  const ranges = room === undefined ? comfortable : (own(room)?.comfortable ?? {});
  return (
    <fieldset className="choices">
      <legend>{t("settings.device.comfortable")}</legend>
      <p className="meta-sm">{t("settings.device.comfortableHint")}</p>
      {rooms.map((one) => (
        <label key={one}>
          <input
            type="checkbox"
            checked={own(one)?.outside === true}
            onChange={({ target }) => void save({ room: one, outside: target.checked })}
          />
          {t("settings.device.outside", { room: one })}
        </label>
      ))}
      {rooms.length === 0 ? null : <p className="meta-sm">{t("settings.device.outsideHint")}</p>}
      <Field label={t("settings.device.comfortIn")}>
        {(control) => (
          <Select {...control} value={room ?? ""} onChange={({ target }) => setChosen(target.value)}>
            <option value="">{t("settings.device.everyRoom")}</option>
            {inside.map((one) => (
              <option key={one} value={one}>
                {one}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {kinds.map(({ kind, name }) => (
        <Range
          key={`${kind} ${room ?? ""}`}
          kind={kind}
          name={name}
          range={ranges[kind]}
          usual={(room === undefined ? undefined : comfortable[kind]) ?? HOME_COMFORTABLE[kind]}
          back={t(room === undefined ? "settings.device.usual" : "settings.device.asEveryRoom")}
          save={async (range) =>
            await save({ ...(room === undefined ? {} : { room }), [kind]: range === null ? null : [...range] } as Parameters<
              typeof save
            >[0])
          }
        />
      ))}
    </fieldset>
  );
}

/** One reading put right by a better instrument beside it. */
function Correct({
  reading,
  all,
  busy,
  measure,
  save,
}: {
  readonly reading: DeviceReading;
  /** Every reading of the device, from which its name tells it. */
  readonly all: readonly DeviceReading[];
  readonly busy: boolean;
  /** What it says now, or why that is not known. */
  readonly measure: () => Promise<Outcome<HardwareMeasured>>;
  readonly save: (shows: number | null) => Promise<boolean>;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [now, setNow] = useState<Outcome<HardwareMeasured> | "asked">();
  const looks = useRef(0);
  /** What it said before it was corrected is no more so, nor what it is still asked for. */
  const saves = (what: number | null): void =>
    void save(what).then((done) => {
      if (!done) return;
      looks.current += 1;
      setTyped("");
      setNow(undefined);
    });
  const shows = figureTyped(typed);
  const locale = useLocale();
  const name = called(t, locale, reading, all);
  const unit = unitWords(reading.unit);
  const says = now === undefined || now === "asked" || !now.ok ? undefined : now.value.value;
  const by = shows === undefined || says === undefined ? 0 : correctionToCome(shows, says);
  /** Whoever is about to say what another shows sees what this one does. */
  const look = (): void => {
    if (now === "asked" || busy) return;
    setNow("asked");
    looks.current += 1;
    const mine = looks.current;
    void measure().then((said) => mine === looks.current && setNow(said));
  };
  const told = (): string | null => {
    if (now === undefined) return null;
    if (now === "asked") return t("settings.device.measuring");
    if (!now.ok) return now.message;
    return t("settings.device.says", { reading: name, value: figureWords(locale, now.value.value, reading.unit) });
  };
  const change = { by: figureWords(locale, Math.abs(by), reading.unit) };
  return (
    <form
      className="form"
      noValidate
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (shows !== undefined && !busy) saves(shows);
      }}
    >
      <Field label={t("settings.device.shows", { reading: unit === undefined ? name : `${name}, ${unit}` })}>
        {(control) => <input {...control} value={typed} onFocus={look} onChange={({ target }) => setTyped(target.value)} />}
      </Field>
      <p className="meta-sm">
        <span role="status">{told()}</span>{" "}
        {by === 0 ? null : t(by > 0 ? "settings.device.willShowMore" : "settings.device.willShowLess", change)}
      </p>
      <div className="actions">
        <Button type="submit" aria-label={t("settings.device.correctLabel", { reading: name })} disabled={shows === undefined}>
          {t(busy ? "settings.device.measuring" : "settings.device.correct")}
        </Button>
        <Button
          aria-label={t("settings.device.uncorrectLabel", { reading: name })}
          aria-disabled={busy}
          onClick={() => void (busy || saves(null))}
        >
          {t("settings.device.uncorrect")}
        </Button>
      </div>
    </form>
  );
}

/** Always, only once somebody asks, or never. */
function When({
  label,
  now,
  save,
}: {
  readonly label: string;
  /** None where it does not do the same with all of it, which the label then says. */
  readonly now: ScreenShowsWhen | undefined;
  readonly save: (when: ScreenShowsWhen) => Promise<boolean>;
}) {
  const t = useT();
  return (
    <Field label={label}>
      {(control) => (
        <Select
          {...control}
          value={now ?? "mixed"}
          onChange={({ target: { value } }) => {
            const when = SCREEN_SHOWS_WHEN.find((one) => one === value);
            if (when !== undefined) void save(when);
          }}
        >
          {now === undefined ? <option value="mixed">{t("settings.device.when.mixed")}</option> : null}
          {SCREEN_SHOWS_WHEN.map((when) => (
            <option key={when} value={when}>
              {t(`settings.device.when.${when}`)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

type OnScreen = HardwareHome["screens"][number];
const kindName = (t: Translate, kind: HomeShow, name: string | undefined): string =>
  name ??
  (kind === "doors" || kind === "alarms" || kind === "presence" || kind === "presence-day" ? t(`settings.device.kind.${kind}`) : kind);

/** What of the home the device's own screen shows, each kind by itself. */
function ScreenShows({
  screen,
  has,
  save,
}: {
  readonly screen: OnScreen;
  readonly has: NonNullable<HardwareHome["has"]>;
  readonly save: (kind: HomeShow, when: ScreenShowsWhen) => Promise<boolean>;
}) {
  const t = useT();
  const locale = useLocale();
  const kinds = kindsToShow(locale, has, [...screen.shows, ...screen.asked]);
  if (kinds.length === 0) return <p className="meta-sm">{t("settings.device.screenNothing")}</p>;
  return (
    <>
      <p className="meta-sm">{t("settings.device.screenShowsHint")}</p>
      <p className="meta-sm">{t("settings.device.whenHint", { minutes: HOME_ASKED_FOR_MS / 60_000 })}</p>
      {kinds.map(({ kind, name }) => (
        <When key={kind} label={kindName(t, kind, name)} now={whenShown(screen, [kind])} save={async (when) => await save(kind, when)} />
      ))}
    </>
  );
}

/** What a device measures: which room that is of, what of it is remembered and shown, and one of its readings put right; and what its own screen shows. */
export function DeviceHome({
  device: { id, name },
  suggested,
}: {
  readonly device: Device;
  /** What its room may be called, of one that was only just let in. */
  readonly suggested?: string | undefined;
}) {
  const t = useT();
  const locale = useLocale();
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareHome>(client, "hardware", { action: "home", id } satisfies HardwarePayload),
    [id],
  );
  const { busy, note, tone, run } = useAction(() => undefined);
  /** Beside which of the two what came of it is said. */
  const [ofScreen, setOfScreen] = useState(false);
  const readings = data?.readings ?? [];
  const own = data?.has === undefined ? undefined : data.screens.find((screen) => screen.id === id);
  if (data !== undefined && readings.length === 0 && own === undefined) return null;
  const change = async (asked: Asked): Promise<boolean> => {
    let done = false;
    setOfScreen(asked.action === "screen" && asked.kinds !== undefined);
    await run("home", async () => {
      const answer = await ask<HardwareHome>(client, "hardware", asked);
      done = answer.ok;
      if (answer.ok) replace(answer.value);
      return mapOutcome(answer, ({ readings: all }) => {
        // Where all of it was given a room, some may be left out of it: that is said, and each has a choice of its own below.
        const left = asked.action === "room" && asked.reading === undefined && asked.room !== null ? notIn(asked.room, all) : [];
        const saved = t("settings.hardware.saved", { name });
        return left.length === 0
          ? saved
          : `${saved} ${t("settings.device.leftOut", { readings: left.map((one) => called(t, locale, one, all)).join(", ") })}`;
      });
    });
    return done;
  };
  const measure = async ({ board, id: reading, measureMs = 0 }: DeviceReading): Promise<Outcome<HardwareMeasured>> =>
    await ask<HardwareMeasured>(
      client,
      "hardware",
      { ...{ action: "measure", id, reading }, ...(board === null ? {} : { board }) } satisfies HardwarePayload,
      { timeoutMs: measureMs + CORRECTING_MS },
    );
  const correct = async (one: DeviceReading, shows: number | null): Promise<boolean> => {
    let done = false;
    setOfScreen(false);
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
            ? t("settings.device.uncorrected", { reading: called(t, locale, one, readings) })
            : t("settings.device.corrected", {
                reading: called(t, locale, one, readings),
                measured: figureWords(locale, measured, unit),
                correction: figureWords(locale, correction, unit),
              });
        return waits === true ? `${said} ${t("settings.device.correctionWaits", { name })}` : said;
      });
    });
    return done;
  };
  const placeable = readings.filter(({ is }) => is !== undefined);
  const otherUnit = readings.filter(({ is }) => is === undefined);
  const correctable = readings.filter(({ correctedBy }) => correctedBy !== undefined);
  const kinds = kindsMeasured(locale, placeable);
  const comforts = kinds.flatMap(({ kind, name: its }) =>
    HOME_COMFORT_KINDS.flatMap((one) => (one === kind ? [{ kind: one, name: its }] : [])),
  );
  const isComfort = ({ is }: DeviceReading): boolean => comforts.some(({ kind }) => kind === is);
  const others = kinds.filter(({ kind }) => isOtherKind(kind));
  const placed = [...new Set(placeable.flatMap(({ room }) => (room === undefined ? [] : [room])))];
  // One room for all that it measures, but where some of it is elsewhere, or there are two of a kind: then each has its own.
  const isOne =
    placeable.length === kinds.length &&
    (placed.length === 0 || (placed.length === 1 && placeable.every(({ room }) => room !== undefined)));
  const remembers = (is: HomeReadingKind | undefined): boolean => is !== undefined && data?.history?.kinds.includes(is) === true;
  const roomChoices = (rooms: readonly string[]): ReactNode =>
    isOne ? (
      <Room
        now={placed[0]}
        suggested={suggested}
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
            of={called(t, locale, one, readings)}
            now={now}
            rooms={rooms}
            deletes={remembers(is)}
            save={async (room) => await change({ action: "room", id, reading, room, ...(board === null ? {} : { board }) })}
          />
        );
      })
    );
  const measures = (
    <section aria-label={t("settings.device.measuresOf", { name })}>
      <h4>{t("settings.device.measures")}</h4>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        {ofScreen ? null : <PageNote tone={tone} note={note} />}
      </LoadState>
      {data === undefined || data.reads ? null : <p className="meta-sm">{t("settings.device.notRead")}</p>}
      {otherUnit.length === 0 ? null : (
        <p className="meta-sm">
          {t("settings.device.otherUnit", {
            readings: otherUnit.map((one) => withUnit(called(t, locale, one, readings), one.unit)).join(", "),
          })}
        </p>
      )}
      {data === undefined || placeable.length === 0 ? null : (
        <>
          {roomChoices(data.rooms)}
          <Remembered home={data} save={async (asked) => await change({ action: "remember", id, ...asked })} />
          {data.screens.length === 0 ? null : (
            <fieldset className="choices">
              <legend>{t("settings.device.screens")}</legend>
              <p className="meta-sm">{t("settings.device.screensHint")}</p>
              <p className="meta-sm">{t("settings.device.whenHint", { minutes: HOME_ASKED_FOR_MS / 60_000 })}</p>
              {others.length <= HOME_OTHERS_SHOWN ? null : (
                <p className="meta-sm">
                  {t("settings.device.screensMost", { most: HOME_OTHERS_SHOWN, readings: others.map(({ name }) => name).join(", ") })}
                </p>
              )}
              {data.screens.map((screen) => {
                const all = kinds.map(({ kind }) => kind);
                const now = whenShown(screen, all);
                const parts = SCREEN_SHOWS_WHEN.flatMap((when) => {
                  const these = kinds.filter(({ kind }) => whenShown(screen, [kind]) === when).map((one) => one.name);
                  return these.length === 0 ? [] : [`${these.join(", ")}: ${t(`settings.device.when.${when}`)}`];
                });
                return (
                  <When
                    key={screen.id}
                    label={
                      now === undefined ? t("settings.device.screenSome", { name: screen.name, readings: parts.join("; ") }) : screen.name
                    }
                    now={now}
                    save={async (when) => await change({ action: "screen", id, screen: screen.id, ...SCREEN_ASKS[when] })}
                  />
                );
              })}
            </fieldset>
          )}
          {comforts.length === 0 ? null : (
            <Comfortable
              home={data}
              kinds={comforts}
              rooms={[...new Set(placeable.filter(isComfort).flatMap(({ room }) => room ?? []))]}
              save={async (asked) => await change({ action: "comfortable", id, ...asked })}
            />
          )}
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
              all={readings}
              busy={busy === `correct ${one.id}`}
              measure={async () => await measure(one)}
              save={async (shows) => await correct(one, shows)}
            />
          ))}
        </fieldset>
      )}
    </section>
  );
  return (
    <>
      {data !== undefined && readings.length === 0 ? null : measures}
      {own === undefined || data?.has === undefined ? null : (
        <section aria-label={t("settings.device.screenShowsOf", { name })}>
          <h4>{t("settings.device.screenShows")}</h4>
          {ofScreen ? <PageNote tone={tone} note={note} /> : null}
          <ScreenShows
            screen={own}
            has={data.has}
            save={async (kind, when) => await change({ action: "screen", id, screen: id, kinds: [kind], ...SCREEN_ASKS[when] })}
          />
        </section>
      )}
    </>
  );
}

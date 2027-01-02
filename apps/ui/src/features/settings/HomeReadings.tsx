import {
  figureTyped,
  figureWords,
  HOME_COMFORT_KINDS,
  HOME_COMFORT_RANGE,
  HOME_COMFORTABLE,
  HOME_HISTORY_KEEPS,
  HomeComfortableSchema,
  isReadingKind,
  kindsToShow,
  type HardwareHome,
  type HomeComfortKind,
  type HomeHistoryKeep,
  type HomeReadingKind,
} from "@tavi/contracts";
import { useRef, useState } from "react";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useLocale, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { CheckList } from "../../ui/CheckList.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, LoadState, Notice } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { useDeviceHome, type HomeChange } from "./use-device-home.js";

type Kind = { readonly kind: HomeReadingKind; readonly name: string };
type Change = (asked: HomeChange) => Promise<Outcome<unknown>>;

/** What holds for every room: which readings are remembered, and what is comfortable. The home answers for it as part of device `id`. */
export function HomeReadings({ id }: { readonly id: string }) {
  const t = useT();
  const locale = useLocale();
  const { home, error, loading, reload, change } = useDeviceHome(id);
  const [open, setOpen] = useState<"history" | "comfortable">();
  if (home === undefined) return <LoadState error={error} reload={reload} loading={loading} />;
  const { history, comfortable, otherwise } = home;
  // What nothing measures any more is there while it is remembered, to be let go of.
  const kinds = kindsToShow(locale, home.has ?? [], history?.kinds ?? []).flatMap(({ kind, name }): readonly Kind[] =>
    isReadingKind(kind) ? [{ kind, name: name ?? kind }] : [],
  );
  const comforts = kinds.filter(({ kind }) => isComfort(kind));
  const names = kinds.filter(({ kind }) => history?.kinds.includes(kind) === true).map(({ name }) => name);
  const elsewhere = otherwise.map(({ room, outside }) =>
    outside === true ? t("settings.device.roomOutside", { room }) : t("settings.device.roomOwn", { room }),
  );
  const close = (): void => setOpen(undefined);
  return (
    <>
      {home.reads ? null : <Notice>{t("settings.device.notRead")}</Notice>}
      <ActionRow
        label={t("settings.device.remember")}
        help={t(kinds.length === 0 ? "settings.device.rememberNothing" : "settings.device.rememberHint")}
        state={
          history === undefined || names.length === 0
            ? t("settings.device.off")
            : `${names.join(", ")} · ${t(`settings.device.keep.${history.keep}`)}`
        }
        deeds={
          kinds.length === 0
            ? []
            : [
                {
                  label: t("settings.device.change"),
                  name: t("settings.device.changeWhat", { what: t("settings.device.remember") }),
                  asks: true,
                  onPress: () => setOpen("history"),
                },
              ]
        }
      />
      <ActionRow
        label={t("settings.device.comfortable")}
        // With nothing to press, the row says what it waits for, as the one above it does.
        help={[
          t("settings.device.comfortableHint"),
          ...(comforts.length === 0 ? [t("settings.device.comfortableNothing")] : []),
          ...elsewhere,
        ].join(" ")}
        state={HOME_COMFORT_KINDS.map((kind) => rangeWords(locale, kind, comfortable[kind] ?? HOME_COMFORTABLE[kind])).join(" · ")}
        deeds={
          comforts.length === 0
            ? []
            : [
                {
                  label: t("settings.device.change"),
                  name: t("settings.device.changeWhat", { what: t("settings.device.comfortable") }),
                  asks: true,
                  onPress: () => setOpen("comfortable"),
                },
              ]
        }
      />
      {open === "history" ? <History home={home} kinds={kinds} change={change} onClose={close} /> : null}
      {open === "comfortable" ? <Comfortable home={home} kinds={comforts} change={change} onClose={close} /> : null}
    </>
  );
}

const isComfort = (kind: string): kind is HomeComfortKind => (HOME_COMFORT_KINDS as readonly string[]).includes(kind);
const unitOf = (kind: HomeComfortKind): string => (kind === "temperature" ? "Cel" : "%");
const rangeWords = (locale: ReturnType<typeof useLocale>, kind: HomeComfortKind, [low, high]: readonly [number, number]): string =>
  `${figureWords(locale, low, undefined)}–${figureWords(locale, high, unitOf(kind))}`;

/** Which readings the home remembers, and for how long: it says what is deleted before that is saved. */
function History({
  home: { history },
  kinds,
  change,
  onClose,
}: {
  readonly home: HardwareHome;
  readonly kinds: readonly Kind[];
  readonly change: Change;
  readonly onClose: () => void;
}) {
  const t = useT();
  const before = history?.kinds ?? [];
  const [chosen, setChosen] = useState<readonly string[]>(before);
  const [keep, setKeep] = useState<HomeHistoryKeep>(history?.keep ?? "month");
  const off = kinds.filter(({ kind }) => before.includes(kind) && !chosen.includes(kind));
  const on = kinds.filter(({ kind }) => !before.includes(kind) && chosen.includes(kind));
  const shorter = history?.keep === "year" && keep !== "year" && chosen.length > 0;
  const deletes = off.length > 0 || shorter;
  const { saving, failure, submit } = useFormSubmit(
    true,
    async () => {
      const saved = await change({
        action: "remember",
        ...(on.length === 0 ? {} : { on: on.map(({ kind }) => kind) }),
        ...(off.length === 0 ? {} : { off: off.map(({ kind }) => kind) }),
        ...(chosen.length === 0 || keep === history?.keep ? {} : { keep }),
      });
      return saved.ok ? undefined : saved.message;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.device.remember")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <CheckList
          label={t("settings.device.remember")}
          options={kinds.map(({ kind, name }) => ({
            value: kind,
            label: name,
            help: kind === "co2" ? t("settings.device.co2Tells") : undefined,
          }))}
          chosen={chosen}
          onChange={setChosen}
        />
        {chosen.length === 0 ? null : (
          <Field label={t("settings.device.keep")}>
            {(control) => (
              <Select {...control} value={keep} onChange={({ target }) => setKeep(target.value as HomeHistoryKeep)}>
                {HOME_HISTORY_KEEPS.map((one) => (
                  <option key={one} value={one}>
                    {t(`settings.device.keep.${one}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div role="status">
          {off.length === 0 ? null : (
            <Notice>{t("settings.device.forgetKind", { reading: off.map(({ name }) => name).join(", ") })}</Notice>
          )}
          {shorter ? <Notice>{t("settings.device.forgetYear")}</Notice> : null}
        </div>
        <Failure message={failure} />
        <div className="actions">
          <Button variant={deletes ? "destructive" : "primary"} type="submit" disabled={saving}>
            {t(deletes ? "settings.device.saveDelete" : "settings.hardware.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** What is comfortable in the home, and in a room by itself; in one that is outside, nothing is. */
function Comfortable({
  home: { comfortable, otherwise, rooms },
  kinds,
  change,
  onClose,
}: {
  readonly home: HardwareHome;
  readonly kinds: readonly Kind[];
  readonly change: Change;
  readonly onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [room, setRoom] = useState("");
  const own = otherwise.find((one) => one.room === room);
  /** What was typed or ticked for this room, over what holds. */
  const [typed, setTyped] = useState<Partial<Record<HomeComfortKind, readonly [string, string]>>>({});
  const [ticked, setTicked] = useState<boolean>();
  const outside = room !== "" && (ticked ?? own?.outside === true);
  const ranges = room === "" ? comfortable : (own?.comfortable ?? {});
  const comforts = HOME_COMFORT_KINDS.flatMap((kind) => kinds.filter((one) => one.kind === kind).map(({ name }) => ({ kind, name })));
  const textOf = (kind: HomeComfortKind): readonly [string, string] => {
    const [low, high] = ranges[kind] ?? (room === "" ? undefined : comfortable[kind]) ?? HOME_COMFORTABLE[kind];
    return typed[kind] ?? [String(low), String(high)];
  };
  const chosen = (kind: HomeComfortKind) => {
    const [low, high] = textOf(kind);
    return HomeComfortableSchema.shape[kind].safeParse([figureTyped(low), figureTyped(high)]).data;
  };
  const save = async (asked: Omit<Extract<HomeChange, { readonly action: "comfortable" }>, "action">): Promise<string | undefined> => {
    const saved = await change({ action: "comfortable", ...(room === "" ? {} : { room }), ...asked });
    return saved.ok ? undefined : saved.message;
  };
  const changed = comforts.filter(({ kind }) => typed[kind] !== undefined);
  const valid = outside || comforts.every(({ kind }) => chosen(kind) !== undefined);
  const put = useFormSubmit(
    valid,
    async () =>
      await save({
        ...(room === "" || ticked === undefined ? {} : { outside: ticked }),
        ...(outside ? {} : Object.fromEntries(changed.map(({ kind }) => [kind, chosen(kind)]))),
      }),
    onClose,
  );
  /** The kind that is to be as usual again. */
  const usual = useRef<HomeComfortKind>(undefined);
  const back = useFormSubmit(true, async () => (usual.current === undefined ? undefined : await save({ [usual.current]: null })), onClose);
  const busy = put.saving || back.saving;
  const backWords = t(room === "" ? "settings.device.usual" : "settings.device.asEveryRoom");
  return (
    <Modal title={t("settings.device.comfortable")} busy={busy} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) put.submit();
        }}
      >
        <Field label={t("settings.device.comfortIn")}>
          {(control) => (
            <Select
              {...control}
              value={room}
              onChange={({ target }) => {
                setRoom(target.value);
                setTyped({});
                setTicked(undefined);
              }}
            >
              <option value="">{t("settings.device.everyRoom")}</option>
              {rooms.map((one) => (
                <option key={one} value={one}>
                  {one}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {room === "" ? null : (
          <CheckList
            label={room}
            options={[{ value: "outside", label: t("settings.device.outside", { room }), help: t("settings.device.outsideHint") }]}
            chosen={outside ? ["outside"] : []}
            onChange={(next) => setTicked(next.length > 0)}
          />
        )}
        {outside
          ? null
          : comforts.map(({ kind, name }) => {
              const [from, to] = textOf(kind);
              const { min, max, step } = HOME_COMFORT_RANGE[kind];
              const unit = kind === "temperature" ? "°C" : "%";
              return (
                <div key={kind} className="comfort-range">
                  <Field
                    label={t("settings.device.comfortFrom", { reading: name, unit })}
                    hint={t("settings.device.comfortRange", { min, max, unit, step: figureWords(locale, step, undefined) })}
                  >
                    <input inputMode="decimal" value={from} onChange={({ target }) => setTyped({ ...typed, [kind]: [target.value, to] })} />
                  </Field>
                  <Field label={t("settings.device.comfortTo", { reading: name, unit })}>
                    <input inputMode="decimal" value={to} onChange={({ target }) => setTyped({ ...typed, [kind]: [from, target.value] })} />
                  </Field>
                  {ranges[kind] === undefined ? null : (
                    <Button
                      size="sm"
                      disabled={busy}
                      aria-label={`${backWords}: ${name}`}
                      onClick={() => {
                        usual.current = kind;
                        back.submit();
                      }}
                    >
                      {backWords}
                    </Button>
                  )}
                </div>
              );
            })}
        <Failure message={put.failure ?? back.failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={busy || !valid}>
            {t("settings.hardware.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

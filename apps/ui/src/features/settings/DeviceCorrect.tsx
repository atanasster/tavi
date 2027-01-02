import {
  correctionToCome,
  figureTyped,
  figureWords,
  readingName,
  unitWords,
  type DeviceReading,
  type HardwareCorrected,
  type HardwareMeasured,
  type HardwarePayload,
} from "@tavi/contracts";
import { useEffect, useRef, useState } from "react";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useLocale, useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";

/** Beside how long its measuring may take, so long is waited for the reading to come and the device to take its correction. */
const CORRECTING_MS = 20_000;

/** What a reading is called, and by which board where the device has several. */
export function useReadingName(): (one: DeviceReading, all: readonly DeviceReading[]) => string {
  const t = useT();
  const locale = useLocale();
  return (one, all) => {
    const name = readingName(locale, one, all);
    return one.board === null ? name : t("settings.device.ofBoard", { name, board: one.board });
  };
}

/** The readings that a better instrument can put right, each in a window of its own. */
export function DeviceCorrect({
  device: { id, name },
  readings,
  say,
}: {
  readonly device: { readonly id: string; readonly name: string };
  readonly readings: readonly DeviceReading[];
  readonly say: (note: string) => void;
}) {
  const t = useT();
  const called = useReadingName();
  const [open, setOpen] = useState<DeviceReading>();
  const correctable = readings.filter(({ correctedBy }) => correctedBy !== undefined);
  if (correctable.length === 0) return null;
  return (
    <SettingGroup title={t("settings.device.correcting")} about={t("settings.device.correctingHint")}>
      {correctable.map((one) => (
        <ActionRow
          key={`${one.board ?? ""}/${one.id}`}
          label={called(one, readings)}
          deeds={[
            {
              label: t("settings.device.correctOpen"),
              name: t("settings.device.correctLabel", { reading: called(one, readings) }),
              asks: true,
              onPress: () => setOpen(one),
            },
          ]}
        />
      ))}
      {open === undefined ? null : (
        <Correct id={id} device={name} reading={open} name={called(open, readings)} say={say} onClose={() => setOpen(undefined)} />
      )}
    </SettingGroup>
  );
}

/** One reading put right by a better instrument beside it, or left as its maker sent it again. */
function Correct({
  id,
  device,
  reading: { board, id: reading, unit, measureMs = 0 },
  name,
  say,
  onClose,
}: {
  readonly id: string;
  readonly device: string;
  readonly reading: DeviceReading;
  readonly name: string;
  readonly say: (note: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { client } = useWorkspace();
  const [typed, setTyped] = useState("");
  /** What it says now, or why that is not known; undefined while it measures. */
  const [now, setNow] = useState<Outcome<HardwareMeasured>>();
  const of = { id, reading, ...(board === null ? {} : { board }) };
  const measure = useRef(
    async () =>
      await ask<HardwareMeasured>(client, "hardware", { action: "measure", ...of } satisfies HardwarePayload, {
        timeoutMs: measureMs + CORRECTING_MS,
      }),
  );
  // Whoever is about to say what another shows sees what this one does.
  useEffect(() => {
    let isHere = true;
    void measure.current().then((said) => {
      if (isHere) setNow(said);
    });
    return () => {
      isHere = false;
    };
  }, []);
  const shows = figureTyped(typed);
  const by = shows === undefined || now?.ok !== true ? 0 : correctionToCome(shows, now.value.value);
  const words = unitWords(unit);
  const correct = async (what: number | null): Promise<string | undefined> => {
    // It may measure once more, where its correction was changed meanwhile.
    const answer = await ask<HardwareCorrected>(client, "hardware", { action: "correct", ...of, shows: what } satisfies HardwarePayload, {
      timeoutMs: 2 * measureMs + CORRECTING_MS,
    });
    if (!answer.ok) return answer.message;
    const { correction, measured, waits } = answer.value;
    const said =
      measured === undefined
        ? t("settings.device.uncorrected", { reading: name })
        : t("settings.device.corrected", {
            reading: name,
            measured: figureWords(locale, measured, unit),
            correction: figureWords(locale, correction, unit),
          });
    say(waits === true ? `${said} ${t("settings.device.correctionWaits", { name: device })}` : said);
    return undefined;
  };
  const put = useFormSubmit(shows !== undefined, async () => await correct(shows ?? null), onClose);
  const back = useFormSubmit(true, async () => await correct(null), onClose);
  const busy = put.saving || back.saving;
  return (
    <Modal title={t("settings.device.correctLabel", { reading: name })} busy={busy} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) put.submit();
        }}
      >
        <p role="status">
          {now === undefined
            ? t("settings.device.measuring")
            : now.ok
              ? // As measured, finer than the page's row says it: the correction is worked out from this figure.
                t("settings.device.says", { reading: name, value: figureWords(locale, now.value.value, unit) })
              : now.message}
        </p>
        <Field
          label={t("settings.device.shows", { reading: words === undefined ? name : `${name}, ${words}` })}
          {...(by === 0
            ? {}
            : {
                hint: t(by > 0 ? "settings.device.willShowMore" : "settings.device.willShowLess", {
                  by: figureWords(locale, Math.abs(by), unit),
                }),
              })}
        >
          <input name="shows" value={typed} autoComplete="off" onChange={({ target }) => setTyped(target.value)} />
        </Field>
        <Failure message={put.failure ?? back.failure} />
        <div className="actions">
          <Button disabled={busy} onClick={back.submit}>
            {t("settings.device.uncorrect")}
          </Button>
          <Button variant="primary" type="submit" disabled={busy || shows === undefined}>
            {t(busy ? "settings.device.measuring" : "settings.device.correct")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

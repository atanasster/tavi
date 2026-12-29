import {
  HomeNameSchema,
  type DeviceWatch,
  type HardwarePayload,
  type HardwareWatches,
  type ServedDeviceInfo,
  watchedAs,
} from "@tavi/contracts";
import { useRef, useState } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { whenLocal } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { DeviceRoom } from "./DeviceRoom.js";

/** With no answer for so long, how they are is not known: a question may hang, or wait for a connection, much longer before it fails. */
const SILENT_MS = 12_000;

type Translate = ReturnType<typeof useT>;
type Place = Omit<Extract<HardwarePayload, { readonly action: "place" }>, "action" | "id" | "board" | "sensor">;

/** What a sensor is called: by its person, or else by what it is, and by its maker's word and its board where another is the same. */
function called(t: Translate, one: DeviceWatch, all: readonly DeviceWatch[]): string {
  const { board, id, is, name } = one;
  if (name !== undefined) return name;
  const kind = t(`settings.watches.is.${is}`);
  const alike = all.filter((other) => other.is === is && other.name === undefined);
  if (alike.length === 1) return kind;
  const its = `${kind} (${id})`;
  return board !== null && alike.some((other) => other.id === id && other.board !== board)
    ? t("settings.device.ofBoard", { name: its, board })
    : its;
}

/** How it is now. `isAway`: Tavi was not reached just now, so nobody knows of any of them. */
function stateWords(t: Translate, watch: DeviceWatch, isAway: boolean, timeZone: string | undefined): string {
  const { is, said } = watch;
  if (is === "presence") return t("settings.watches.presence");
  const as = watchedAs(watch, isAway);
  if (said === undefined || as === "never") return t("settings.watches.never");
  const heard = whenLocal(said.heard, timeZone);
  if (as === "lost") return t("settings.watches.notHeard", { when: heard });
  if (as === "off") return t(`settings.watches.off.${is}`);
  const sounds = t(`settings.watches.on.${is}`, { when: whenLocal(said.since, timeZone) });
  return as === "on" ? sounds : `${sounds} ${t("settings.watches.stillAlarm", { when: heard })}`;
}

/** What a person calls a door or an alarm. */
function Named({
  of,
  now,
  save,
}: {
  readonly of: string;
  readonly now: string | undefined;
  readonly save: (name: string | null) => Promise<boolean>;
}) {
  const t = useT();
  const [typed, setTyped] = useState<string>();
  const name = (typed ?? now ?? "").trim();
  const isNew = typed !== undefined && name !== (now ?? "") && (name === "" || HomeNameSchema.safeParse(name).success);
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (isNew) void save(name === "" ? null : name).then((done) => done && setTyped(undefined));
      }}
    >
      <Field label={t("settings.watches.name")} hint={t("settings.watches.nameHint")}>
        <input value={typed ?? now ?? ""} maxLength={32} onChange={({ target }) => setTyped(target.value)} />
      </Field>
      <div className="actions">
        <Button type="submit" aria-label={t("settings.watches.saveNameOf", { sensor: of })} disabled={!isNew}>
          {t("settings.watches.saveName")}
        </Button>
      </div>
    </form>
  );
}

/** A device's doors, alarms and presence sensors: how each is now, its room, and what a person calls it. */
export function DeviceWatches({
  device: { id, name },
  suggested,
  onChange,
}: {
  readonly device: Pick<ServedDeviceInfo, "id" | "name">;
  /** What its room may be called, of one that was only just let in. */
  readonly suggested?: string | undefined;
  readonly onChange: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const timeZone = useTimeZone();
  const answeredAt = useRef(0);
  const [isSilent, setSilent] = useState(false);
  const answered = (): void => {
    answeredAt.current = Date.now();
    setSilent(false);
  };
  const { data, error, loading, reload, replace } = useLoaded(
    async () => {
      const outcome = await ask<HardwareWatches>(client, "hardware", { action: "watches", id } satisfies HardwarePayload);
      if (outcome.ok) answered();
      return outcome;
    },
    [id],
    { serial: true },
  );
  // A door opens while somebody looks, and while nobody did, nothing was asked.
  usePoll(
    () => {
      setSilent(Date.now() - answeredAt.current > SILENT_MS);
      reload();
    },
    LIVE_POLL_MS,
    { visibility: true },
  );
  const { note, tone, run } = useAction(() => undefined);
  const watches = data?.watches ?? [];
  if (watches.length === 0 && (data !== undefined || error === undefined)) return null;
  const place = async (one: DeviceWatch, asked: Place): Promise<boolean> => {
    let done = false;
    await run("place", async () => {
      const answer = await ask<HardwareWatches>(client, "hardware", {
        ...{ action: "place", id, sensor: one.id, ...asked },
        ...(one.board === null ? {} : { board: one.board }),
      } satisfies HardwarePayload);
      done = answer.ok;
      if (answer.ok) {
        replace(answer.value);
        answered();
        onChange();
      }
      return mapOutcome(answer, () => t("settings.hardware.saved", { name }));
    });
    return done;
  };
  const isDanger = watches.some(({ is }) => is === "smoke" || is === "co");
  return (
    <section aria-label={t("settings.watches.of", { name })}>
      <h4>{t("settings.watches.title")}</h4>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined || data.reads ? null : <p className="meta-sm">{t("settings.device.notRead")}</p>}
      {isDanger ? <p className="meta-sm">{t("settings.watches.noCertified")}</p> : null}
      {watches.map((one) => {
        const its = called(t, one, watches);
        const { is, room } = one;
        const isPlaced = room !== undefined || one.name !== undefined;
        return (
          <fieldset key={`${one.board ?? ""}/${one.id}`} className="choices">
            <legend>{its}</legend>
            <p>{stateWords(t, one, isSilent || error !== undefined, timeZone)}</p>
            <DeviceRoom
              of={its}
              now={room}
              suggested={watches.length === 1 ? suggested : undefined}
              rooms={data?.rooms ?? []}
              hint={t(is === "presence" ? "settings.watches.roomHintPresence" : "settings.watches.roomHint")}
              save={async (next) => await place(one, { room: next })}
            />
            {is === "presence" ? null : <Named of={its} now={one.name} save={async (next) => await place(one, { name: next })} />}
            {(is === "door" || is === "window") && isPlaced ? (
              <Field label={t("settings.watches.kind")}>
                {(control) => (
                  <Select
                    {...control}
                    value={is}
                    onChange={({ target }) => void place(one, { is: target.value === "window" ? "window" : "door" })}
                  >
                    <option value="door">{t("settings.watches.is.door")}</option>
                    <option value="window">{t("settings.watches.is.window")}</option>
                  </Select>
                )}
              </Field>
            ) : null}
          </fieldset>
        );
      })}
    </section>
  );
}

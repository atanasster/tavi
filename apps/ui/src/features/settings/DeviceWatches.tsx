import { HomeNameSchema, type DeviceWatch, type HardwarePayload, type HardwareWatches, watchedAs } from "@tavi/contracts";
import { useRef, useState } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { whenLocal } from "../../lib/time.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow, TextRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { RoomRow } from "./RoomRow.js";

/** With no answer for so long, how they are is not known: a question may hang, or wait for a connection, much longer before it fails. */
const SILENT_MS = 12_000;

type Translate = ReturnType<typeof useT>;
type Place = Omit<Extract<HardwarePayload, { readonly action: "place" }>, "action" | "id" | "board" | "sensor">;

/** What a sensor is called: by its person, or else by what it is, and by its maker's word and its board where another is the same. */
export function watchName(t: Translate, one: DeviceWatch, all: readonly DeviceWatch[]): string {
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
export function stateWords(t: Translate, watch: DeviceWatch, isAway: boolean, timeZone: string | undefined): string {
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

/** A device's doors, alarms and presence sensors, asked for again and again while somebody looks. */
export function useDeviceWatches(id: string): {
  readonly watches: readonly DeviceWatch[];
  readonly rooms: readonly string[];
  /** The home's sensors are read. */
  readonly reads: boolean;
  readonly error: string | undefined;
  readonly reload: () => void;
  /** Tavi was not reached just now: nobody knows how any of them is. */
  readonly isAway: boolean;
  readonly place: (one: DeviceWatch, asked: Place) => Promise<Outcome<HardwareWatches>>;
} {
  const { client } = useWorkspace();
  const answeredAt = useRef(0);
  const [isSilent, setSilent] = useState(false);
  const answered = (): void => {
    answeredAt.current = Date.now();
    setSilent(false);
  };
  const { data, error, reload, replace } = useLoaded(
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
  const place = async (one: DeviceWatch, asked: Place): Promise<Outcome<HardwareWatches>> => {
    const answer = await ask<HardwareWatches>(client, "hardware", {
      ...{ action: "place", id, sensor: one.id, ...asked },
      ...(one.board === null ? {} : { board: one.board }),
    } satisfies HardwarePayload);
    if (answer.ok) {
      replace(answer.value);
      answered();
    }
    return answer;
  };
  return {
    watches: data?.watches ?? [],
    rooms: data?.rooms ?? [],
    reads: data?.reads !== false,
    error,
    reload,
    isAway: isSilent || error !== undefined,
    place,
  };
}

/** One of them: its room, what a person calls it, and whether a door is a window. */
export function DeviceWatchGroup({
  watch,
  all,
  rooms,
  suggested,
  place,
}: {
  readonly watch: DeviceWatch;
  readonly all: readonly DeviceWatch[];
  readonly rooms: readonly string[];
  /** What a new room for it may be called. */
  readonly suggested: string;
  readonly place: (asked: Place) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const { is, room } = watch;
  const name = useSetting(watch.name ?? "", async (next) => await place({ name: next === "" ? null : next }));
  const kind = useSetting<string>(is, async (next) => await place({ is: next === "window" ? "window" : "door" }));
  const isPlaced = room !== undefined || watch.name !== undefined;
  return (
    <SettingGroup title={watchName(t, watch, all)} {...(is === "smoke" || is === "co" ? { about: t("settings.watches.noCertified") } : {})}>
      <RoomRow
        label={t("settings.device.room")}
        help={t(is === "presence" ? "settings.watches.roomHintPresence" : "settings.watches.roomHint")}
        now={room}
        suggested={suggested}
        rooms={rooms}
        save={async (next) => await place({ room: next })}
      />
      {is === "presence" ? null : (
        <TextRow
          label={t("settings.watches.name")}
          help={t("settings.watches.nameHint")}
          setting={name}
          valid={(typed) => typed === "" || HomeNameSchema.safeParse(typed).success}
        />
      )}
      {(is === "door" || is === "window") && isPlaced ? (
        <ChoiceRow label={t("settings.watches.kind")} setting={kind}>
          <option value="door">{t("settings.watches.is.door")}</option>
          <option value="window">{t("settings.watches.is.window")}</option>
        </ChoiceRow>
      ) : null}
    </SettingGroup>
  );
}

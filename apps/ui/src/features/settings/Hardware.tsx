import { useState } from "react";

import { doorLink } from "@tavi/contracts";
import type {
  AskingUnit,
  HardwareAccepted,
  HardwareAsking,
  HardwarePairing,
  HardwarePermitted,
  HardwareChange,
  HardwareList,
  HardwareManifestReview,
  HardwarePayload,
  HardwareShown,
  HardwareUnit,
  HardwareUnits,
  NearbyUnit,
  ServedDeviceInfo,
} from "@tavi/contracts";

import { useAnnounce } from "../../hooks/use-announce.js";
import { useAction, useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, useNow, usePoll } from "../../hooks/use-poll.js";
import { translateNow, useLocale, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type AskOptions, type Outcome } from "../../lib/ipc.js";
import { localTime, when } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Confirm } from "../../ui/Confirm.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { withParts } from "../../ui/with-parts.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { useProven } from "./household-api.js";
import { buttonWords, nowWords, pluggedWords } from "./hardware-now.js";
import { AddUnit } from "./AddUnit.js";
import { AskingUnits } from "./AskingUnits.js";
import { DeviceFields, NAME_MAX, trimmed, type DeviceWords } from "./DeviceFields.js";
import { DeviceChats } from "./DeviceChats.js";
import { DeviceRules } from "./DeviceRules.js";
import { DeviceHome } from "./DeviceHome.js";
import { DeviceWatches } from "./DeviceWatches.js";
import { DeviceSettings } from "./DeviceSettings.js";
import { DevicePermits } from "./DevicePermits.js";
import { DeviceSpeech } from "./DeviceSpeech.js";
import { FindUnits } from "./FindUnits.js";
import { ApproveReview } from "./HardwareReview.js";
import { ServerName } from "./ServerName.js";
import { isSameUnit, titleOf } from "./units.js";
import { WaitingUnits, type LetIn } from "./WaitingUnits.js";

/** What is open over the page. */
type Open =
  | { readonly what: "add" }
  | { readonly what: "find" }
  /** One unit, from its code until it is let in; `asked` when its person picked this Tavi on its screen. */
  | { readonly what: "bring"; readonly unit: NearbyUnit; readonly asked: boolean }
  /** A code for a board of `device`, as it was when the code was made. */
  | { readonly what: "code"; readonly device: ServedDeviceInfo; readonly code: HardwarePairing; readonly replaces?: string }
  /** A code for another board in the place of `board`, which of whose alarms sound was the answer. */
  | { readonly what: "replace"; readonly device: ServedDeviceInfo; readonly board: string; readonly sounding: string }
  | { readonly what: "remove"; readonly device: ServedDeviceInfo; readonly sounding?: string }
  | {
      readonly what: "forget";
      readonly device: ServedDeviceInfo;
      readonly board: string;
      readonly cable: boolean;
      readonly unit: boolean;
      /** Which of its alarms sound, once that was the answer. */
      readonly sounding?: string;
    };

const DEVICE_WORDS = ["name", "area", "about"] as const;
const wordsOf = ({ name, area, about }: ServedDeviceInfo): DeviceWords => ({ name, area: area ?? "", about: about ?? "" });

const waits = ({ manifests }: ServedDeviceInfo): boolean => manifests.some(({ state }) => state !== "approved");

/** Settings → Home devices: the home's own small devices, for an admin to let in, name, place, approve and take out. */
export function Hardware({ deviceId }: { /** Which device is unfolded as the page opens. */ readonly deviceId?: string | undefined }) {
  const t = useT();
  const locale = useLocale();
  const { client } = useWorkspace();
  const timeZone = useTimeZone();
  const { data, error, loading, reload } = useLoaded(() => ask<HardwareList>(client, "hardware", { action: "list" }), [], { serial: true });
  const units = useLoaded(() => ask<HardwareUnits>(client, "hardware", { action: "units" }), [], { serial: true });
  const asking = useLoaded(() => ask<HardwareAsking>(client, "hardware", { action: "asking" }), [], { serial: true });
  // A board asks, joins, and says what it is, whenever it likes.
  usePoll(() => {
    reload();
    units.reload();
    asking.reload();
  }, LIVE_POLL_MS);
  const { busy, note, tone, run, say } = useAction(reload);
  const { askProven, dialog } = useProven();
  const [open, setOpen] = useState<Open>();
  const [unfolded, setUnfolded] = useState(deviceId);
  /** The one that was let in last, whose readings are offered a room by where it is, or else by its name. */
  const [justIn, setJustIn] = useState<{ readonly id: string; readonly room: string }>();
  const close = (): void => setOpen(undefined);
  const askHardware = async <T,>(payload: HardwarePayload, options?: AskOptions): Promise<Outcome<T>> =>
    await askProven((password) => ask<T>(client, "hardware", password === undefined ? payload : { ...payload, password }, options));
  /** Does `payload`, and says `done` of the device it changed. */
  const change = async (payload: HardwarePayload, done: (device: ServedDeviceInfo) => string): Promise<void> =>
    await run(payload.action, async () => mapOutcome(await askHardware<HardwareChange>(payload), ({ device }) => done(device)));
  /** Takes out what the window is about. False while an alarm of that sounds: the window then says so, and asks once more. */
  const takeOut = async (what: Extract<Open, { readonly what: "remove" | "forget" }>): Promise<boolean> => {
    const { id } = what.device;
    let sounding: string | undefined;
    await run(what.what, async () => {
      const answer = await askHardware<HardwareChange>({
        ...(what.what === "forget" ? { action: "forget", id, board: what.board } : { action: "remove", id }),
        ...(what.sounding === undefined ? {} : { sounding: true }),
      });
      const said = answer.ok ? undefined : answer.details?.["sounding"];
      if (typeof said !== "string")
        return mapOutcome(answer, ({ device: { name } }) =>
          what.what === "forget"
            ? translateNow("settings.hardware.forgotten", { board: what.board })
            : translateNow("settings.hardware.removed", { name }),
        );
      sounding = said;
      return { ok: true, value: undefined };
    });
    if (sounding === undefined) return true;
    setOpen({ ...what, sounding });
    return false;
  };
  /** Opens the window with a code, or the one that says which alarms of `replaces` sound. True where it did either. */
  const letIn = async (device: ServedDeviceInfo, replaces?: string, wasTold = false): Promise<boolean> => {
    let opened = false;
    await run("pair", async () => {
      const made = await askHardware<HardwarePairing>({
        action: "pair",
        id: device.id,
        ...(replaces === undefined ? {} : { replaces }),
        ...(wasTold ? { sounding: true } : {}),
      });
      const sounding = made.ok ? undefined : made.details?.["sounding"];
      if (replaces !== undefined && typeof sounding === "string") {
        setOpen({ what: "replace", device, board: replaces, sounding });
        opened = true;
        return { ok: true, value: undefined };
      }
      if (made.ok) {
        setOpen({ what: "code", device: made.value.device, code: made.value, ...(replaces === undefined ? {} : { replaces }) });
        opened = true;
      }
      return mapOutcome(made, () => undefined);
    });
    return opened;
  };

  const accept = async (unit: HardwareUnit, { placing, marked }: LetIn): Promise<string | undefined> => {
    const { id, cameAt, review } = unit;
    const { name, area, about } = placing.as === "device" ? placing.words : { name: "", area: "", about: "" };
    const taken = await askHardware<HardwareAccepted>({
      action: "accept",
      unit: id,
      cameAt,
      ...(review?.declares === undefined ? {} : { digest: review.digest }),
      ...(marked ? { marked: true } : {}),
      ...(placing.as === "board"
        ? { into: placing.into, ...("board" in placing ? { board: placing.board } : { replaces: placing.replaces }) }
        : { name, ...(area === "" ? {} : { area }), ...(about === "" ? {} : { about }) }),
    });
    // One that joined again meanwhile is shown as it is now.
    units.reload();
    if (!taken.ok) return taken.message;
    if (placing.as === "device") {
      const { id: now, name: its } = taken.value.device;
      setUnfolded(now);
      setJustIn({ id: now, room: area === "" ? its : area });
    }
    reload();
    say(translateNow("settings.hardware.unit.isIn", { name: taken.value.device.name }));
    return undefined;
  };
  const decline = async ({ id }: HardwareUnit): Promise<string | undefined> => {
    const turned = await askHardware({ action: "decline", unit: id });
    units.reload();
    if (!turned.ok) return turned.message;
    say(translateNow("settings.hardware.unit.turnedAway"));
    return undefined;
  };
  const describe = async ({ id }: HardwareUnit, text: string): Promise<string | undefined> => {
    const described = await askHardware({ action: "describe-unit", unit: id, text });
    units.reload();
    return described.ok ? undefined : described.message;
  };
  /** Closed as it is done, so that the window is gone before the list says so. */
  const andClose = (problem: string | undefined): string | undefined => {
    if (problem === undefined) close();
    return problem;
  };
  const bring = (unit: NearbyUnit): void =>
    setOpen({ what: "bring", unit, asked: asking.data?.units.some((one) => isSameUnit(one, unit)) === true });
  const turnAway = async ({ at, says }: Pick<AskingUnit, "at" | "says">): Promise<void> =>
    await run("turn-away", async () => {
      const left = await askHardware<HardwareAsking>({ action: "turn-away", at, unit: says.unit });
      if (left.ok) asking.replace(left.value);
      return mapOutcome(left, () => translateNow("settings.hardware.asks.turnedAway"));
    });
  const nameOf = (id: string): string => data?.devices.find((one) => one.id === id)?.name ?? id;

  const devices = [...(data?.devices ?? [])].sort((left, right) => Number(waits(right)) - Number(waits(left)));
  const allUnits = units.data?.units ?? [];
  const brought = open?.what === "bring" ? open.unit : undefined;
  // The one in the window is let in there.
  const unitsWaiting = allUnits.filter(({ id }) => id !== brought?.says.unit);
  const unitsAsking = asking.data?.units ?? [];
  const waiting = devices.filter(waits).length + unitsWaiting.length;
  const waitingText = waiting === 0 ? undefined : t("settings.hardware.waiting", { count: waiting });
  const asksText = unitsAsking.length === 0 ? undefined : t("settings.hardware.asks.count", { count: unitsAsking.length });
  useAnnounce([asksText, waitingText].filter((text) => text !== undefined).join(" ") || undefined);
  return (
    <section className="settings">
      <PageHead className="settings-head" title={t("settings.hardware.title")} description={t("settings.hardware.description")}>
        <div className="actions">
          <Button variant="primary" onClick={() => setOpen({ what: "find" })}>
            {t("settings.hardware.find")}
          </Button>
          <Button onClick={() => setOpen({ what: "add" })}>{t("settings.hardware.add")}</Button>
        </div>
      </PageHead>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data?.door === "off" || data?.door === "unheard" ? (
        <Notice>
          {withParts(t(data.door === "off" ? "settings.hardware.doorOff" : "settings.hardware.doorUnheard"), {
            command: <Command>{data.door === "off" ? "tavi door on" : "tavi door serve"}</Command>,
          })}
        </Notice>
      ) : null}
      <LoadState error={asking.error} reload={asking.reload} loading={false} />
      <AskingUnits units={unitsAsking} nameOf={nameOf} busy={busy !== undefined} onAdd={bring} onNotMine={(unit) => void turnAway(unit)} />
      {waitingText === undefined ? null : <Notice>{waitingText}</Notice>}
      <LoadState error={units.error} reload={units.reload} loading={false} />
      <WaitingUnits units={unitsWaiting} devices={devices} accept={accept} decline={decline} describe={describe} />
      {data !== undefined && devices.length === 0 && allUnits.length === 0 && unitsAsking.length === 0 ? (
        <Notice>{t("settings.hardware.none")}</Notice>
      ) : null}
      <ul className="rows">
        {devices.map((device) => {
          const { id, name, area, about, parts, reports, manifests, buttons } = device;
          const shown = unfolded === id;
          const seen = parts.flatMap(({ seenAt }) => (seenAt === null ? [] : [seenAt])).sort();
          const latest = seen.at(-1);
          return (
            <li key={id} className="row household-person">
              <span className="credential-name">
                <strong>{name}</strong>
                <span className="meta-sm">
                  {[
                    ...(area === null ? [] : [area]),
                    parts.length === 0
                      ? t(manifests.length === 0 ? "settings.hardware.noBoard" : "settings.hardware.ownProgram")
                      : latest === undefined
                        ? t("settings.hardware.boards", { count: parts.length })
                        : t("settings.hardware.boardsSeen", { count: parts.length, when: when(latest, timeZone) }),
                  ].join(" · ")}
                </span>
              </span>
              {waits(device) ? <span className="badge badge-warning">{t("settings.hardware.waits")}</span> : null}
              <span className="actions">
                <RowAction
                  tone={waits(device) && !shown ? "awaited" : "plain"}
                  aria-expanded={shown}
                  aria-controls={`hardware-${id}`}
                  aria-label={t(
                    shown ? "settings.hardware.foldLabel" : waits(device) ? "settings.hardware.lookLabel" : "settings.hardware.manageLabel",
                    {
                      name,
                    },
                  )}
                  onClick={() => setUnfolded(shown ? undefined : id)}
                >
                  {t(shown ? "settings.hardware.fold" : waits(device) ? "settings.hardware.look" : "settings.hardware.manage")}
                </RowAction>
              </span>
              {shown ? (
                <div className="household-detail" id={`hardware-${id}`}>
                  {reports
                    .filter((report) => report.board === null && nowWords(t, locale, timeZone, report).length > 0)
                    .map((report) => (
                      <p key="itself" className="muted">
                        {nowWords(t, locale, timeZone, report).join(" · ")}
                      </p>
                    ))}
                  <Reviews
                    device={device}
                    nameOf={nameOf}
                    busy={busy !== undefined}
                    onApprove={(review, marked) =>
                      void change(
                        {
                          action: "approve",
                          id,
                          digest: review.digest,
                          ...(review.board === null ? {} : { board: review.board }),
                          ...(marked ? { marked: true } : {}),
                        },
                        () => translateNow("settings.hardware.approved", { name: review.board ?? name }),
                      )
                    }
                  />
                  <Names
                    device={device}
                    save={async (next) => {
                      const { name: called, area: place, about: sentence } = next;
                      if (called !== name) {
                        const renamed = await askHardware<HardwareChange>({ action: "rename", id, name: called });
                        if (!renamed.ok) return renamed.message;
                        reload();
                      }
                      if (place !== (area ?? "")) {
                        const placed = await askHardware<HardwareChange>({ action: "area", id, area: place === "" ? null : place });
                        if (!placed.ok) return placed.message;
                      }
                      if (sentence !== (about ?? "")) {
                        const told = await askHardware<HardwareChange>({ action: "about", id, about: sentence === "" ? null : sentence });
                        if (!told.ok) return told.message;
                      }
                      reload();
                      say(translateNow("settings.hardware.saved", { name: called }));
                      return undefined;
                    }}
                  />
                  <DeviceSpeech
                    device={device}
                    save={async (next) => {
                      const set = await askHardware<HardwareChange>({ action: "speech", id, ...next });
                      if (!set.ok) return set.message;
                      reload();
                      say(translateNow("settings.hardware.saved", { name }));
                      return undefined;
                    }}
                  />
                  <DeviceInHome device={device} suggested={justIn?.id === device.id ? justIn.room : undefined} />
                  <DeviceSettings device={device} />
                  <DevicePermits device={device} save={async (permit) => await askHardware<HardwarePermitted>(permit)} />
                  <DeviceChats device={device} />
                  <DeviceRules device={device} />
                  {parts.length === 0 ? null : (
                    <ul className="rows" aria-label={t("settings.hardware.boardsOf", { name })}>
                      {parts.map(({ part, unitId, seenAt, goneAt, cable }) => {
                        const report = reports.find(({ board }) => board === part);
                        return (
                          <li key={part} className="row">
                            <span className="credential-name">
                              <strong>{part}</strong>
                              <span className="meta-sm">
                                {[
                                  report?.health !== undefined
                                    ? t("settings.hardware.here")
                                    : goneAt !== null
                                      ? t("settings.hardware.goneSince", { when: when(goneAt, timeZone) })
                                      : seenAt === null
                                        ? t("settings.hardware.neverSeen")
                                        : t("settings.hardware.seen", { when: when(seenAt, timeZone) }),
                                  ...(cable === null ? [] : [pluggedWords(t, cable.port)]),
                                  ...(report === undefined ? [] : nowWords(t, locale, timeZone, report)),
                                  ...(report?.names === undefined ? [] : [t("settings.hardware.undescribed")]),
                                ].join(" · ")}
                              </span>
                            </span>
                            <span className="actions">
                              {/* What is on a cable is replaced by plugging another in. */}
                              {cable !== null ? null : (
                                <RowAction
                                  aria-label={t("settings.hardware.replaceLabel", { board: part })}
                                  disabled={busy !== undefined}
                                  onClick={() => void letIn(device, part)}
                                >
                                  {t("settings.hardware.replace")}
                                </RowAction>
                              )}
                              <RowAction
                                tone="danger"
                                aria-label={t("settings.hardware.forgetLabel", { board: part })}
                                disabled={busy !== undefined}
                                onClick={() =>
                                  setOpen({ what: "forget", device, board: part, cable: cable !== null, unit: unitId !== null })
                                }
                              >
                                {t("settings.hardware.forget")}
                              </RowAction>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {buttons.map((one) => (
                    <p key={one.button} className="muted">
                      {buttonWords(t, one)}
                    </p>
                  ))}
                  <div className="actions">
                    <Button disabled={busy !== undefined} onClick={() => void letIn(device)}>
                      {t("settings.hardware.letIn")}
                    </Button>
                    <Button variant="danger" disabled={busy !== undefined} onClick={() => setOpen({ what: "remove", device })}>
                      {t("settings.hardware.remove", { name })}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {data?.door === "on" || data?.door === "unheard" ? <ServerName door={data.door} askHardware={askHardware} say={say} /> : null}
      {open?.what === "add" ? (
        <AddHardware
          onClose={close}
          add={async (name) => {
            const added = await askHardware<HardwareChange>({ action: "add", name });
            if (!added.ok) return added.message;
            setUnfolded(added.value.device.id);
            reload();
            say(translateNow("settings.hardware.added", { name: added.value.device.name }));
            return undefined;
          }}
        />
      ) : null}
      {open?.what === "find" ? (
        <FindUnits
          askHardware={askHardware}
          nameOf={nameOf}
          onCables={unitsWaiting.flatMap(({ cable }) => (cable === null ? [] : [cable.port]))}
          onPlugged={(port) => {
            close();
            say(translateNow("settings.hardware.find.plugged", { port }));
          }}
          onPick={bring}
          onClose={close}
        />
      ) : null}
      {open?.what === "bring" ? (
        <AddUnit
          unit={open.unit}
          asks={!open.asked ? undefined : unitsAsking.some((one) => isSameUnit(one, open.unit)) ? "now" : "over"}
          waiting={allUnits.find(({ id }) => id === open.unit.says.unit)}
          askHardware={askHardware}
          look={() => {
            units.reload();
            // It asks no more once its code was right.
            asking.reload();
          }}
          notMine={() => {
            close();
            void turnAway(open.unit);
          }}
          onClose={(comes) => {
            close();
            if (comes) say(translateNow("settings.hardware.find.joined", { title: titleOf(open.unit) }));
          }}
          devices={devices}
          accept={async (unit, how) => andClose(await accept(unit, how))}
          decline={async (unit) => andClose(await decline(unit))}
          describe={describe}
        />
      ) : null}
      {open?.what === "code" ? (
        <BoardCode
          key={open.code.code}
          {...open}
          now={data?.devices.find(({ id }) => id === open.device.id)}
          heard={data?.door === "on"}
          again={() => void letIn(open.device, open.replaces)}
          onClose={close}
        />
      ) : null}
      {open?.what === "forget" ? (
        <Confirm
          title={t("settings.hardware.forgetTitle", { board: open.board, name: open.device.name })}
          message={
            open.sounding === undefined
              ? t(
                  open.cable
                    ? "settings.hardware.forgetCable"
                    : open.unit
                      ? "settings.hardware.forgetUnit"
                      : "settings.hardware.forgetAbout",
                )
              : t("settings.hardware.alarmSounds", { sensors: open.sounding })
          }
          action={t(open.sounding === undefined ? "settings.hardware.forgetYes" : "settings.hardware.alarmSoundsYes")}
          onClose={close}
          onConfirm={async () => await takeOut(open)}
        />
      ) : null}
      {open?.what === "replace" ? (
        <Confirm
          title={t("settings.hardware.replaceTitle", { board: open.board })}
          message={t("settings.hardware.alarmSounds", { sensors: open.sounding })}
          action={t("settings.hardware.alarmSoundsReplace")}
          onClose={close}
          onConfirm={async () => !(await letIn(open.device, open.board, true))}
        />
      ) : null}
      {open?.what === "remove" ? (
        <Confirm
          title={t("settings.hardware.removeTitle", { name: open.device.name })}
          message={
            open.sounding === undefined
              ? t(
                  open.device.parts.some(({ unitId }) => unitId !== null)
                    ? "settings.hardware.removeUnits"
                    : "settings.hardware.removeAbout",
                )
              : t("settings.hardware.alarmSounds", { sensors: open.sounding })
          }
          action={
            open.sounding === undefined ? t("settings.hardware.remove", { name: open.device.name }) : t("settings.hardware.alarmSoundsYes")
          }
          onClose={close}
          onConfirm={async () => await takeOut(open)}
        />
      ) : null}
      {dialog}
    </section>
  );
}

/** What a device watches and what it measures: a room that one of the two made is there for the other. */
function DeviceInHome(its: Pick<Parameters<typeof DeviceHome>[0], "device" | "suggested">) {
  const [changed, setChanged] = useState(0);
  return (
    <>
      <DeviceWatches {...its} onChange={() => setChanged((before) => before + 1)} />
      <DeviceHome {...its} changed={changed} />
    </>
  );
}

/** What a device and its boards say they are, read as it is unfolded and again when one says something else. */
function Reviews({
  device,
  nameOf,
  busy,
  onApprove,
}: {
  readonly device: ServedDeviceInfo;
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  readonly busy: boolean;
  readonly onApprove: (review: HardwareManifestReview, marked: boolean) => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const key = device.manifests.map(({ board, digest, state }) => `${board ?? ""}:${digest}:${state}`).join("\n");
  const { data, error, reload } = useLoaded(() => ask<HardwareShown>(client, "hardware", { action: "show", id: device.id }), [key]);
  return (
    <LoadState error={error} reload={reload} loading={data === undefined}>
      {data?.reviews.length === 0 ? <p className="muted">{t("settings.hardware.saidNothing")}</p> : null}
      {(data?.reviews ?? []).map((review) => (
        <ApproveReview
          key={`${review.board ?? ""}:${review.digest}`}
          review={review}
          nameOf={nameOf}
          busy={busy}
          onApprove={(marked) => onApprove(review, marked)}
        />
      ))}
    </LoadState>
  );
}

/** A device's name, its place, and what it is in the household's words. */
function Names({ device, save }: { readonly device: ServedDeviceInfo; readonly save: (next: DeviceWords) => Promise<string | undefined> }) {
  const t = useT();
  const own = wordsOf(device);
  /** What was typed and is not saved: with none, the device's own as it is now. */
  const [typed, setTyped] = useState<Partial<DeviceWords>>({});
  const value = { ...own, ...typed };
  const next = trimmed(value);
  const changed = DEVICE_WORDS.some((word) => next[word] !== own[word]);
  const { saving, failure, submit } = useFormSubmit(
    next.name !== "" && changed,
    async () => await save(next),
    () => setTyped({}),
  );
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {/* Only what the person changed is held: the rest follows the device. */}
      <DeviceFields
        value={value}
        onChange={(now) =>
          setTyped(Object.fromEntries(DEVICE_WORDS.filter((word) => now[word] !== own[word]).map((word) => [word, now[word]])))
        }
      />
      <Failure message={failure} />
      <div className="actions">
        <Button type="submit" disabled={saving}>
          {t("settings.hardware.save")}
        </Button>
      </div>
    </form>
  );
}

function AddHardware({ add, onClose }: { readonly add: (name: string) => Promise<string | undefined>; readonly onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const { saving, failure, submit } = useFormSubmit(name.trim() !== "", async () => await add(name.trim()), onClose);
  return (
    <Modal title={t("settings.hardware.addTitle")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p>{t("settings.hardware.addAbout")}</p>
        <Field label={t("settings.hardware.name")} hint={t("settings.hardware.nameHint")}>
          <input name="name" value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving || name.trim() === ""}>
            {t("settings.hardware.addYes")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The code a board joins with, and that it did. */
function BoardCode({
  device,
  code,
  replaces,
  now,
  heard,
  again,
  onClose,
}: {
  readonly device: ServedDeviceInfo;
  readonly code: HardwarePairing;
  readonly replaces?: string | undefined;
  /** The device as it is now. */
  readonly now: ServedDeviceInfo | undefined;
  /** A door listens for the board. */
  readonly heard: boolean;
  /** Asks for another code. */
  readonly again: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const over = useNow(1_000) >= Date.parse(code.expiresAt);
  const joined = now?.parts.find(({ part, addedAt }) => !device.parts.some((one) => one.part === part && one.addedAt === addedAt));
  return (
    <Modal
      title={
        replaces === undefined
          ? t("settings.hardware.codeTitle", { name: device.name })
          : t("settings.hardware.replaceTitle", { board: replaces })
      }
      onClose={onClose}
    >
      <div role="status">
        {joined !== undefined ? (
          <Notice>{t("settings.hardware.joined", { board: joined.part, name: device.name })}</Notice>
        ) : over ? (
          <Notice>{t("settings.hardware.codeOver")}</Notice>
        ) : null}
      </div>
      {joined === undefined && !over ? (
        <>
          <p>{t("settings.hardware.codeAbout")}</p>
          <p className="hardware-code">
            <code>{code.code}</code>
          </p>
          <p className="muted">{t("settings.hardware.codeEnds", { time: localTime(code.expiresAt, timeZone) })}</p>
          <p className="muted">
            {code.addresses.length === 0
              ? t("settings.hardware.codeNowhere")
              : withParts(t("settings.hardware.codeWhere"), {
                  where: <code>{code.addresses.map((address) => doorLink(address, code.port)).join(", ")}</code>,
                })}
          </p>
          {heard ? null : <Notice>{withParts(t("settings.hardware.doorUnheard"), { command: <Command>tavi door serve</Command> })}</Notice>}
        </>
      ) : null}
      <div className="actions">
        {joined === undefined && over ? (
          <Button variant="primary" onClick={again}>
            {t("settings.hardware.codeAgain")}
          </Button>
        ) : null}
        <Button onClick={onClose}>{t(joined === undefined ? "settings.hardware.codeClose" : "settings.hardware.done")}</Button>
      </div>
    </Modal>
  );
}

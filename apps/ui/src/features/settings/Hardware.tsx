import { useState } from "react";

import type {
  AskingUnit,
  HardwareAccepted,
  HardwareAsking,
  HardwarePairing,
  HardwareChange,
  HardwareDoor,
  HardwareList,
  HardwarePayload,
  HardwareUnit,
  HardwareUnits,
  NearbyUnit,
  ServedDeviceInfo,
} from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useAnnounce } from "../../hooks/use-announce.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useResetOnChange } from "../../hooks/use-reset-on-change.js";
import { translateNow, useLocale, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type AskOptions, type Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { deviceOfSub } from "../shell/route.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { AddHardware } from "./AddHardware.js";
import { AddUnit } from "./AddUnit.js";
import { AskingUnits } from "./AskingUnits.js";
import { BoardCode } from "./BoardCode.js";
import { DevicePage, type DeviceDeeds } from "./DevicePage.js";
import { FindUnits } from "./FindUnits.js";
import { awaySinceWords, isApprovable, isUnread, lastHeard, mainReadings, presenceOf } from "./hardware-now.js";
import { HomeReadings } from "./HomeReadings.js";
import { HomeThings } from "./HomeThings.js";
import { useProven } from "./household-api.js";
import { ServerName } from "./ServerName.js";
import { SettingsLink, SettingsUp, type OpenSettings } from "./SettingsLink.js";
import { isSameUnit, titleOf } from "./units.js";
import { WaitingUnits, type LetIn } from "./WaitingUnits.js";
import { CommandDetails } from "./CommandDetails.js";

/** What is open over the page. */
type Open =
  /** Whoever asked is setting up, and is led to what a device needs first, once the page knows what that is. */
  | { readonly what: "led" }
  | { readonly what: "add" }
  | { readonly what: "find" }
  /** Boards cannot join yet: whether they may, before what was asked for. */
  | { readonly what: "door-on"; readonly next: "add" | "find" }
  /** Whether no board is to reach this Tavi any more. */
  | { readonly what: "door-off" }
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

/** The owner waits ten seconds for the door's program, after its service manager started it. */
const DOOR_WAIT_MS = 40_000;

const waits = ({ manifests }: ServedDeviceInfo): boolean => manifests.some(({ state }) => state !== "approved");

/** Settings → Home devices: the home's own small devices, for an admin to let in, name, place, approve and take out, each on a page of its own. */
export function Hardware({
  sub,
  add,
  onOpen,
}: {
  /** The device whose page is open, and which part of it (`deviceOfSub`); none, their list. */
  readonly sub?: string | undefined;
  /** Opened to add a device, and which time that was asked for. */
  readonly add?: number | undefined;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => ask<HardwareList>(client, "hardware", { action: "list" }), [], { serial: true });
  const units = useLoaded(() => ask<HardwareUnits>(client, "hardware", { action: "units" }), [], { serial: true });
  const asking = useLoaded(() => ask<HardwareAsking>(client, "hardware", { action: "asking" }), [], { serial: true });
  // A board asks, joins, and says what it is, whenever it likes.
  usePoll(() => {
    reload();
    units.reload();
    asking.reload();
  }, LIVE_POLL_MS);
  const { busy, note, tone, run, say, clear } = useAction(reload);
  const { askProven, dialog } = useProven();
  const [open, setOpen] = useState<Open | undefined>(add === undefined ? undefined : { what: "led" });
  /** The page that a deed opened, of a device that is new or the list without one: what came of the deed is said there. */
  const [led, setLed] = useState<{ readonly to: string | undefined /** The list has had it. */; readonly listed?: boolean }>();
  useResetOnChange([sub], () => {
    if (led !== undefined && led.to === sub) return;
    clear();
    setLed(undefined);
    setOpen(undefined);
  });
  useResetOnChange([add], () => {
    if (add !== undefined) setOpen({ what: "led" });
  });
  const lead = (to: string | undefined): void => {
    setLed({ to });
    onOpen("hardware", to);
  };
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
    /** Its page is no more. */
    let gone = false;
    await run(what.what, async () => {
      const answer = await askHardware<HardwareChange>({
        ...(what.what === "forget" ? { action: "forget", id, board: what.board } : { action: "remove", id }),
        ...(what.sounding === undefined ? {} : { sounding: true }),
      });
      const said = answer.ok ? undefined : answer.details?.["sounding"];
      gone = answer.ok && what.what === "remove";
      if (typeof said !== "string")
        return mapOutcome(answer, ({ device: { name } }) =>
          what.what === "forget"
            ? translateNow("settings.hardware.forgotten", { board: what.board })
            : translateNow("settings.hardware.removed", { name }),
        );
      sounding = said;
      return { ok: true, value: undefined };
    });
    if (sounding !== undefined) {
      setOpen({ ...what, sounding });
      return false;
    }
    if (gone) {
      lead(undefined);
    }
    return true;
  };
  /** Lets the home's boards reach this Tavi, or no more. True once they can join. */
  const turnDoor = async (on: boolean): Promise<boolean> => {
    let opened = false;
    await run("door", async () =>
      // It answers once the door's program listens, which takes a moment to start.
      mapOutcome(await askHardware<HardwareDoor>({ action: "door", on }, { timeoutMs: DOOR_WAIT_MS }), ({ door, kept, unkept }) => {
        opened = door === "on" && unkept === undefined;
        if (door === "off") return translateNow("settings.hardware.doorIsOff");
        switch (unkept?.why) {
          case undefined:
            return translateNow(kept === "login" ? "settings.hardware.doorIsOn" : "settings.hardware.doorIsOnNow");
          case "by-hand":
            return translateNow("settings.hardware.doorByHand", { command: unkept.command });
          case "service":
            return translateNow("settings.hardware.doorService", { path: unkept.path });
          case "failed":
            return translateNow("settings.hardware.doorFailed", { said: unkept.said });
          case "closed":
            return translateNow("settings.hardware.doorClosed", { port: String(unkept.port) });
          case "starting":
            return translateNow("settings.hardware.doorSoon");
        }
      }),
    );
    return opened;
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

  const accept = async (unit: HardwareUnit, { placing, marked, keepsSaid }: LetIn): Promise<string | undefined> => {
    const { id, cameAt, review } = unit;
    const { name, area, about } = placing.as === "device" ? placing.words : { name: "", area: "", about: "" };
    const whose = placing.as === "device" ? placing.whose : undefined;
    const taken = await askHardware<HardwareAccepted>({
      action: "accept",
      unit: id,
      cameAt,
      ...(review?.declares === undefined ? {} : { digest: review.digest }),
      ...(marked ? { marked: true } : {}),
      ...(keepsSaid === undefined ? {} : { keepsSaid }),
      ...(placing.as === "board"
        ? { into: placing.into, ...("board" in placing ? { board: placing.board } : { replaces: placing.replaces }) }
        : {
            name,
            ...(area === "" ? {} : { area }),
            ...(about === "" ? {} : { about }),
            ...(whose === undefined ? {} : { belongs: whose }),
          }),
    });
    // One that joined again meanwhile is shown as it is now.
    units.reload();
    if (!taken.ok) return taken.message;
    if (placing.as === "device") lead(taken.value.device.id);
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
  const shown = deviceOfSub(sub);
  const device = shown === undefined ? undefined : data?.devices.find(({ id }) => id === shown.id);
  const deeds: DeviceDeeds = {
    letIn: (its, replaces) => void letIn(its, replaces),
    takeOut: (its, { part, cable, unitId }) =>
      setOpen({ what: "forget", device: its, board: part, cable: cable !== null, unit: unitId !== null }),
    remove: (its) => setOpen({ what: "remove", device: its }),
    approve: ({ id, name }, { digest, board }, { marked, keepsSaid }) =>
      void change(
        {
          ...{ action: "approve", id, digest },
          ...(board === null ? {} : { board }),
          ...(marked ? { marked: true } : {}),
          ...(keepsSaid === undefined ? {} : { keepsSaid }),
        },
        () => translateNow("settings.hardware.approved", { name: board ?? name }),
      ),
  };
  const first = data?.devices[0];
  /** It was let in just now, and is on the list once that is read again. */
  const isNew = shown !== undefined && led?.to === shown.id && led.listed !== true;
  if (isNew && device !== undefined) setLed({ ...led, listed: true });
  const isDoorShut = data?.door === "off" || data?.door === "unheard";
  if (open?.what === "led" && (data !== undefined || error !== undefined))
    setOpen(isDoorShut ? { what: "door-on", next: "add" } : { what: "add" });
  const isDoorOpen = data?.door === "on" || data?.door === "unheard";
  const doorRow = (
    <ActionRow
      label={t("settings.hardware.doorLabel")}
      help={t(
        data?.door === "off"
          ? "settings.hardware.doorOff"
          : data?.door === "unheard"
            ? "settings.hardware.doorUnheard"
            : "settings.hardware.doorHelp",
      )}
      busy={busy !== undefined}
      deeds={
        isDoorShut
          ? [
              {
                label: t(busy === "door" ? "settings.hardware.doorOpening" : "settings.hardware.doorTurnOn"),
                onPress: () => void turnDoor(true),
              },
            ]
          : [{ label: t("settings.hardware.doorTurnOff"), asks: true, onPress: () => setOpen({ what: "door-off" }) }]
      }
      details={
        <CommandDetails
          of={t("settings.hardware.doorLabel")}
          command={data?.door === "off" ? "tavi door on" : data?.door === "unheard" ? "tavi door serve" : "tavi door off"}
        />
      }
    />
  );
  return (
    <section className="settings settings-column">
      {shown === undefined ? (
        <>
          <PageHead className="settings-head" title={t("settings.hardware.title")} description={t("settings.hardware.description")}>
            <div className="actions">
              <Button
                variant={isDoorShut ? "default" : "primary"}
                onClick={() => setOpen(isDoorShut ? { what: "door-on", next: "find" } : { what: "find" })}
              >
                {t("settings.hardware.find")}
              </Button>
              <Button onClick={() => setOpen({ what: "add" })}>{t("settings.hardware.add")}</Button>
            </div>
          </PageHead>
          <LoadState error={error} reload={reload} loading={loading && data === undefined}>
            <PageNote tone={tone} note={note} />
          </LoadState>
          {isDoorShut ? <SettingGroup title={t("settings.hardware.doorGroup")}>{doorRow}</SettingGroup> : null}
          <LoadState error={asking.error} reload={asking.reload} loading={false} />
          <AskingUnits
            units={unitsAsking}
            nameOf={nameOf}
            busy={busy !== undefined}
            onAdd={bring}
            onNotMine={(unit) => void turnAway(unit)}
          />
          {waitingText === undefined ? null : <Notice>{waitingText}</Notice>}
          <LoadState error={units.error} reload={units.reload} loading={false} />
          <WaitingUnits
            units={unitsWaiting}
            devices={devices}
            takers={data?.takers}
            rooms={data?.rooms ?? []}
            accept={accept}
            decline={decline}
          />
          {data !== undefined && devices.length === 0 && allUnits.length === 0 && unitsAsking.length === 0 ? (
            <Notice>{t("settings.hardware.none")}</Notice>
          ) : null}
          {devices.length === 0 ? null : (
            <SettingGroup title={t("settings.hardware.yours")}>
              {devices.map((one) => (
                <DeviceLink key={one.id} device={one} onOpen={onOpen} />
              ))}
            </SettingGroup>
          )}
          <HomeThings say={say} takers={data?.takers} />
          {first === undefined && !isDoorOpen ? null : (
            <SettingGroup title={t("settings.hardware.wholeHome")} about={t("settings.hardware.wholeHomeHint")}>
              {first === undefined ? null : <HomeReadings id={first.id} />}
              {isDoorOpen ? <ServerName door={data.door === "on" ? "on" : "unheard"} askHardware={askHardware} say={say} /> : null}
              {isDoorShut ? null : doorRow}
            </SettingGroup>
          )}
        </>
      ) : device === undefined ? (
        <>
          <SettingsUp to={["hardware"]} label={t("settings.hardware.title")} onOpen={onOpen} />
          <PageHead className="settings-head" title={t("settings.hardware.title")} />
          <LoadState error={error} reload={reload} loading={data === undefined || isNew} />
          {data === undefined || isNew ? null : <Notice>{t("settings.hardware.isGone")}</Notice>}
        </>
      ) : (
        <DevicePage
          key={device.id}
          device={device}
          part={shown.part}
          busy={busy !== undefined}
          nameOf={nameOf}
          askHardware={askHardware}
          reload={reload}
          say={say}
          deeds={deeds}
          onOpen={onOpen}
          note={<PageNote tone={tone} note={note} />}
        />
      )}
      {open?.what === "door-on" ? (
        <Confirm
          title={t("settings.hardware.doorOnTitle")}
          message={t("settings.hardware.doorOnAbout")}
          action={t("settings.hardware.doorTurnOn")}
          working={t("settings.hardware.doorOpening")}
          grave={false}
          onClose={close}
          onConfirm={async () => {
            // Boards can join: what was asked for takes this window's place. Else the page says what is wrong.
            const isOn = await turnDoor(true);
            if (isOn) setOpen({ what: open.next });
            return !isOn;
          }}
        >
          {/* A board on a cable of Tavi's own computer needs no network: it is found with them off. */}
          {open.next === "find" ? (
            <Button variant="link" onClick={() => setOpen({ what: "find" })}>
              {t("settings.hardware.doorCableOnly")}
            </Button>
          ) : null}
        </Confirm>
      ) : null}
      {open?.what === "add" ? (
        <AddHardware
          onClose={close}
          add={async (name) => {
            const added = await askHardware<HardwareChange>({ action: "add", name });
            if (!added.ok) return added.message;
            lead(added.value.device.id);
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
          takers={data?.takers}
          rooms={data?.rooms ?? []}
          accept={async (unit, how) => andClose(await accept(unit, how))}
          decline={async (unit) => andClose(await decline(unit))}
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
      {open?.what === "door-off" ? (
        <Confirm
          title={t("settings.hardware.doorOffTitle")}
          message={t("settings.hardware.doorOffAbout")}
          action={t("settings.hardware.doorTurnOff")}
          onClose={close}
          grave={false}
          onConfirm={async () => void (await turnDoor(false))}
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

/** A device's line in the list: where it is and what it measures, and whether it is there. */
function DeviceLink({ device, onOpen }: { readonly device: ServedDeviceInfo; readonly onOpen: OpenSettings }) {
  const t = useT();
  const locale = useLocale();
  const timeZone = useTimeZone();
  const { id, name, area, reports } = device;
  const how = presenceOf(device);
  const heard = lastHeard(device);
  const isOut = awaySinceWords(t, timeZone, device.comes);
  const help = [
    ...(area === null ? [] : [area]),
    // One on a battery sleeps between what it measures, which counts for a while.
    ...mainReadings(t, locale, reports, isOut !== undefined),
    ...(isOut !== undefined
      ? [isOut]
      : how === "online" || heard === undefined
        ? []
        : [t("settings.hardware.lastHeard", { when: when(heard, timeZone) })]),
  ].join(" · ");
  return (
    <SettingsLink
      to={["hardware", id]}
      label={name}
      {...(help === "" ? {} : { help })}
      value={
        isApprovable(device) ? (
          <span className="badge badge-warning">{t("settings.hardware.waits")}</span>
        ) : isUnread(device) ? (
          // "Away" alone would say that it is switched off: it is there, and this Tavi cannot read it. Nor does it wait
          // for its person, who can approve nothing of it until it is updated.
          <span className="badge badge-warning">{t("settings.hardware.unreadShort")}</span>
        ) : (
          t(`settings.hardware.${how}`)
        )
      }
      onOpen={onOpen}
    />
  );
}

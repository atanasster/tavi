import { useState } from "react";

import {
  aimedAt,
  brightnessOf,
  careOf,
  canSwitch,
  deafIn,
  isListToCheck,
  isMetered,
  isOnNow,
  thingLines,
  thingsByRoom,
  titleOfThing,
  wattsOf,
  wattsSaid,
  type DeviceTakers,
  type ThingLine,
  type ThingsList,
  type ThingsPayload,
  type ThingsSet,
} from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { LoadState, Notice } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, SwitchRow } from "../../ui/SettingRow.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import { useAdmin, usePerson } from "../shell/Workspace.js";
import { HomePower } from "./HomePower.js";
import { useThings, type AskThings } from "./use-things.js";

const addThing = lazyModule(() => import("./AddThing.js").then((module) => module.AddThing));
const oneThing = lazyModule(() => import("./OneThing.js").then((module) => module.OneThing));

const whoseRooms = lazyModule(() => import("./WhoseRooms.js").then((module) => module.WhoseRooms));
const roomNames = lazyModule(() => import("./RoomNames.js").then((module) => module.RoomNames));

/** `add`: from its beginning, or from one of those that wait, all of them, or Home Assistant. */
type Open =
  | { readonly what: "add"; readonly from?: Parameters<typeof addThing.Route>[0]["beginning"] }
  | { readonly what: "one"; readonly id: string }
  | { readonly what: "whose" }
  | { readonly what: "names" };

/** The home's lights and plugs by room, each with its switch: pressed, it tells the thing itself, with no model asked. */
export function HomeThings({
  say,
  takers,
}: {
  readonly say: (note: string) => void;
  /** Who a room could be given to, once it is read. */
  readonly takers?: DeviceTakers | undefined;
}) {
  const t = useT();
  const { list, error, loading, look, replace, isAdding, askThings, dialog } = useThings();
  const [open, setOpen] = useState<Open>();
  const close = (): void => {
    setOpen(undefined);
    look();
  };
  const things = list?.things ?? [];
  const news = things.filter(({ isNew }) => isNew === true);
  const line = open?.what === "one" ? thingLines(things).find(({ all }) => all.some(({ id }) => id === open.id)) : undefined;
  return (
    <>
      <SettingGroup title={t("settings.things.title")} list>
        <LoadState error={error} reload={look} loading={loading && list === undefined} />
        <ActionRow
          label={translateCore("things.flow.title")}
          {...(list !== undefined && things.length === 0 ? { help: translateCore("things.list.none") } : {})}
          deeds={[
            {
              label: t("settings.things.add"),
              name: translateCore("things.flow.title"),
              asks: true,
              onPress: () => setOpen({ what: "add" }),
            },
          ]}
        />
        {isAdding && open?.what !== "add" ? (
          <ActionRow
            label={translateCore("things.list.adding")}
            deeds={[{ label: translateCore("things.list.see"), asks: true, onPress: () => setOpen({ what: "add" }) }]}
          />
        ) : null}
        {list?.homeAssistant === undefined ? null : (
          <ActionRow
            label={translateCore("things.assistant.title")}
            help={translateCore(`things.assistant.${list.homeAssistant.how}`)}
            deeds={[
              {
                label: t("settings.things.open"),
                name: translateCore("things.list.open", { name: translateCore("things.assistant.title") }),
                asks: true,
                onPress: () => setOpen({ what: "add", from: { at: "assistant" } }),
              },
            ]}
          />
        )}
        {(list?.rooms.length ?? 0) > 0 ? (
          <ActionRow
            label={translateCore("things.names.title")}
            help={translateCore("things.names.about")}
            deeds={[
              {
                label: t("settings.things.open"),
                name: translateCore("things.list.open", { name: translateCore("things.names.title") }),
                asks: true,
                onPress: () => setOpen({ what: "names" }),
              },
            ]}
          />
        ) : null}
        {takers?.accountsOn === true && (list?.rooms.length ?? 0) > 0 ? (
          <ActionRow
            label={t("settings.things.whose")}
            help={t("settings.things.whoseAbout")}
            deeds={[
              {
                label: t("settings.things.open"),
                name: translateCore("things.list.open", { name: t("settings.things.whose") }),
                asks: true,
                onPress: () => setOpen({ what: "whose" }),
              },
            ]}
          />
        ) : null}
        {isListToCheck(news) ? (
          <ActionRow
            label={translateCore("things.tick.list", { count: news.length })}
            help={translateCore("things.tick.listAbout")}
            deeds={[
              { label: translateCore("things.tick.title"), asks: true, onPress: () => setOpen({ what: "add", from: { at: "check" } }) },
            ]}
          />
        ) : (
          news.map((thing) => (
            <ActionRow
              key={thing.id}
              label={titleOfThing(thing, translateCore)}
              help={translateCore("things.list.newAbout")}
              deeds={[
                {
                  label: translateCore("things.list.new"),
                  name: `${translateCore("things.list.new")}: ${titleOfThing(thing, translateCore)}`,
                  asks: true,
                  onPress: () => setOpen({ what: "add", from: { at: "which", id: thing.id } }),
                },
              ]}
            />
          ))
        )}
      </SettingGroup>
      <RoomsOfThings list={list} askThings={askThings} look={look} onOpen={(id) => setOpen({ what: "one", id })} />
      {open?.what === "whose" && takers !== undefined && list !== undefined ? (
        <ViewBoundary resetKey="whose-rooms" what="panel" onRetry={whoseRooms.retry}>
          <whoseRooms.Route rooms={list.rooms} takers={takers} askThings={askThings} onList={replace} onClose={close} />
        </ViewBoundary>
      ) : null}
      {open?.what === "names" && list !== undefined ? (
        <ViewBoundary resetKey="room-names" what="panel" onRetry={roomNames.retry}>
          <roomNames.Route rooms={list.rooms} askThings={askThings} onList={replace} onClose={close} />
        </ViewBoundary>
      ) : null}
      {things.some(isMetered) ? <HomePower things={things} /> : null}
      {open?.what === "add" ? (
        <ViewBoundary resetKey="add-thing" what="panel" onRetry={addThing.retry}>
          <addThing.Route things={things} list={list} askThings={askThings} beginning={open.from} onList={replace} onClose={close} />
        </ViewBoundary>
      ) : null}
      {line === undefined ? null : (
        <ViewBoundary resetKey={line.first.id} what="panel" onRetry={oneThing.retry}>
          <oneThing.Route
            line={line}
            list={list}
            askThings={askThings}
            onList={replace}
            onGone={(note) => {
              close();
              say(note);
            }}
            onClose={close}
          />
        </ViewBoundary>
      )}
      {open?.what === "one" && list !== undefined && line === undefined ? <Notice>{translateCore("things.state.gone")}</Notice> : null}
      {dialog}
    </>
  );
}

/** The rooms with what is in each, a switch a line. */
export function RoomsOfThings({
  list,
  askThings,
  look,
  onOpen,
}: {
  readonly list: ThingsList | undefined;
  readonly askThings: AskThings;
  readonly look: () => void;
  readonly onOpen: (id: string) => void;
}) {
  const t = useT();
  const me = usePerson();
  return thingsByRoom(list?.rooms ?? [], list?.things ?? []).map(({ room, lines }) => {
    const whose = list?.rooms.find(({ name }) => name === room)?.whose;
    const about =
      whose === undefined ? undefined : whose.id === me ? t("settings.things.roomMine") : t("settings.things.roomOf", { name: whose.name });
    return (
      <SettingGroup key={room ?? ""} title={room ?? translateCore("things.list.noRoom")} about={about} list>
        <RoomLights room={room} lines={lines} askThings={askThings} look={look} />
        {lines.map((one) => (
          <ThingRow key={one.first.id} line={one} askThings={askThings} look={look} onOpen={() => onOpen(one.first.id)} />
        ))}
      </SettingGroup>
    );
  });
}

/** Switches what `payload` names, and says what is wrong where one of them did not do it. */
async function switched(
  askThings: AskThings,
  payload: Omit<Extract<ThingsPayload, { readonly action: "set" }>, "action">,
): Promise<Outcome<unknown>> {
  const answer = await askThings<ThingsSet>({ action: "set", ...payload });
  if (!answer.ok) return answer;
  const deaf = deafIn(answer.value, translateCore);
  return deaf === undefined ? answer : { ok: false, message: deaf };
}

/** A switch over all the lights of a room, where it has several. */
function RoomLights({
  room,
  lines,
  askThings,
  look,
}: {
  readonly room: string | undefined;
  readonly lines: readonly ThingLine[];
  readonly askThings: AskThings;
  readonly look: () => void;
}) {
  const lights = lines.filter((line) => line.first.kind === "light" && canSwitch(line));
  const setting = useSetting(lights.some(isOnNow), async (on) => {
    const answer = await switched(askThings, { ...(room === undefined ? {} : { room }), kind: "light", trait: "onOff", value: on });
    look();
    return answer;
  });
  if (room === undefined || lights.length < 2) return null;
  return (
    <SwitchRow
      label={translateCore("things.list.allLights")}
      name={`${translateCore("things.list.allLights")}: ${room}`}
      setting={setting}
      {...(setting.saving ? { state: translateCore("things.list.sending") } : {})}
    />
  );
}

function ThingRow({
  line,
  askThings,
  look,
  onOpen,
}: {
  readonly line: ThingLine;
  readonly askThings: AskThings;
  readonly look: () => void;
  readonly onOpen: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const admin = useAdmin();
  const { first, all } = line;
  const setting = useSetting(isOnNow(line), async (on) => {
    const answer = await switched(askThings, { ...aimedAt(line), trait: "onOff", value: on });
    look();
    return answer;
  });
  const title = titleOfThing(first, translateCore);
  const isThere = all.some(({ state }) => state === "there");
  const [brightness, watts] = [brightnessOf(line), wattsOf(line)];
  const help = isThere
    ? [
        ...(canSwitch(line) ? [translateCore(setting.value ? "things.list.on" : "things.list.off")] : []),
        ...(first.kind === "sensor" ? [translateCore("things.kind.sensor")] : []),
        ...(setting.value && brightness !== undefined ? [`${String(brightness)}%`] : []),
        ...(all.length > 1 ? [translateCore("things.list.several", { count: all.length })] : []),
      ].join(" · ")
    : translateCore(first.state === "there" ? "things.state.away" : `things.state.${first.state}`);
  // A member dims what they switch, and all else there is to one is an admin's.
  const isAdmins = !admin && all.some((one) => careOf(one, "onOff", !isOnNow(line)) !== "free");
  const more =
    !admin && (isAdmins || brightness === undefined)
      ? []
      : [{ label: translateCore("things.list.open", { name: title }), onSelect: onOpen }];
  const state = setting.saving ? translateCore("things.list.sending") : watts === undefined ? undefined : wattsSaid(watts, locale);
  if (!canSwitch(line)) return <ActionRow label={title} help={help} deeds={[]} more={more} {...(state === undefined ? {} : { state })} />;
  return (
    <SwitchRow
      label={title}
      help={isAdmins ? `${help} · ${t("settings.things.adminsAlone")}` : help}
      setting={setting}
      isOut={!isThere || isAdmins}
      more={more}
      {...(state === undefined ? {} : { state })}
    />
  );
}

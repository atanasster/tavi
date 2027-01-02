import { useId, useState } from "react";

import {
  controlTitle,
  entriesOfLine,
  entryOfRoom,
  isListToCheck,
  isMetered,
  isRefused,
  lineNow,
  refKey,
  switchWords,
  thingLines,
  thingsByRoom,
  titleOfThing,
  valueWords,
  viewNamed,
  wattsSaid,
  type DeviceTakers,
  type ThingLine,
  type ThingsList,
} from "@tavi/contracts";

import { translateCore, useLocale, useT } from "../../lib/i18n.js";
import { Control } from "../../ui/controls/Control.js";
import { ThingHead } from "../../ui/controls/ThingCard.js";
import { IconButton } from "../../ui/IconButton.js";
import { LoadState, Notice } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import { useAdmin, usePerson } from "../shell/Workspace.js";
import { HomePower } from "./HomePower.js";
import { cardRows } from "./ThingCards.js";
import type { HomeControls } from "./use-home-controls.js";
import { useThings } from "./use-things.js";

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
  const { list, controls, error, loading, look, replace, isAdding, askThings, dialog } = useThings();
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
      <RoomsOfThings list={list} controls={controls} onOpen={(id) => setOpen({ what: "one", id })} />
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
            controls={controls}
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
  controls,
  onOpen,
}: {
  readonly list: ThingsList | undefined;
  readonly controls: HomeControls;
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
        <RoomLights room={room} lines={lines} controls={controls} />
        {lines.map((one) => (
          <ThingRow key={one.first.id} line={one} controls={controls} onOpen={() => onOpen(one.first.id)} />
        ))}
      </SettingGroup>
    );
  });
}

/** A switch over all the lights of a room, where it has several. */
function RoomLights({
  room,
  lines,
  controls,
}: {
  readonly room: string | undefined;
  readonly lines: readonly ThingLine[];
  readonly controls: HomeControls;
}) {
  const lights = lines.filter((line) => line.first.kind === "light" && lineNow(controls, line).switches.length > 0);
  const view = room === undefined ? undefined : viewNamed(entryOfRoom(controls.entries, room, "light"), "onOff");
  if (room === undefined || view === undefined || lights.length < 2) return null;
  return (
    <Control
      view={view}
      now={controls.now(view.ref)}
      set={async (value) => await controls.set(view.ref, value)}
      label={translateCore("things.list.allLights")}
      name={`${translateCore("things.list.allLights")}: ${room}`}
      sending={translateCore("things.list.sending")}
    />
  );
}

function ThingRow({ line, controls, onOpen }: { readonly line: ThingLine; readonly controls: HomeControls; readonly onOpen: () => void }) {
  const id = useId();
  const locale = useLocale();
  const admin = useAdmin();
  const { first, all } = line;
  // Several that switch by themselves are each drawn, as the outlets of a strip are.
  const now = lineNow(controls, line);
  const { switches, isOn, levels, brightness, watts } = now;
  const said = switchWords(translateCore, locale, now);
  const toggle = switches[0]?.view;
  const level = levels[0]?.view;
  const title = titleOfThing(first, translateCore);
  const isThere = all.some(({ state }) => state === "there");
  const several = all.length > 1 ? [translateCore("things.list.several", { count: all.length })] : [];
  const entries = entriesOfLine(
    controls.entries,
    all.map(({ id }) => id),
  );
  // A member sets what they switch, and all else there is to one is an admin's: opened, theirs is its card alone, which is
  // worth opening where it has something that is set and that the list does not draw.
  const isAdmins = toggle !== undefined && isRefused(toggle, !isOn);
  const listed = new Set(switches.map(({ view }) => refKey(view.ref)));
  const hasMore = entries.some(({ views }) => views.some(({ ref }) => ref.sort === "set" && !listed.has(refKey(ref))));
  const opens = admin || (!isAdmins && hasMore);
  // One press and a chevron, as a device's row in the same list opens: it is the one thing behind the row.
  const open = opens ? (
    <IconButton
      icon="chevron-down"
      size="sm"
      className="thing-open"
      label={translateCore("things.list.open", { name: title })}
      aria-haspopup="dialog"
      onClick={onOpen}
    />
  ) : null;
  const state = watts === undefined ? undefined : wattsSaid(watts, locale);
  // One thing with one switch is the head of its card, as a chat draws it: opened, it is the whole card.
  const entry = toggle === undefined || switches.length > 1 ? undefined : entries.find(({ id }) => id === toggle.ref.entry);
  if (entry === undefined) {
    const about = isThere
      ? [
          ...(said === undefined ? [] : [said]),
          ...(first.kind === "sensor" ? [translateCore("things.kind.sensor")] : []),
          ...(isOn && level !== undefined && brightness !== undefined ? [valueWords(translateCore, locale, level, brightness)] : []),
          ...several,
        ].join(" · ")
      : translateCore(first.state === "there" ? "things.state.away" : `things.state.${first.state}`);
    return (
      <>
        <ActionRow label={title} help={about} deeds={[]} end={open} {...(state === undefined ? {} : { state })} />
        {/* Several that switch by themselves: each has its switch, under what they are together. */}
        {switches.map(({ view, which = "" }) => (
          <Control
            key={`${view.ref.entry} ${which}`}
            view={view}
            now={controls.now(view.ref)}
            set={async (value) => await controls.set(view.ref, value)}
            label={`${title}: ${controlTitle(translateCore, locale, view)} ${which}`.trim()}
            isOut={!isThere}
            sending={translateCore("things.list.sending")}
          />
        ))}
      </>
    );
  }
  // After how it is: what it draws, and how many they are where several are one.
  const also = [...(state === undefined ? [] : [state]), ...several];
  const rows = cardRows(
    controls,
    entry.views.filter(({ head }) => head !== undefined),
  );
  return (
    <div className="home-card home-card-listed" role="group" aria-labelledby={id}>
      <ThingHead
        id={id}
        entry={entry}
        title={title}
        rows={rows}
        set={controls.set}
        switchName={title}
        showsRoom={false}
        also={also.length === 0 ? undefined : also.join(" · ")}
        onOpen={opens ? onOpen : undefined}
      >
        {open}
      </ThingHead>
    </div>
  );
}

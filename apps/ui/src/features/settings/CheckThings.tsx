import { useId, useRef, useState } from "react";

import {
  bringing,
  HOME_HISTORY_KEEPS,
  HOME_NAME_MAX,
  kindWords,
  leftToSay,
  placeCalled,
  PLUG_HOLDS,
  roomWrong,
  tickedFirst,
  titleOfThing,
  toCheck,
  type HomeHistoryKeep,
  type PlugHolds,
  type ThingNow,
  type ThingsBlinked,
  type ThingsList,
  type ToCheck,
} from "@tavi/contracts";
import { isKindWord } from "@tavi/contracts/thing-words";
import { definedOnly } from "@tavi/contracts/util";

import { translateCore, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { CheckItem } from "../../ui/CheckList.js";
import { Field } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import type { AskThings } from "./use-things.js";

/** Its kind, where that is not all that it is called. */
const kindOf = (thing: ThingNow): string | undefined => (thing.name === undefined ? undefined : translateCore(`things.kind.${thing.kind}`));

/** What waits, on one list: a tick each, and a room for each room that they have where they came from. */
export function CheckThings({
  waiting,
  list,
  askThings,
  onBrought,
  onLater,
}: {
  readonly waiting: readonly ThingNow[];
  readonly list: ThingsList;
  readonly askThings: AskThings;
  readonly onBrought: (list: ThingsList, ids: readonly string[]) => void;
  readonly onLater: () => void;
}) {
  const t = useT();
  const roomsId = useId();
  // What the person ticks and types stays as the list is read again.
  const [ticked, setTicked] = useState(() => tickedFirst(waiting));
  const [rooms, setRooms] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** The rooms were looked over once: what is wrong with one is said at it from then on. */
  const [isLookedOver, setLookedOver] = useState(false);
  const fields = useRef(new Map<string, HTMLInputElement>());
  /** What the last one that was asked to blink answered. */
  const [blink, setBlink] = useState<{ readonly id: string; readonly says: string }>();
  const groups = toCheck(waiting, list);
  const typedOf = ({ key, room }: ToCheck): string => rooms[key] ?? room;
  const wrongOf = (group: ToCheck) => roomWrong(group, ticked, typedOf(group));
  const things = bringing(list, ticked, rooms, kindWords(translateCore));
  const tick = (id: string): void =>
    setTicked((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const bring = async (): Promise<void> => {
    if (busy || things.length === 0) return;
    setLookedOver(true);
    setProblem(undefined);
    const wrong = groups.find((group) => wrongOf(group) !== undefined);
    if (wrong !== undefined) return fields.current.get(wrong.key)?.focus();
    setBusy(true);
    const answer = await askThings<ThingsList>({ action: "change-all", things });
    setBusy(false);
    if (!answer.ok) return setProblem(answer.message);
    onBrought(
      answer.value,
      things.map(({ id }) => id),
    );
  };
  const tickOf = (thing: ThingNow) => (
    <CheckItem
      key={thing.id}
      label={titleOfThing(thing, translateCore)}
      help={kindOf(thing)}
      on={ticked.has(thing.id)}
      onChange={() => tick(thing.id)}
    />
  );
  const showItself = async (id: string): Promise<void> => {
    const answer = await askThings<ThingsBlinked>({ action: "blink", id });
    const says = answer.ok ? translateCore(answer.value.blinks ? "things.list.blinks" : "things.flow.blinkNot") : answer.message;
    setBlink({ id, says });
  };
  const roomOf = (group: ToCheck, name: string) => {
    const { key, things: its } = group;
    const typed = typedOf(group);
    const wrong = isLookedOver ? wrongOf(group) : undefined;
    const isNew = typed.trim() !== "" && placeCalled(list.rooms, typed.trim()) === undefined;
    return its.some(({ id }) => ticked.has(id)) ? (
      <Field
        label={translateCore("things.tick.room")}
        hint={
          !isNew || wrong !== undefined
            ? undefined
            : isKindWord(typed)
              ? translateCore("things.names.isKind", { name: typed.trim() })
              : translateCore("things.tick.roomNew")
        }
        error={wrong === undefined ? undefined : translateCore(wrong)}
      >
        <input
          ref={(field) => void (field === null ? fields.current.delete(key) : fields.current.set(key, field))}
          aria-label={`${translateCore("things.tick.room")}: ${name}`}
          value={typed}
          list={roomsId}
          maxLength={HOME_NAME_MAX}
          autoComplete="off"
          onChange={({ target }) => setRooms((now) => ({ ...now, [key]: target.value }))}
        />
      </Field>
    ) : null;
  };
  const alone = groups.filter(({ area }) => area === undefined);
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void bring();
      }}
    >
      <p>{translateCore("things.tick.about")}</p>
      {groups.map((group) =>
        group.area === undefined ? null : (
          <section key={group.key}>
            <h3>{group.area}</h3>
            <fieldset className="check-list whole">
              <legend className="visually-hidden">{group.area}</legend>
              {group.things.map(tickOf)}
            </fieldset>
            {roomOf(group, group.area)}
          </section>
        ),
      )}
      {alone.length === 0 ? null : (
        <section>
          {alone.length === groups.length ? null : <h3>{translateCore("things.tick.none")}</h3>}
          {alone.map((group) =>
            group.things.map((thing) => {
              const name = titleOfThing(thing, translateCore);
              return (
                <div key={thing.id}>
                  <div className="check-list whole check-one">
                    {tickOf(thing)}
                    {thing.kind === "light" ? (
                      <Button
                        size="sm"
                        aria-label={`${translateCore("things.list.blink")}: ${name}`}
                        onClick={() => void showItself(thing.id)}
                      >
                        {translateCore("things.list.blink")}
                      </Button>
                    ) : null}
                  </div>
                  <p role="status" className="muted">
                    {blink?.id === thing.id ? blink.says : null}
                  </p>
                  {roomOf(group, name)}
                </div>
              );
            }),
          )}
        </section>
      )}
      <datalist id={roomsId}>
        {list.rooms.map(({ name }) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <Failure message={problem} />
      <div className="actions">
        <Button variant="ghost" onClick={onLater}>
          {translateCore("things.flow.later")}
        </Button>
        <Button type="submit" variant="primary" disabled={busy || things.length === 0}>
          {busy ? t("ui.parts.saving") : translateCore("things.tick.bring", { count: things.length })}
        </Button>
      </div>
    </form>
  );
}

/** Of all that was brought at once: what is plugged into each plug, and whether what they use is remembered. */
export function CheckPlugs({
  ids,
  list,
  askThings,
  onSaid,
}: {
  readonly ids: readonly string[];
  readonly list: ThingsList;
  readonly askThings: AskThings;
  readonly onSaid: (list: ThingsList | undefined) => void;
}) {
  const t = useT();
  const { plugs, meters } = leftToSay(list.things, ids);
  const [holds, setHolds] = useState<Readonly<Record<string, PlugHolds>>>({});
  const [remember, setRemember] = useState<HomeHistoryKeep>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const save = async (): Promise<void> => {
    const said = ids.flatMap((id) => {
      const its = definedOnly({ holds: holds[id], remember: meters.some((one) => one.id === id) ? remember : undefined });
      return Object.keys(its).length === 0 ? [] : [{ id, ...its }];
    });
    if (said.length === 0) return onSaid(undefined);
    setBusy(true);
    setProblem(undefined);
    const answer = await askThings<ThingsList>({ action: "change-all", things: said });
    setBusy(false);
    if (answer.ok) onSaid(answer.value);
    else setProblem(answer.message);
  };
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {plugs.length === 0 ? null : <p>{translateCore("things.tick.plugsAbout")}</p>}
      {plugs.map((plug) => {
        const name = titleOfThing(plug, translateCore);
        return (
          <Field key={plug.id} label={plug.room === undefined ? name : `${name} · ${plug.room}`}>
            {(control) => (
              <Select
                {...control}
                value={holds[plug.id] ?? ""}
                onChange={({ target }) =>
                  setHolds(({ [plug.id]: _was, ...now }) => {
                    const said = PLUG_HOLDS.find((one) => one === target.value);
                    return said === undefined ? now : { ...now, [plug.id]: said };
                  })
                }
              >
                <option value="">{translateCore("things.tick.unsaid")}</option>
                {PLUG_HOLDS.map((one) => (
                  <option key={one} value={one}>
                    {translateCore(`things.holds.${one}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        );
      })}
      {meters.length === 0 ? null : (
        <>
          <Field label={translateCore("things.tick.remember")} hint={translateCore("things.flow.rememberAbout")}>
            {(control) => (
              <Select
                {...control}
                value={remember ?? ""}
                onChange={({ target }) => setRemember(HOME_HISTORY_KEEPS.find((one) => one === target.value))}
              >
                <option value="">{translateCore("things.power.no")}</option>
                <option value="year">{translateCore("things.power.year")}</option>
                <option value="month">{translateCore("things.power.month")}</option>
              </Select>
            )}
          </Field>
          {list.wordedBy === undefined ? null : (
            <p className="muted">{translateCore(`things.flow.wordedBy.${list.wordedBy.is}`, { name: list.wordedBy.name })}</p>
          )}
        </>
      )}
      <Failure message={problem} />
      <div className="actions">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? t("ui.parts.saving") : translateCore("things.flow.next")}
        </Button>
      </div>
    </form>
  );
}

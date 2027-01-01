import {
  clockWords,
  controlTitle,
  drawnAs,
  entryTitle,
  headWords,
  isRefused,
  type CapabilityRef,
  type CapabilityValue,
  type ControlNow,
  type ControlView,
  type LookedEntry,
  type ShownDay,
} from "@tavi/contracts";
import { Fragment, useId, type ReactNode } from "react";

import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../Button.js";
import { Switch } from "../Switch.js";
import { Control } from "./Control.js";
import { DayChart } from "./DayChart.js";
import { noteOf, saidOf, whyNotWords } from "./words.js";

/**
 * One thing of a home as a card, the same wherever it is drawn: a head with what it is called, how it is in a few words and
 * its main switch; a row for each of its other controls, with the value in a column of its own; what a press here did, under
 * the control that was pressed; and a foot that says when it was read.
 */

/** One control of the thing, as it was last read. */
export interface CardRow {
  readonly key: string;
  readonly view: ControlView;
  readonly now: ControlNow | undefined;
  /** Its last 24 hours, of a reading whose past is drawn. */
  readonly day?: ShownDay | undefined;
  /** Why they are not drawn, where they could not be read. */
  readonly dayError?: string | undefined;
  /** What a press here did, for as long as that is how it is. */
  readonly did?: string | undefined;
}

/** How the card's reading of the home went. */
export interface CardRead {
  /** When the home last said how things are; undefined before it has. */
  readonly at: number | undefined;
  /** It could not be read since: what stands in the card is how things were. */
  readonly isUnread: boolean;
  readonly again: () => void;
}

/**
 * How a control is with what was chosen standing for its value, where something was: the owner's words for the value in
 * force stay with that value, under the control, and are not said of what was chosen.
 */
function chosenNow(now: ControlNow | undefined): ControlNow | undefined {
  if (now?.wanted === undefined) return now;
  const { said: _inForce, ...rest } = now;
  return { ...rest, value: now.wanted };
}

interface Line {
  readonly words: string;
  readonly isWrong?: boolean;
}

/** The head: what it is called and where, how it is in a few words, its main switch, and what is said of that switch under them. */
function Head({
  id,
  title,
  room,
  state,
  lines = [],
  status,
  isTelling = false,
  linesId,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly room: string | undefined;
  readonly state: string | undefined;
  readonly lines?: readonly Line[];
  /** What became of the last press at its switch, heard as it comes. */
  readonly status?: string | undefined;
  /** A press at its switch is on its way: the switch shows what was chosen, dimmed. */
  readonly isTelling?: boolean;
  readonly linesId?: string;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <div className={isTelling ? "home-card-head home-card-telling" : "home-card-head"}>
        <p className="home-card-name" id={id}>
          {title}
          {room === undefined ? null : <span className="home-card-room"> · {room}</span>}
        </p>
        {/* Together at the far end, and together on a line of their own where the name leaves them no room. */}
        <span className="home-card-how">
          {state === undefined ? null : <span className="home-card-state">{state}</span>}
          {children}
        </span>
      </div>
      {linesId === undefined ? null : (
        <div className="home-card-lines" id={linesId}>
          {lines.map(({ words, isWrong = false }) => (
            <p key={words} className={isWrong ? "home-card-line home-card-wrong" : "home-card-line"} role={isWrong ? "alert" : undefined}>
              {words}
            </p>
          ))}
          {/* Always there, so that what appears in it is heard. */}
          <p className="home-card-line" role="status">
            {status}
          </p>
        </div>
      )}
    </>
  );
}

/** A head whose thing has a main switch that whoever looks may press. */
function SwitchedHead({
  row,
  name,
  note,
  isOut,
  set,
  ...head
}: {
  readonly id: string;
  readonly title: string;
  readonly room: string | undefined;
  readonly state: string | undefined;
  readonly row: CardRow;
  /** What the switch is called, with whose it is. */
  readonly name: string;
  /** What is said of what was chosen, where the device has not made it so. */
  readonly note: string | undefined;
  readonly isOut: boolean;
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
}) {
  const linesId = useId();
  const { view, now, did } = row;
  const setting = useSetting(chosenNow(now)?.value === true, async (value) => await set(view.ref, value));
  // One that may be pressed one way alone stands still while the next press would be the other.
  const isHeld = isRefused(view, !setting.value);
  const said = note ?? (isHeld ? whyNotWords(view) : undefined);
  return (
    <Head
      {...head}
      linesId={linesId}
      lines={[
        ...(said === undefined ? [] : [{ words: said }]),
        ...(setting.error === undefined || setting.error === "" ? [] : [{ words: setting.error, isWrong: true }]),
      ]}
      status={setting.saving ? translateCore("things.list.sending") : setting.error === undefined ? did : undefined}
      isTelling={setting.saving}
    >
      <Switch
        on={setting.value}
        label={name}
        describedBy={linesId}
        disabled={isOut || isHeld}
        onToggle={() => setting.set(!setting.value)}
      />
    </Head>
  );
}

export function ThingCard({
  entry,
  rows,
  set,
  read,
  timeZone,
  way,
}: {
  readonly entry: LookedEntry;
  readonly rows: readonly CardRow[];
  /** Sets one as a person does at a control, and says what is wrong where it was not done. */
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
  readonly read: CardRead;
  /** The zone that the home's times are written in. */
  readonly timeZone: string | undefined;
  /** The way on to all of the home, at the end of the foot. */
  readonly way?: ReactNode;
}) {
  const locale = useLocale();
  const id = useId();
  const title = entry.label ?? entryTitle(translateCore, entry) ?? entry.id;
  const out = rows.find(({ now }) => now?.state !== undefined)?.now;
  const isOut = out?.state !== undefined && out.state !== "there";
  /**
   * Of a setting that was chosen and that its device has not said is in force: what is in force and what was chosen, in
   * the owner's one sentence, with why it is not set here, which the control would have said.
   */
  const chosenOf = (view: ControlView, now: ControlNow | undefined): string | undefined => {
    if (now?.wanted === undefined) return undefined;
    return [noteOf({ view, now }, locale), whyNotWords(view)].filter((words) => words !== undefined).join(" ");
  };
  const labelOf = ({ key, view }: CardRow): string => {
    // Several of one name, as the outlets of a strip, each say which of them it is.
    const alike = rows.filter((one) => one.view.ref.name === view.ref.name && one.view.ref.sort === view.ref.sort);
    const which = alike.length < 2 ? "" : (view.ref.part ?? String(alike.findIndex((one) => one.key === key) + 1));
    return `${view.label ?? controlTitle(translateCore, locale, view)} ${which}`.trim();
  };

  /** A control's last day, or why it is not drawn, where the answer told of its past. */
  const dayOf = (row: CardRow): ReactNode => (
    <>
      {row.day === undefined ? null : <DayChart day={row.day} view={row.view} label={`${title}: ${labelOf(row)}`} timeZone={timeZone} />}
      {row.dayError === undefined ? null : (
        <p className="day-unread meta-base">{translateCore("control.day.unread", { why: row.dayError })}</p>
      )}
    </>
  );

  // Its main switch stands in the head, and how it is in words beside it. One that is not told of is a row like any other.
  const lead = rows.find(({ view, now }) => view.head === "switch" && drawnAs(view, now) !== "untold");
  const isPressed = lead !== undefined && drawnAs(lead.view, lead.now) === "toggle";
  const whyNot = lead === undefined ? undefined : whyNotWords(lead.view);
  const amount = rows.find(({ view, now }) => view.head === "amount" && now?.untold === undefined && now?.wanted === undefined);
  const stateOf = (): string | undefined => {
    if (isOut) return out.reach ?? translateCore(`things.reach.${out.state ?? "unknown"}`);
    // What was chosen stands in the switch, and the line under the head says what is in force.
    if (lead === undefined || lead.now?.wanted !== undefined) return undefined;
    const said = saidOf(lead, locale);
    if (said === undefined) return undefined;
    const much = lead.now?.value === true && amount !== undefined ? saidOf(amount, locale) : undefined;
    return [headWords(locale, said), ...(much === undefined ? [] : [much])].join(" · ");
  };
  const head = { id, title, room: entry.name === undefined ? undefined : entry.room, state: stateOf() };
  const body = rows.filter((row) => row !== lead);

  // One out of reach was last heard when the newest of what it said was.
  const ages = rows.flatMap(({ now }) => (now?.ageMs === undefined ? [] : [now.ageMs]));
  const heardAt = read.at === undefined || ages.length === 0 ? undefined : read.at - Math.min(...ages);
  const when = read.isUnread ? (
    <>
      {translateCore("control.card.unread")} ·{" "}
      <Button variant="link" onClick={read.again}>
        {translateCore("control.card.again")}
      </Button>
    </>
  ) : isOut ? (
    heardAt === undefined ? (
      translateCore("control.card.lastKnownAlone")
    ) : (
      translateCore("control.card.lastKnown", { time: clockWords(timeZone, heardAt) })
    )
  ) : read.at === undefined ? null : (
    translateCore("control.card.now", { time: clockWords(timeZone, read.at) })
  );

  const classes = ["home-card", ...(isOut ? ["home-card-out"] : []), ...(read.isUnread ? ["home-card-unread"] : [])].join(" ");
  return (
    <div className={classes} role="group" aria-labelledby={id}>
      {lead !== undefined && isPressed ? (
        <SwitchedHead
          {...head}
          row={lead}
          name={`${title}: ${labelOf(lead)}`}
          note={chosenOf(lead.view, lead.now)}
          isOut={isOut}
          set={set}
        />
      ) : lead !== undefined ? (
        // Not theirs to press: how it is stands in words, with who may.
        <Head {...head} linesId={`${id}-lines`} lines={whyNot === undefined ? [] : [{ words: whyNot }]} />
      ) : (
        <Head {...head} />
      )}
      {body.length === 0 && lead?.day === undefined && lead?.dayError === undefined ? null : (
        <div className="home-card-rows">
          {/* The main switch stands in the head; its last day, where the answer told of it, is the first thing under it. */}
          {lead === undefined ? null : dayOf(lead)}
          {body.map((row) => {
            const { key, view, now, did } = row;
            const label = labelOf(row);
            return (
              <Fragment key={key}>
                <Control
                  view={view}
                  // What was chosen stands in the control, as on every other page: the home has it, whatever the device made of it.
                  now={chosenNow(now)}
                  help={chosenOf(view, now)}
                  did={did}
                  set={async (value) => await set(view.ref, value)}
                  label={label}
                  name={`${title}: ${label}`}
                  isOut={isOut}
                  sending={translateCore("things.list.sending")}
                />
                {dayOf(row)}
              </Fragment>
            );
          })}
        </div>
      )}
      <p className="home-card-foot">
        <span>{when}</span>
        {way}
      </p>
    </div>
  );
}

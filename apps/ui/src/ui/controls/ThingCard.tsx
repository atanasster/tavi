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
import type { Locale } from "@tavi/contracts/i18n";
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
  /** They were asked for and are not answered yet: how it is now is not held back for them. */
  readonly isDayOut?: boolean | undefined;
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
  /** It stands under words that were said before something else was asked: it says that it is the later of the two. */
  readonly isLater?: boolean;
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
  end,
  onOpen,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** Opens all of it, where the head is a row of a list: a press of its name does, as of a device's row there. */
  readonly onOpen?: (() => void) | undefined;
  readonly room: string | undefined;
  readonly state: string | undefined;
  readonly lines?: readonly Line[];
  /** What became of the last press at its switch, heard as it comes. */
  readonly status?: string | undefined;
  /** A press at its switch is on its way: the switch shows what was chosen, dimmed. */
  readonly isTelling?: boolean;
  readonly linesId?: string;
  /** What stands last in it, after the switch. */
  readonly end?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <>
      <div className={isTelling ? "home-card-head home-card-telling" : "home-card-head"}>
        <p className="home-card-name" id={id}>
          {title}
          {/* A long name's line may end before the dot and never in it: what follows the dot is no place to break. */}
          {room === undefined ? null : (
            <span className="home-card-room">
              {" "}
              ·{NO_BREAK}
              {room}
            </span>
          )}
          {onOpen === undefined ? null : (
            // Over the name, for a pointer alone: the control is the button at the row's end, which says what it opens.
            // To a screen reader this one would be a second button, called as the row's switch is, so the name stays
            // words and this is kept from it. It takes no focus either, which a window that closes gives back to where
            // it was.
            <Button
              variant="link"
              className="home-card-open"
              tabIndex={-1}
              aria-hidden="true"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onOpen}
            />
          )}
        </p>
        {/* Together at the far end, on the name's line however long the name is. */}
        <span className="home-card-how">
          {state === undefined ? null : <span className="home-card-state">{state}</span>}
          {children}
          {end}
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
  readonly end?: ReactNode;
  readonly onOpen?: (() => void) | undefined;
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
  const setting = useSetting(chosenNow(now)?.value === true, async (value) => await set(view.ref, value), { toldBySave: true });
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
        // That it does not answer is said in the head's words, which are tied to nothing: the switch says it too.
        hint={isOut ? head.state : undefined}
        disabled={isOut || isHeld}
        onToggle={() => setting.set(!setting.value)}
      />
    </Head>
  );
}

/** What an entry is called on its card. */
/** A space that no line ends at. */
const NO_BREAK = "\u00a0";

const titleOf = (entry: LookedEntry): string => entry.label ?? entryTitle(translateCore, entry) ?? entry.id;

/** What one of a card's controls is called: several of one name, as the outlets of a strip, each say which of them it is. */
function labelOf(rows: readonly CardRow[], { key, view }: CardRow, locale: Locale): string {
  const alike = rows.filter((one) => one.view.ref.name === view.ref.name && one.view.ref.sort === view.ref.sort);
  const which = alike.length < 2 ? "" : (view.ref.part ?? String(alike.findIndex((one) => one.key === key) + 1));
  return `${view.label ?? controlTitle(translateCore, locale, view)} ${which}`.trim();
}

/** How a thing does not answer, and the owner's words for that where it gave them. */
interface Out {
  readonly state: Exclude<NonNullable<ControlNow["state"]>, "there">;
  readonly reach?: string | undefined;
}

/** That a thing does not answer, from the control of it that says whether it does. */
const outOf = (rows: readonly CardRow[]): Out | undefined => {
  const told = rows.find(({ now }) => now?.state !== undefined)?.now;
  return told?.state === undefined || told.state === "there" ? undefined : { state: told.state, reach: told.reach };
};

/** Its main switch, which stands in the head. One that is not told of is a row like any other. */
const leadOf = (rows: readonly CardRow[]): CardRow | undefined =>
  rows.find(({ view, now }) => view.head === "switch" && drawnAs(view, now) !== "untold");

/**
 * Of a setting that was chosen and that its device has not said is in force: what is in force and what was chosen, in
 * the owner's one sentence, with why it is not set here, which the control would have said.
 */
const chosenOf = (view: ControlView, now: ControlNow | undefined, locale: Locale): string | undefined => {
  if (now?.wanted === undefined) return undefined;
  return [noteOf({ view, now }, locale), whyNotWords(view)].filter((words) => words !== undefined).join(" ");
};

/**
 * The head of a thing's card: what it is called, how it is in a few words, and its main switch with what a press at it
 * came to. A card begins with it, and a list of things draws each of them as this alone, so that a thing is one picture
 * wherever it stands.
 */
export function ThingHead({
  id,
  entry,
  title = titleOf(entry),
  rows,
  set,
  switchName,
  showsRoom = true,
  also,
  onOpen,
  children,
}: {
  /** Opens all of it from a list, at a press of its name. */
  readonly onOpen?: (() => void) | undefined;
  /** The id of its name, which names whatever holds it. */
  readonly id: string;
  readonly entry: LookedEntry;
  /** What it is called here, where that is not what the home calls its entry: a list calls a thing as its line does. */
  readonly title?: string | undefined;
  /** Those of its controls that a head says: its main switch and how much it is on, and any that says whether it answers. */
  readonly rows: readonly CardRow[];
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
  /** What its switch is called where that is not the card's name for it: a list calls each switch by its thing. */
  readonly switchName?: string;
  /** Not where its room is said over it, as over the things of one room. */
  readonly showsRoom?: boolean;
  /** What else is said of how it is, after the state's words: what it draws now. */
  readonly also?: string | undefined;
  /** What stands last in the head, after the switch: a list's way to all else of the thing. */
  readonly children?: ReactNode;
}) {
  const locale = useLocale();
  const out = outOf(rows);
  const lead = leadOf(rows);
  const isPressed = lead !== undefined && drawnAs(lead.view, lead.now) === "toggle";
  const whyNot = lead === undefined ? undefined : whyNotWords(lead.view);
  const amount = rows.find(({ view, now }) => view.head === "amount" && now?.untold === undefined && now?.wanted === undefined);
  const stateOf = (): string | undefined => {
    if (out !== undefined) return out.reach ?? translateCore(`things.reach.${out.state}`);
    // What was chosen stands in the switch, and the line under the head says what is in force. One that was read and that
    // nobody has said is not off: the head says that it is not known, in the owner's words where it gave them.
    const unsaid = lead?.now === undefined ? undefined : (lead.now.said ?? translateCore("control.unknown"));
    const said = lead === undefined || lead.now?.wanted !== undefined ? undefined : (saidOf(lead, locale) ?? unsaid);
    const much = said !== undefined && lead?.now?.value === true && amount !== undefined ? saidOf(amount, locale) : undefined;
    const words = [...(said === undefined ? [] : [headWords(locale, said)]), ...[much, also].filter((one) => one !== undefined)];
    return words.length === 0 ? undefined : words.join(" · ");
  };
  const head = { id, title, room: showsRoom && entry.name !== undefined ? entry.room : undefined, state: stateOf(), end: children, onOpen };
  if (lead !== undefined && isPressed)
    return (
      <SwitchedHead
        {...head}
        row={lead}
        name={switchName ?? `${title}: ${labelOf(rows, lead, locale)}`}
        note={chosenOf(lead.view, lead.now, locale)}
        isOut={out !== undefined}
        set={set}
      />
    );
  // Not theirs to press: how it is stands in words, with who may.
  if (lead !== undefined) return <Head {...head} linesId={`${id}-lines`} lines={whyNot === undefined ? [] : [{ words: whyNot }]} />;
  return <Head {...head} />;
}

export function ThingCard({
  entry,
  title = titleOf(entry),
  rows,
  set,
  read,
  timeZone,
  way,
}: {
  readonly entry: LookedEntry;
  /** What it is called here, where that is not what the home calls its entry. */
  readonly title?: string | undefined;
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
  const out = outOf(rows);
  const isOut = out !== undefined;

  /** A control's last day, or why it is not drawn, where the answer told of its past. */
  const dayOf = (row: CardRow): ReactNode => (
    <>
      {row.day === undefined ? null : row.day.steps.every((step) => step === null) ? (
        // Remembered, and nothing of it kept, as of one added a moment ago or one that was away all day: said, or the
        // answer's "its last day is drawn" would stand over no chart.
        <p className="day-unread meta-base">{translateCore("control.day.none")}</p>
      ) : (
        <DayChart day={row.day} view={row.view} label={`${title}: ${labelOf(rows, row, locale)}`} timeZone={timeZone} />
      )}
      {row.dayError === undefined ? null : (
        <p className="day-unread meta-base">{translateCore("control.day.unread", { why: row.dayError })}</p>
      )}
      {row.isDayOut === true ? <p className="day-unread meta-base">{translateCore("control.day.reading")}</p> : null}
    </>
  );

  const lead = leadOf(rows);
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
    translateCore(read.isLater === true ? "control.card.nowLater" : "control.card.now", { time: clockWords(timeZone, read.at) })
  );

  const classes = ["home-card", ...(isOut ? ["home-card-out"] : []), ...(read.isUnread ? ["home-card-unread"] : [])].join(" ");
  return (
    <div className={classes} role="group" aria-labelledby={id}>
      <ThingHead id={id} entry={entry} title={title} rows={rows} set={set} />
      {body.length === 0 && lead?.day === undefined && lead?.dayError === undefined && lead?.isDayOut !== true ? null : (
        <div className="home-card-rows">
          {/* The main switch stands in the head; its last day, where the answer told of it, is the first thing under it. */}
          {lead === undefined ? null : dayOf(lead)}
          {body.map((row) => {
            const { key, view, now, did } = row;
            const label = labelOf(rows, row, locale);
            return (
              <Fragment key={key}>
                <Control
                  view={view}
                  // What was chosen stands in the control, as on every other page: the home has it, whatever the device made of it.
                  now={chosenNow(now)}
                  help={chosenOf(view, now, locale)}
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

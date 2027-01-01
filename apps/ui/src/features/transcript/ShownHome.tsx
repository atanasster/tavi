import {
  controlTitle,
  entryTitle,
  refKey,
  type ControlNow,
  type ControlView,
  type LookedEntry,
  type Shown,
  type ShownDay,
} from "@tavi/contracts";
import { Fragment, useContext, useEffect, useId, useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import { useInView } from "../../hooks/use-in-view.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { Control } from "../../ui/controls/Control.js";
import { DayChart } from "../../ui/controls/DayChart.js";
import { noteOf, whyNotWords } from "../../ui/controls/words.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath } from "../shell/route.js";
import { useTimeZone } from "../shell/Workspace.js";
import { HomeShownContext, MakeHomeShownContext, OpenHomePageContext } from "./home-shown-context.js";
import { createHomeShown, type HomeShown } from "./home-shown.js";

/**
 * What an answer was about of the home, under it: each thing with the controls that the answer read or changed, as they are
 * now and not as they were then, and set from here as from the home's own page. Under a reading whose past the answer told
 * of is its last day, where the home remembers it. It follows the home only while it is looked
 * at, and everything on the page that does is read together.
 */

/**
 * How a control is with what was chosen standing for its value, where something was: the owner's words for the value in
 * force stay with that value, under the control, and are not said of what was chosen.
 */
function chosenNow(now: ControlNow | undefined): ControlNow | undefined {
  if (now?.wanted === undefined) return now;
  const { said: _inForce, ...rest } = now;
  return { ...rest, value: now.wanted };
}

interface Row {
  readonly key: string;
  readonly view: ControlView;
  readonly now: ControlNow | undefined;
  /** Its last 24 hours, of one whose past the answer told of. */
  readonly day: ShownDay | undefined;
  /** Why they are not drawn, where they could not be read. */
  readonly dayError: string | undefined;
}

interface ShownHomeProps {
  readonly shows: readonly Shown[];
  readonly more?: boolean | undefined;
}

export function ShownHome(props: ShownHomeProps) {
  const home = useContext(HomeShownContext);
  const makeHome = useContext(MakeHomeShownContext);
  // Before the page is painted, so that the first card does not go and come back while the reader is made.
  useLayoutEffect(() => {
    if (home === undefined) makeHome?.(createHomeShown);
  }, [home, makeHome]);
  // The card itself comes with its reader: it follows its own frame from the moment that it is drawn.
  return home === undefined ? null : <HomeCard {...props} home={home} />;
}

function HomeCard({ shows, more = false, home }: ShownHomeProps & { readonly home: HomeShown }) {
  const openHomePage = useContext(OpenHomePageContext);
  const [inView, frame] = useInView<HTMLElement>();
  const asked = shows.map(({ ref, day }) => `${refKey(ref)}${day === true ? "\tday" : ""}`).join("\n");
  // The same references are the same to follow, however often a running turn hands them over anew: `asked` says what
  // `shows` holds.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const followed = useMemo(() => shows, [asked]);
  useEffect(() => (inView ? home.watch(followed) : undefined), [home, inView, followed]);
  const { seen, error, dayError } = useSyncExternalStore(home.subscribe, home.now);

  const things: { readonly entry: LookedEntry; readonly rows: Row[] }[] = [];
  let gone = 0;
  let unread = 0;
  for (const { ref, day: hasDay } of followed) {
    const key = refKey(ref);
    const one = seen.get(key);
    if (one === undefined) {
      unread += 1;
      continue;
    }
    const { entry, view, now, day } = one;
    // Somebody who has no such thing is told the same as of one that was taken out of the home.
    if (entry === undefined || view === undefined || now?.untold === "gone") {
      gone += 1;
      continue;
    }
    const thing = things.find((it) => it.entry.id === entry.id) ?? { entry, rows: [] };
    if (thing.rows.length === 0) things.push(thing);
    const told = hasDay === true ? day : undefined;
    thing.rows.push({ key, view, now, day: told, dayError: hasDay === true && told === undefined ? dayError : undefined });
  }
  return (
    // Many of these stand in one chat, all called the same: each is a group, and none a region of the page to jump to.
    <section className="shown-home" ref={frame} role="group" aria-label={translateCore("control.shown.label")}>
      {error !== undefined ? (
        // What stands under it is how things were when the home last answered.
        <p className="meta-base">{translateCore("control.shown.unread", { why: error })}</p>
      ) : things.length > 0 ? (
        <p className="meta-base">{translateCore("control.shown.now")}</p>
      ) : unread > 0 ? (
        <p className="meta-base">{translateCore("control.shown.reading")}</p>
      ) : null}
      {things.length === 0 ? null : (
        <div className="shown-home-things">
          {things.map(({ entry, rows }) => (
            <ShownThing key={entry.id} entry={entry} rows={rows} home={home} />
          ))}
        </div>
      )}
      {gone === 0 ? null : <p className="meta-base">{translateCore("control.shown.gone", { count: gone })}</p>}
      {more ? (
        <p>
          <AppLink className="shown-home-more" href={settingsPath("hardware")} onFollow={openHomePage}>
            {translateCore("control.shown.more")}
          </AppLink>
        </p>
      ) : null}
    </section>
  );
}

/** One thing, a room's lights as one, or a device: what it is called, whether it answers, and its controls. */
function ShownThing({ entry, rows, home }: { readonly entry: LookedEntry; readonly rows: readonly Row[]; readonly home: HomeShown }) {
  const locale = useLocale();
  const timeZone = useTimeZone();
  const id = useId();
  const title = entry.label ?? entryTitle(translateCore, entry) ?? entry.id;
  /**
   * Of a setting that was chosen and that its device has not said is in force: what is in force and what was chosen, in
   * the owner's one sentence, with why it is not set here, which the control would have said.
   */
  const chosenOf = (view: ControlView, now: ControlNow | undefined): string | undefined => {
    if (now?.wanted === undefined) return undefined;
    return [noteOf({ view, now }, locale), whyNotWords(view)].filter((words) => words !== undefined).join(" ");
  };
  const out = rows.find(({ now }) => now?.state !== undefined)?.now;
  const state = out?.state;
  const isOut = state !== undefined && state !== "there";
  return (
    <div className="shown-home-thing" role="group" aria-labelledby={id}>
      <p className="shown-home-title" id={id}>
        {title}
        {entry.name === undefined || entry.room === undefined ? null : <span className="meta-base"> · {entry.room}</span>}
      </p>
      {isOut ? <p className="meta-base">{out?.reach ?? translateCore(`things.state.${state}`)}</p> : null}
      <div className="setting-rows">
        {rows.map(({ key, view, now, day, dayError }) => {
          // Several of one name, as the outlets of a strip, each say which of them it is.
          const alike = rows.filter((one) => one.view.ref.name === view.ref.name && one.view.ref.sort === view.ref.sort);
          const which = alike.length < 2 ? "" : (view.ref.part ?? String(alike.findIndex((one) => one.key === key) + 1));
          const label = `${view.label ?? controlTitle(translateCore, locale, view)} ${which}`.trim();
          return (
            <Fragment key={key}>
              <Control
                view={view}
                // What was chosen stands in the control, as on every other page: the home has it, whatever the device made of it.
                now={chosenNow(now)}
                help={chosenOf(view, now)}
                set={async (value) => await home.set(view.ref, value)}
                label={label}
                name={`${title}: ${label}`}
                isOut={isOut}
                sending={translateCore("things.list.sending")}
              />
              {day === undefined ? null : <DayChart day={day} view={view} label={`${title}: ${label}`} timeZone={timeZone} />}
              {dayError === undefined ? null : (
                <p className="day-unread meta-base">{translateCore("control.day.unread", { why: dayError })}</p>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

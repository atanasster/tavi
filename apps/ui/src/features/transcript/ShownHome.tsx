import { controlTitle, entryTitle, refKey, type ControlNow, type ControlView, type LookedEntry, type Shown } from "@tavi/contracts";
import { useContext, useEffect, useId, useMemo, useSyncExternalStore } from "react";

import { useInView } from "../../hooks/use-in-view.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { Control } from "../../ui/controls/Control.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath } from "../shell/route.js";
import { HomeShownContext, OpenHomePageContext, type HomeShown, type HomeShownNow } from "./home-shown.js";

/**
 * What an answer was about of the home, under it: each thing with the controls that the answer read or changed, as they are
 * now and not as they were then, and set from here as from the home's own page. It follows the home only while it is looked
 * at, and everything on the page that does is read together.
 */

const NOTHING: HomeShownNow = { seen: new Map() };
const nothing = (): HomeShownNow => NOTHING;
const never = (): (() => void) => () => undefined;

interface Row {
  readonly key: string;
  readonly view: ControlView;
  readonly now: ControlNow | undefined;
}

export function ShownHome({ shows, more = false }: { readonly shows: readonly Shown[]; readonly more?: boolean | undefined }) {
  const home = useContext(HomeShownContext);
  const openHomePage = useContext(OpenHomePageContext);
  const [inView, frame] = useInView<HTMLElement>();
  const asked = shows.map(({ ref }) => refKey(ref)).join("\n");
  // The same references are the same to follow, however often a running turn hands them over anew: `asked` says what
  // `shows` holds.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const refs = useMemo(() => shows.map(({ ref }) => ref), [asked]);
  useEffect(() => (home === undefined || !inView ? undefined : home.watch(refs)), [home, inView, refs]);
  const { seen, error } = useSyncExternalStore(home?.subscribe ?? never, home?.now ?? nothing);
  if (home === undefined) return null;

  const things: { readonly entry: LookedEntry; readonly rows: Row[] }[] = [];
  let gone = 0;
  let unread = 0;
  for (const ref of refs) {
    const key = refKey(ref);
    const one = seen.get(key);
    if (one === undefined) {
      unread += 1;
      continue;
    }
    const { entry, view, now } = one;
    // Somebody who has no such thing is told the same as of one that was taken out of the home.
    if (entry === undefined || view === undefined || now?.untold === "gone") {
      gone += 1;
      continue;
    }
    const thing = things.find((it) => it.entry.id === entry.id) ?? { entry, rows: [] };
    if (thing.rows.length === 0) things.push(thing);
    thing.rows.push({ key, view, now });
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
  const id = useId();
  const title = entryTitle(translateCore, entry) ?? entry.id;
  const state = rows.find(({ now }) => now?.state !== undefined)?.now?.state;
  const isOut = state !== undefined && state !== "there";
  return (
    <div className="shown-home-thing" role="group" aria-labelledby={id}>
      <p className="shown-home-title" id={id}>
        {title}
        {entry.name === undefined || entry.room === undefined ? null : <span className="meta-base"> · {entry.room}</span>}
      </p>
      {isOut ? <p className="meta-base">{translateCore(`things.state.${state}`)}</p> : null}
      <div className="setting-rows">
        {rows.map(({ key, view, now }) => {
          // Several of one name, as the outlets of a strip, each say which of them it is.
          const alike = rows.filter((one) => one.view.ref.name === view.ref.name && one.view.ref.sort === view.ref.sort);
          const which = alike.length < 2 ? "" : (view.ref.part ?? String(alike.findIndex((one) => one.key === key) + 1));
          const label = `${controlTitle(translateCore, locale, view)} ${which}`.trim();
          return (
            <Control
              key={key}
              view={view}
              now={now}
              set={async (value) => await home.set(view.ref, value)}
              label={label}
              name={`${title}: ${label}`}
              isOut={isOut}
              sending={translateCore("things.list.sending")}
            />
          );
        })}
      </div>
    </div>
  );
}

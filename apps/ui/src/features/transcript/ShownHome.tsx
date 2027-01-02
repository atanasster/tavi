import { hasNoSuch, refKey, type LookedEntry, type Shown } from "@tavi/contracts";
import { useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import { useInView } from "../../hooks/use-in-view.js";
import { translateCore } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { ThingCard, type CardRow } from "../../ui/controls/ThingCard.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath } from "../shell/route.js";
import { useTimeZone } from "../shell/Workspace.js";
import { EarlierTurnContext, HomeShownContext, MakeHomeShownContext, OpenHomePageContext } from "./home-shown-context.js";
import { createHomeShown, type HomeShown } from "./home-shown.js";

/**
 * What an answer was about of the home, over its words: each thing a card with the controls that the answer read or changed,
 * as they are now and not as they were then, and set from here as from the home's own page. Under a reading whose past the
 * answer told of is its last day, where the home remembers it. It follows the home only while it is looked at, and
 * everything on the page that does is read together.
 */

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
  const isLater = useContext(EarlierTurnContext);
  const timeZone = useTimeZone();
  const [inView, frame] = useInView<HTMLElement>();
  const asked = shows.map(({ ref, day }) => `${refKey(ref)}${day === true ? "\tday" : ""}`).join("\n");
  // The same references are the same to follow, however often a running turn hands them over anew: `asked` says what
  // `shows` holds.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const followed = useMemo(() => shows, [asked]);
  useEffect(() => (inView ? home.watch(followed) : undefined), [home, inView, followed]);
  const { seen, at, did, error, dayError, dayOut, zone } = useSyncExternalStore(home.subscribe, home.now);

  const things: { readonly entry: LookedEntry; readonly rows: CardRow[] }[] = [];
  // Things, not controls: a lamp that was taken out is one, however many of its controls were shown.
  const out = new Set<string>();
  let unread = 0;
  for (const { ref, day: hasDay } of followed) {
    const key = refKey(ref);
    const one = seen.get(key);
    if (one === undefined) {
      unread += 1;
      continue;
    }
    const { entry, view, now, day } = one;
    // Somebody who has no such thing is told the same as of one that was taken out of the home, and so is one whose thing
    // has this control no more.
    if (entry === undefined || view === undefined || hasNoSuch(now)) {
      out.add(ref.entry);
      continue;
    }
    const thing = things.find((it) => it.entry.id === entry.id) ?? { entry, rows: [] };
    if (thing.rows.length === 0) things.push(thing);
    const told = hasDay === true ? day : undefined;
    const isDayOut = hasDay === true && told === undefined && dayOut?.has(key) === true;
    thing.rows.push({
      key,
      view,
      now,
      day: told,
      // Why a reading before this one failed is not said of a day that is asked for the first time.
      dayError: hasDay === true && told === undefined && !isDayOut ? dayError : undefined,
      isDayOut,
      did: did.get(key),
    });
  }
  const read = { at, isUnread: error !== undefined, again: home.again, isLater };
  const way = (
    <AppLink className="home-card-way" href={settingsPath("hardware")} onFollow={openHomePage}>
      {translateCore("control.card.all")}
    </AppLink>
  );
  // One of whose controls a card still stands is in the home: only what has no card is gone from it.
  const gone = [...out].filter((id) => !things.some(({ entry }) => entry.id === id)).length;
  return (
    // Many of these stand in one chat, all called the same: each is a group, and none a region of the page to jump to.
    // What a press here changes is the reader's own doing, which moves no chat that follows its end (`data-set-here`).
    <section className="shown-home" ref={frame} role="group" aria-label={translateCore("control.shown.label")} data-set-here="">
      {things.length > 0 ? (
        <div className="shown-home-things">
          {things.map(({ entry, rows }) => (
            <ThingCard key={entry.id} entry={entry} rows={rows} set={home.set} read={read} timeZone={zone ?? timeZone} way={way} />
          ))}
        </div>
      ) : unread === 0 ? null : error === undefined ? (
        <p className="shown-home-foot">{translateCore("control.shown.reading")}</p>
      ) : (
        // Nothing of it was ever read: there is no card to keep.
        <p className="shown-home-foot">
          {translateCore("control.card.unread")} ·{" "}
          <Button variant="link" onClick={home.again}>
            {translateCore("control.card.again")}
          </Button>
        </p>
      )}
      {gone === 0 ? null : <p className="shown-home-foot">{translateCore("control.shown.gone", { count: gone })}</p>}
      {more ? (
        <p className="shown-home-foot">
          {translateCore("control.shown.more")} · {way}
        </p>
      ) : null}
    </section>
  );
}

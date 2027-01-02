import { entriesOfLine, refKey, titleOfThing, type ControlView, type ThingLine } from "@tavi/contracts";

import { translateCore } from "../../lib/i18n.js";
import { ThingCard, type CardRow } from "../../ui/controls/ThingCard.js";
import type { HomeControls } from "./use-home-controls.js";

/** Controls of the home as a card's rows, each as it is now and with what a press here did. */
export const cardRows = (controls: HomeControls, views: readonly ControlView[]): readonly CardRow[] =>
  views.map((view) => ({ key: refKey(view.ref), view, now: controls.now(view.ref), did: controls.did(view.ref) }));

/**
 * The cards of one line of the list. One that is set to nothing, as a sensor, has none: all there is to it is what the
 * home keeps of it. Neither has any while the home has not been looked at.
 */
function cardsOf(line: ThingLine, controls: HomeControls) {
  const entries = entriesOfLine(
    controls.entries,
    line.all.map(({ id }) => id),
  );
  const name = titleOfThing(line.first, translateCore);
  return (
    entries
      // What a thing only says, as what it draws, stands with what the home keeps of it, under the card.
      .map((entry, index) => ({
        entry,
        title: entries.length > 1 ? `${name} ${String(index + 1)}` : name,
        rows: cardRows(
          controls,
          entry.views.filter(({ ref }) => ref.sort === "set"),
        ),
      }))
      .filter(({ rows }) => rows.length > 0)
  );
}

/** Whether a line of the list is drawn as a card, whose head says its name. */
export const hasCards = (line: ThingLine, controls: HomeControls): boolean => cardsOf(line, controls).length > 0;

/**
 * One thing of the list as the card that a chat draws of it: its head with the main switch, a row for each of what else it
 * is set to, and when it was read. Several that the home has no one entry for have each their own. A card is called as
 * the list calls its line, and several of one line say which of them each is, as their switches do in the list.
 */
export function ThingCards({ line, controls }: { readonly line: ThingLine; readonly controls: HomeControls }) {
  const cards = cardsOf(line, controls);
  if (cards.length === 0) return null;
  return (
    <div className="thing-cards">
      {cards.map(({ entry, title, rows }) => (
        <ThingCard
          key={entry.id}
          entry={entry}
          title={title}
          rows={rows}
          set={controls.set}
          read={controls.read}
          timeZone={controls.zone}
        />
      ))}
    </div>
  );
}

import { useEffect, useMemo } from "react";

import { EarlierTurnContext, HomeShownContext } from "../features/transcript/home-shown-context.js";
import { createHomeShown } from "../features/transcript/home-shown.js";
import { ShownHome } from "../features/transcript/ShownHome.js";
import { madeUpRequest, type MadeUpHome, type MadeUpSection } from "./made-up-home.js";

/**
 * Every way that a card of the home can stand, one under another, over a home that nobody lives in: what a change to how
 * a card looks is measured by. Each is drawn by the chat's own `ShownHome`, over a reader of its own, so that one that
 * fails takes no other with it. `only` leaves one of them, for a picture of that one.
 */
export function Gallery({ home, only }: { readonly home: MadeUpHome; readonly only?: string | undefined }) {
  const sections = only === undefined ? home.sections : home.sections.filter(({ id }) => id === only);
  return (
    <main className="gallery">
      <h1>What a chat shows of the home</h1>
      <nav className="gallery-nav" aria-label="The cards">
        <a href="?">All</a>
        {home.sections.map(({ id, title }) => (
          <a key={id} href={`?only=${id}`} aria-current={id === only ? "page" : undefined}>
            {title}
          </a>
        ))}
      </nav>
      {sections.map((section) => (
        <Section key={section.id} home={home} section={section} />
      ))}
    </main>
  );
}

function Section({ home, section }: { readonly home: MadeUpHome; readonly section: MadeUpSection }) {
  const reader = useMemo(() => createHomeShown(madeUpRequest(home, section)), [home, section]);
  useEffect(() => () => reader.close(), [reader]);
  return (
    <section className="gallery-card" id={section.id} aria-labelledby={`${section.id}-title`}>
      <h2 id={`${section.id}-title`}>{section.title}</h2>
      <p className="meta-base">{section.note}</p>
      <HomeShownContext.Provider value={reader}>
        <EarlierTurnContext.Provider value={section.later === true}>
          <ShownHome shows={section.shows} more={section.more} />
        </EarlierTurnContext.Provider>
      </HomeShownContext.Provider>
    </section>
  );
}

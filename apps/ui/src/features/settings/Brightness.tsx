import { viewsOfLine, type ThingLine } from "@tavi/contracts";

import { translateCore } from "../../lib/i18n.js";
import { Control } from "../../ui/controls/Control.js";
import type { HomeControls } from "./use-home-controls.js";

/**
 * How bright one is, where it can be dimmed and says how bright it is: told as the slider is let go. Several that the home has
 * no one entry for have each their own.
 */
export function Brightness({ line, controls }: { readonly line: ThingLine; readonly controls: HomeControls }) {
  const views = viewsOfLine(
    controls.entries,
    line.all.map(({ id }) => id),
    "level",
  );
  return views.map(({ view, which = "" }) => {
    const now = controls.now(view.ref);
    return now?.value === undefined ? null : (
      <Control
        key={`${view.ref.entry} ${which}`}
        view={view}
        now={now}
        set={async (value) => await controls.set(view.ref, value)}
        label={`${translateCore("things.list.brightness")} ${which}`.trim()}
      />
    );
  });
}

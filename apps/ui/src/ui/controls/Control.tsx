import { drawnAs } from "@tavi/contracts";

import { ColourControl } from "./ColourControl.js";
import { CommandControl, HeldControl, ReadingControl, StateControl, UntoldControl } from "./ReadControls.js";
import { ChoiceControl, FigureControl, LevelControl, ToggleControl } from "./SetControls.js";
import type { ControlProps } from "./words.js";

/**
 * One capability of a home as a row: the component that it is drawn as. Its kind was chosen by the owner from the form of the
 * value alone, and what becomes of one that is not told or not set here is the same rule on a page and on a phone, so a
 * capability of a kind of device that nobody wrote a page for is drawn like any other.
 */
export function Control(props: ControlProps) {
  const { view, now } = props;
  switch (drawnAs(view, now)) {
    case "untold":
      return <UntoldControl {...props} />;
    case "held":
      return <HeldControl {...props} />;
    case "reading":
      return <ReadingControl {...props} />;
    case "state":
      return <StateControl {...props} />;
    case "command":
      return <CommandControl {...props} />;
    case "toggle":
      return <ToggleControl {...props} />;
    case "figure":
      return <FigureControl {...props} />;
    case "level":
      return <LevelControl {...props} />;
    case "choice":
      return <ChoiceControl {...props} />;
    case "colour":
      return <ColourControl {...props} />;
  }
}

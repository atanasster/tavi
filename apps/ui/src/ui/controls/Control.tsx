import { ColourControl } from "./ColourControl.js";
import { CommandControl, HeldControl, ReadingControl, StateControl, UntoldControl } from "./ReadControls.js";
import { ChoiceControl, FigureControl, LevelControl, ToggleControl } from "./SetControls.js";
import type { ControlProps } from "./words.js";

/**
 * One capability of a home as a row: the component that its kind has. The kind was chosen by the owner from the form of the
 * value alone, so a capability of a kind of device that nobody wrote a page for is drawn like any other.
 */
export function Control(props: ControlProps) {
  const { view, now } = props;
  if (now?.untold !== undefined) return <UntoldControl {...props} untold={now.untold} />;
  switch (view.kind) {
    case "reading":
      return <ReadingControl {...props} />;
    case "state":
      return <StateControl {...props} />;
    case "command":
      return <CommandControl {...props} />;
    default:
      break;
  }
  // A switch that is an admin's to press is a switch still, which stands still: how it is shows at a glance. What nobody
  // sets from a page is no control on one.
  const isAnothers = view.kind === "toggle" && view.cannot?.why === "admin";
  if (view.cannot !== undefined && !isAnothers) return <HeldControl {...props} />;
  switch (view.kind) {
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

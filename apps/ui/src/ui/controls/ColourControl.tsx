import { CONTROL_COLOURS, isColour } from "@tavi/contracts";

import { TOLD_BY_SAVE, useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { SwatchRow } from "../SettingRow.js";
import { helpOf, pressLine, titleOf, type ControlProps } from "./words.js";

/**
 * A colour: the few that people name, each to press, as the owner names them to whoever looks. One that is none of them
 * shows none pressed, and so does a lamp in white. Each is drawn in the page's own muted colour of that name, all of one
 * weight beside the page's ink, and one that the page has no such colour for in its own.
 */
export function ColourControl(props: ControlProps) {
  const locale = useLocale();
  const { view, now, set, help, isOut = false } = props;
  const colours =
    view.colours ??
    CONTROL_COLOURS.map(({ id, hue, saturation }) => ({ id, hue, saturation, label: translateCore(`control.colour.${id}`) }));
  // Which is pressed is found among those that are offered: the owner may name other colours than the page knows.
  const lit = now?.value;
  const pressed = isColour(lit) ? colours.find(({ hue, saturation }) => hue === lit.hue && saturation === lit.saturation) : undefined;
  const setting = useSetting(
    pressed?.id ?? "",
    async (id) => {
      const colour = colours.find((one) => one.id === id);
      // None but these is pressed: one that is none of them was sent nowhere, and is not said to be saved.
      if (colour === undefined) return { ok: false, message: translateCore("control.unknown") };
      return await set({ hue: colour.hue, saturation: colour.saturation });
    },
    TOLD_BY_SAVE,
  );
  return (
    <SwatchRow
      label={titleOf(props, locale)}
      {...helpOf(help, undefined, pressLine(props, setting))}
      setting={setting}
      swatches={colours.map(({ id, label, hue, saturation }) => ({
        id,
        label,
        colour: `hsl(var(--swatch-${id}, ${String(hue)} ${String(saturation)}% 50%))`,
      }))}
      disabled={isOut}
    />
  );
}

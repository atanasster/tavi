import { CONTROL_COLOURS, namedColour } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { SwatchRow } from "../SettingRow.js";
import { helpOf, titleOf, type ControlProps } from "./words.js";

/** A colour: the few that people name, each to press. One that is none of them shows none pressed. */
export function ColourControl(props: ControlProps) {
  const locale = useLocale();
  const { now, set, help, isOut = false, did } = props;
  const setting = useSetting(namedColour(now?.value)?.id ?? "", async (id) => {
    const colour = CONTROL_COLOURS.find((one) => one.id === id);
    // None but these is pressed: one that is none of them was sent nowhere, and is not said to be saved.
    if (colour === undefined) return { ok: false, message: translateCore("control.unknown") };
    return await set({ hue: colour.hue, saturation: colour.saturation });
  });
  return (
    <SwatchRow
      label={titleOf(props, locale)}
      {...helpOf(help, undefined, did)}
      setting={setting}
      swatches={CONTROL_COLOURS.map(({ id, hue, saturation }) => ({
        id,
        label: translateCore(`control.colour.${id}`),
        colour: `hsl(${String(hue)} ${String(saturation)}% 50%)`,
      }))}
      disabled={isOut}
    />
  );
}

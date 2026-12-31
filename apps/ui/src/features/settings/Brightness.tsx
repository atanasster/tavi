import { aimedAt, brightnessOf, deafIn, type ThingLine, type ThingsSet } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { translateCore } from "../../lib/i18n.js";
import { SliderRow } from "../../ui/SettingRow.js";
import type { AskThings } from "./use-things.js";

/** How bright one is, where it can be dimmed: told as the slider is let go. */
export function Brightness({ line, askThings }: { readonly line: ThingLine; readonly askThings: AskThings }) {
  const bright = brightnessOf(line);
  const level = useSetting(bright ?? 100, async (next) => {
    const answer = await askThings<ThingsSet>({ action: "set", ...aimedAt(line), trait: "level", value: next });
    if (!answer.ok) return answer;
    const deaf = deafIn(answer.value, translateCore);
    return deaf === undefined ? answer : { ok: false, message: deaf };
  });
  if (bright === undefined) return null;
  return (
    <SliderRow label={translateCore("things.list.brightness")} setting={level} min={1} max={100} say={(value) => `${String(value)}%`} />
  );
}

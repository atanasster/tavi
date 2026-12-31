import {
  HOME_ASKED_FOR_MS,
  HOME_POWER,
  isReadingKind,
  kindsToShow,
  SCREEN_ASKS,
  SCREEN_SHOWS_WHEN,
  whenShown,
  type HardwareHome,
  type HomeShow,
  type ScreenShowsWhen,
} from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, useLocale, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Empty } from "../../ui/Empty.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import type { HomeChange } from "./use-device-home.js";

type Translate = ReturnType<typeof useT>;
type OnScreen = HardwareHome["screens"][number];

const kindName = (t: Translate, kind: HomeShow, name: string | undefined): string =>
  name ?? (isReadingKind(kind) ? kind : t(`settings.device.kind.${kind}`));

/** The screen of device `id`, where it has one that shows something of the home. */
export const screenOf = (home: HardwareHome | undefined, id: string): OnScreen | undefined =>
  home?.has === undefined ? undefined : home.screens.find((screen) => screen.id === id);

/** What of the home a device's own screen shows, and when: each kind by itself, of every room. */
export function DeviceScreen({
  home,
  screen,
  change,
}: {
  readonly home: HardwareHome;
  readonly screen: OnScreen;
  readonly change: (asked: HomeChange) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const locale = useLocale();
  const kinds = kindsToShow(locale, home.has ?? [], [...screen.shows, ...screen.asked]);
  if (kinds.length === 0) return <Empty>{t("settings.device.screenNothing")}</Empty>;
  return (
    <SettingGroup
      title={t("settings.device.screenShows")}
      about={[
        t("settings.device.screenShowsHint"),
        t("settings.device.whenHint", { minutes: HOME_ASKED_FOR_MS / 60_000 }),
        ...(kinds.some(({ kind }) => kind === "lights") ? [translateCore("things.lights.onScreen")] : []),
        ...(kinds.some(({ kind }) => kind === HOME_POWER) ? [translateCore("things.power.onScreen")] : []),
      ].join(" ")}
    >
      {kinds.map(({ kind, name }) => (
        <When
          key={kind}
          label={kindName(t, kind, name)}
          now={whenShown(screen, [kind]) ?? "never"}
          save={async (when) => await change({ action: "screen", screen: screen.id, kinds: [kind], ...SCREEN_ASKS[when] })}
        />
      ))}
    </SettingGroup>
  );
}

/** Always, only once somebody asks, or never. */
function When({
  label,
  now,
  save,
}: {
  readonly label: string;
  readonly now: ScreenShowsWhen;
  readonly save: (when: ScreenShowsWhen) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const setting = useSetting<string>(now, async (next) => await save(SCREEN_SHOWS_WHEN.find((one) => one === next) ?? now));
  return (
    <ChoiceRow label={label} setting={setting}>
      {SCREEN_SHOWS_WHEN.map((when) => (
        <option key={when} value={when}>
          {t(`settings.device.when.${when}`)}
        </option>
      ))}
    </ChoiceRow>
  );
}

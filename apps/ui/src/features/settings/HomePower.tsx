import { usedSaid, wattsSaid, type ThingNow, type ThingsPayload, type ThingsPower } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { useLoaded } from "../../hooks/use-loaded.js";
import { usePoll } from "../../hooks/use-poll.js";
import { translateCore, useLocale } from "../../lib/i18n.js";
import { ask } from "../../lib/ipc.js";
import { LoadState } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ValueRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";

/** What was used changes by the minute, and is worked out from what is stored. */
const LOOK_MS = 60_000;

/** What the home's meters say, as it is now, each minute, and once another of `things` is remembered or is the whole home's. */
export function usePower(things: readonly ThingNow[]) {
  const { client } = useWorkspace();
  const kept = things.map(({ id, remember, whole }) => [id, remember, whole].join(" ")).join();
  const power = useLoaded(() => ask<ThingsPower>(client, "things", { action: "power" } satisfies ThingsPayload), [kept], { serial: true });
  usePoll(power.reload, LOOK_MS);
  return power;
}

/** What the whole home draws and drew, and each room of it. */
export function HomePower({ things }: { readonly things: readonly ThingNow[] }) {
  const locale = useLocale();
  const { data, error, reload } = usePower(things);
  if (data === undefined) return error === undefined ? null : <LoadState error={error} reload={reload} loading={false} />;
  const { home, rooms } = data;
  if (home === undefined) return null;
  const rows = [
    { key: "home", label: translateCore("things.power.home"), sum: home },
    ...rooms.map((sum) => ({ key: `room:${sum.room ?? ""}`, label: sum.room ?? translateCore("things.list.noRoom"), sum })),
  ];
  return (
    <SettingGroup title={translateCore("things.power.title")} list>
      {rows.map(({ key, label, sum }) => (
        <ValueRow
          key={key}
          label={label}
          {...definedOnly({
            help: usedSaid(sum, translateCore, locale),
            value: sum.watts === undefined ? undefined : wattsSaid(sum.watts, locale),
          })}
        />
      ))}
    </SettingGroup>
  );
}

import type { Home, ThingsList, ThingsPayload, ThingsSet } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { thingChanged } from "./keep.js";
import { thingsMeant, type ThingsMeant } from "./meant.js";
import type { HomeThings, ThingEnd } from "./owner.js";
import { listOf, shownNames } from "./said.js";

/** The `things` command: what a page, the phone app and the terminal ask of the home's lights, plugs, switches and meters. */

export interface ThingsCommandDependencies {
  readonly things: HomeThings;
  readonly home: () => Promise<Home | undefined>;
  readonly changeHome: (edit: (home: Home | undefined) => Home | undefined) => Promise<void>;
  /** Whose changes these are, who may undo them. */
  readonly by: string;
}

const endsOf = (
  home: Home,
  ends: readonly ThingEnd[],
  { leftOut, unknown }: Pick<ThingsMeant, "leftOut" | "unknown"> = { leftOut: [], unknown: [] },
): ThingsSet => {
  const names = shownNames(home);
  const nameOf = (id: string): string => names.get(id) ?? id;
  return {
    ends: ends.map((end) => ({
      id: end.id,
      name: nameOf(end.id),
      how: end.how,
      ...definedOnly({ why: end.how === "refused" ? end.why : undefined }),
    })),
    leftOut: leftOut.map(({ id }) => nameOf(id)),
    unknown: unknown.map(({ id }) => nameOf(id)),
  };
};

export async function thingsCommand(
  { things, home: homeNow, changeHome, by }: ThingsCommandDependencies,
  payload: ThingsPayload,
): Promise<IpcAnswer<ThingsList | ThingsSet>> {
  try {
    switch (payload.action) {
      case "list":
        return { ok: true, result: listOf(things, await homeNow()) };
      case "set": {
        const { action: _action, ...asked } = payload;
        const home = (await homeNow()) ?? { rooms: [], things: [] };
        const meant = thingsMeant(home, things, asked, undefined);
        if ("wrong" in meant) return refuseKeyed("INVALID_INPUT", meant.key, meant.params);
        return { ok: true, result: endsOf(home, await things.set(meant.changes, by), meant) };
      }
      case "undo": {
        const back = things.undoing(by);
        if (back === undefined) return refuseKeyed("NOT_FOUND", "error.home.nothingToUndo");
        things.undone(by);
        return { ok: true, result: endsOf((await homeNow()) ?? { rooms: [], things: [] }, await things.set(back)) };
      }
      case "change": {
        const { action: _action, id, ...said } = payload;
        await changeHome((home) => thingChanged(home, id, things.described(id), said));
        return { ok: true, result: listOf(things, await homeNow()) };
      }
    }
  } catch (error) {
    return refusalFrom(error);
  }
}

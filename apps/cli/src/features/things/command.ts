import {
  isMatterServerName,
  matterUrlProblem,
  MATTER_SERVERS_MAX,
  type Home,
  type ThingsAdding,
  type ThingsBlinked,
  type ThingsFound,
  type ThingsList,
  type ThingsPayload,
  type ThingsRemoved,
  type ThingsSet,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import type { ThingAdding } from "./adding.js";
import { thingChanged } from "./keep.js";
import type { MatterWays } from "./matter.js";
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
  readonly adding: ThingAdding;
  /** How many changes chats and boards made. */
  readonly changed: ThingsList["changed"];
  /** The way in that new things are added by, which is turned on for it. */
  readonly matter: Pick<MatterWays, "own">;
}
type ThingsAnswer = ThingsList | ThingsSet | ThingsFound | ThingsAdding | ThingsBlinked | ThingsRemoved;
/** How long one looks for new things at most. */
const FIND_WITHIN_MS = 30_000;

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

/** Lets go of a thing where it came from, and takes it out of the home. */
async function removed(
  {
    things,
    homeNow,
    changeHome,
  }: { readonly homeNow: ThingsCommandDependencies["home"] } & Pick<ThingsCommandDependencies, "things" | "changeHome">,
  id: string,
  withOthers: boolean,
): Promise<IpcAnswer<ThingsRemoved>> {
  const home = (await homeNow()) ?? { rooms: [], things: [] };
  const description = things.described(id);
  if (description === undefined && !home.things.some((one) => one.id === id)) return refuseKeyed("NOT_FOUND", "error.home.noThing", { id });
  const names = shownNames(home);
  const nameOf = (one: string): string => names.get(one) ?? things.described(one)?.title ?? one;
  const others = things.with(id);
  if (others.length > 0 && !withOthers)
    return refuseKeyed("CONFLICT", "error.home.bringsOthers", { id: nameOf(id), names: others.map(nameOf).join(", ") });
  const goes = new Set([id, ...others]);
  let isTold = false;
  const provider = things.provider(id);
  const state = things.state(id);
  // What brings it holds it still, also where it has not said so since the start, and would bring it anew.
  if (provider !== undefined && state === "down") return refuseKeyed("UNAVAILABLE", "error.home.notHeld", { id: nameOf(id) });
  // One that was taken out where it came from, or came by a way that there is no more, is only the home's to forget.
  if (provider !== undefined && description !== undefined && state !== "gone") isTold = await provider.remove(id);
  const named = [...goes].map(nameOf);
  if (home.things.some((one) => goes.has(one.id)))
    await changeHome((now) => (now === undefined ? now : { ...now, things: now.things.filter((one) => !goes.has(one.id)) }));
  return { ok: true, result: { isTold, names: named } };
}

export async function thingsCommand(
  { things, home: homeNow, changeHome, by, adding, changed, matter }: ThingsCommandDependencies,
  payload: ThingsPayload,
): Promise<IpcAnswer<ThingsAnswer>> {
  try {
    switch (payload.action) {
      case "list":
        return { ok: true, result: listOf(things, await homeNow(), changed) };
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
        return { ok: true, result: listOf(things, await homeNow(), changed) };
      }
      case "find": {
        const provider = await matter.own();
        return { ok: true, result: { found: [...(await provider.find(AbortSignal.timeout(FIND_WITHIN_MS)))] } };
      }
      case "add": {
        const { code, wifi } = payload;
        const job = adding.add(await matter.own(), { code, ...definedOnly({ wifi }) });
        return job === undefined ? refuseKeyed("CONFLICT", "error.home.addsAlready") : { ok: true, result: job };
      }
      case "adding":
      case "stop": {
        const job = payload.action === "stop" ? await adding.stop(payload.job) : adding.look(payload.job);
        return job === undefined ? refuseKeyed("NOT_FOUND", "error.home.noSuchJob") : { ok: true, result: job };
      }
      case "blink": {
        const provider = things.provider(payload.id);
        if (provider === undefined) return refuseKeyed("UNAVAILABLE", "error.home.notHeld", { id: payload.id });
        return { ok: true, result: { blinks: await provider.blink(payload.id) } };
      }
      case "remove":
        return await removed({ things, homeNow, changeHome }, payload.id, payload.withOthers === true);
      case "server": {
        const { name, url } = payload;
        if (!isMatterServerName(name)) return refuseKeyed("INVALID_INPUT", "error.home.badServer", { name });
        if (url !== null && matterUrlProblem(url) !== undefined) return refuseKeyed("INVALID_INPUT", "error.home.badServerUrl", { url });
        const { [name]: before, ...others } = (await homeNow())?.matter ?? {};
        if (url === null && before === undefined) return refuseKeyed("NOT_FOUND", "error.home.noServer", { name });
        if (url !== null && Object.keys(others).length >= MATTER_SERVERS_MAX)
          return refuseKeyed("CONFLICT", "error.home.manyServers", { most: String(MATTER_SERVERS_MAX) });
        await changeHome((home = { rooms: [], things: [] }) => {
          const { [name]: _before, ...rest } = home.matter ?? {};
          return { ...home, matter: url === null ? rest : { ...rest, [name]: url } };
        });
        return { ok: true, result: listOf(things, await homeNow(), changed) };
      }
    }
  } catch (error) {
    return refusalFrom(error);
  }
}

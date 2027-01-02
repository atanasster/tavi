import {
  isMatterServerName,
  keyedError,
  matterUrlProblem,
  MATTER_SERVERS_MAX,
  metersMoved,
  type DeviceTakers,
  type Home,
  type HomeHistoryMove,
  type HomeThing,
  type ThingCheck,
  type ThingsAnswer,
  type ThingsList,
  type ThingsPayload,
  type ThingsPower,
  type ThingsRemoved,
  type ThingsSet,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { CoreT } from "@tavi/contracts/locales/core";

import { refusalFrom, refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { isBeside } from "../hub/addresses.js";
import { takerMeant } from "../hub/takers.js";
import { roomAlsoCalled } from "../sensor/home-rooms.js";
import type { ThingAdding } from "./adding.js";
import { adminsAlone, undoMeant } from "./asking.js";
import { namedElsewhere, thingChanged, thingReplaced, thingsChanged } from "./keep.js";
import type { KeptWifi } from "./kept-wifi.js";
import type { MatterWays } from "./matter.js";
import { faultOf, roomCalled, thingsMeant, type ThingsMeant } from "./meant.js";
import type { HomeThings, ThingEnd } from "./owner.js";
import { listForMember, listOf, shownNames } from "./said.js";
import { homeFor, roomGiven } from "./shared-rooms.js";
import type { HomeSystems } from "./systems.js";

/** The `things` command: what a page, the phone app and the terminal ask of the home's lights, plugs, switches and meters. */

export interface ThingsCommandDependencies {
  readonly things: HomeThings;
  readonly home: () => Promise<Home | undefined>;
  /** Whoever asks: an admin, or a member, who has of the home what is theirs too (`homeFor`). */
  readonly asker: { readonly isAdmin: boolean; readonly id: string; readonly isHere: (principalId: string) => boolean };
  /** Who a room could be given to. */
  readonly takers: () => Promise<DeviceTakers>;
  /** `moved`: what was remembered of one that another took the place of, for it to go on as that one's. */
  readonly changeHome: (
    edit: (home: Home | undefined) => Home | undefined,
    moved?: (before: Home | undefined, after: Home) => readonly HomeHistoryMove[],
  ) => Promise<void>;
  /** What the home draws and drew. */
  readonly power: (home: Home | undefined) => Promise<ThingsPower>;
  /** Writes down what was heard of it so far. */
  readonly savePower: () => Promise<void>;
  /** Whose changes these are, who may undo them. */
  readonly by: string;
  readonly adding: ThingAdding;
  /** How many changes chats and boards made. */
  readonly changed: ThingsList["changed"];
  /** The way in that new things are added by, which is turned on for it. */
  readonly matter: Pick<MatterWays, "own" | "running" | "about">;
  readonly checks: () => Promise<ThingCheck | undefined>;
  /** The Home Assistant and the broker that the home runs already. */
  readonly systems: Omit<HomeSystems, "renew" | "token">;
  /** What the page that a sign-in comes back to is written in. */
  readonly words: () => Promise<CoreT>;
  readonly wifi: KeptWifi;
  /** Why an admin gives their password again before something is let into the home, or out of it: nothing, for one who gave it so lately that it holds for `leavesMs` more. */
  readonly unproven: (password: string | undefined, leavesMs?: number) => Promise<IpcRefusal | undefined>;
  /** Where each of the home's Tavi devices stands: the name of its room, or null. */
  readonly standIn: () => readonly (string | null)[];
  /** The model that puts what is noticed of the home into words, where it runs somewhere else. */
  readonly wordedBy: () => Promise<ThingsList["wordedBy"]>;
}
/** How long one looks for new things at most. */
const FIND_WITHIN_MS = 30_000;
/** How long a person may take on the phone's own page, under which nothing can ask for their password. */
const PHONES_PAGE_MS = 10 * 60_000;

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

/** Lets go of a thing where it came from: whether it was told, or why it cannot be now. */
async function letGo(things: HomeThings, id: string, nameOf: (id: string) => string): Promise<IpcAnswer<boolean>> {
  const provider = things.provider(id);
  const state = things.state(id);
  // What brings it holds it still, also where it has not said so since the start, and would bring it anew.
  if (provider !== undefined && state === "down") return refuseKeyed("UNAVAILABLE", "error.home.notHeld", { id: nameOf(id) });
  // One that was taken out where it came from, or came by a way that there is no more, is only the home's to forget.
  const isHeld = provider !== undefined && things.described(id) !== undefined && state !== "gone";
  return { ok: true, result: isHeld && (await provider.remove(id)) };
}

/** Lets go of a thing, and takes it out of the home. */
async function removed(
  {
    things,
    homeNow,
    changeHome,
    savePower,
  }: { readonly homeNow: ThingsCommandDependencies["home"] } & Pick<ThingsCommandDependencies, "things" | "changeHome" | "savePower">,
  id: string,
  { withOthers = false, by }: { readonly withOthers?: boolean | undefined; readonly by?: string },
): Promise<IpcAnswer<ThingsRemoved>> {
  const home = (await homeNow()) ?? { rooms: [], things: [] };
  if (things.described(id) === undefined && !home.things.some((one) => one.id === id))
    return refuseKeyed("NOT_FOUND", "error.home.noThing", { id });
  const names = shownNames(home);
  const nameOf = (one: string): string => names.get(one) ?? things.described(one)?.title ?? one;
  const others = things.with(id);
  if (others.length > 0 && by !== undefined) return refuseKeyed("INVALID_INPUT", "error.home.behindBridge", { id: nameOf(id) });
  if (others.length > 0 && !withOthers)
    return refuseKeyed("CONFLICT", "error.home.bringsOthers", { id: nameOf(id), names: others.map(nameOf).join(", ") });
  const goes = new Set([id, ...others]);
  // Seen to be possible before the old one is gone.
  if (by !== undefined) thingReplaced(home, id, by, things.described(by));
  const told = await letGo(things, id, nameOf);
  if (!told.ok) return told;
  const named = [...goes].map(nameOf);
  if (by !== undefined) await savePower();
  if (home.things.some((one) => goes.has(one.id)))
    await changeHome(
      (now) => {
        if (now === undefined) return now;
        if (by !== undefined) return thingReplaced(now, id, by, things.described(by));
        return { ...now, things: now.things.filter((one) => !goes.has(one.id)) };
      },
      (before, after) => {
        const [old, came] = [before?.things.find((one) => one.id === id), after.things.find((one) => one.id === by)];
        return old === undefined || came === undefined ? [] : metersMoved(old, came);
      },
    );
  return { ok: true, result: { isTold: told.result, names: named } };
}

export async function thingsCommand(dependencies: ThingsCommandDependencies, payload: ThingsPayload): Promise<IpcAnswer<ThingsAnswer>> {
  const {
    things,
    home: homeNow,
    asker,
    takers,
    changeHome,
    by,
    adding,
    changed,
    matter,
    checks,
    wifi: kept,
    unproven,
    power,
    savePower,
    standIn,
    wordedBy,
    systems,
    words,
  } = dependencies;
  /** The home as whoever asks has it. */
  const theirs = async (): Promise<Home> => {
    const home = (await homeNow()) ?? { rooms: [], things: [] };
    return asker.isAdmin ? home : homeFor(home, asker.id, asker.isHere);
  };
  const listNow = async (): Promise<IpcAnswer<ThingsList>> => {
    const { accountsOn, people } = await takers();
    if (!asker.isAdmin) {
      const me = people.filter(({ id }) => id === asker.id);
      return { ok: true, result: listForMember(things, await theirs(), me) };
    }
    const home = await homeNow();
    const [near, another] = new Set(standIn().filter((room) => home?.rooms.some(({ name }) => name === room) === true));
    const about = {
      ...{ changed, ...systems.about(home) },
      ...definedOnly({ wordedBy: await wordedBy(), near: another === undefined ? (near ?? undefined) : undefined }),
    };
    return { ok: true, result: listOf(things, home, about, accountsOn ? people : []) };
  };
  const held = (meant: ThingsMeant): IpcRefusal | undefined => {
    const only = adminsAlone(asker, meant);
    return only === undefined
      ? undefined
      : refuseKeyed("NOT_AUTHORIZED", only === "whole" ? "error.home.adminsWhole" : "error.home.adminsThing");
  };
  try {
    switch (payload.action) {
      case "list":
        return await listNow();
      case "power":
        return { ok: true, result: await power(await homeNow()) };
      case "set": {
        const { action: _action, ...asked } = payload;
        const home = await theirs();
        const meant = thingsMeant(home, things, asked, undefined);
        if ("wrong" in meant) return refuseKeyed(faultOf(meant), meant.key, meant.params);
        return held(meant) ?? { ok: true, result: endsOf(home, await things.set(meant.changes, by), meant) };
      }
      case "undo": {
        const home = await theirs();
        const back = undoMeant(things, home, by);
        if (back === undefined) return refuseKeyed("NOT_FOUND", "error.home.nothingToUndo");
        const refused = held(back);
        if (refused !== undefined) return refused;
        things.undone(by);
        return { ok: true, result: endsOf(home, await things.set(back.changes)) };
      }
      case "room": {
        const whose = takerMeant(await takers(), payload.whose);
        await changeHome((home) => {
          const place = roomCalled(home ?? { rooms: [] }, payload.room);
          if ("wrong" in place) throw keyedError("INVALID_INPUT", place.key, place.params);
          return home === undefined ? home : roomGiven(home, place, whose);
        });
        return await listNow();
      }
      case "room-names":
        await changeHome((home = { rooms: [], things: [] }) => roomAlsoCalled(home, payload.room, payload.also));
        return await listNow();
      case "change": {
        const { action: _action, id, ...said } = payload;
        let newRoom: string | undefined;
        let like: HomeThing | undefined;
        await changeHome((home) => {
          const next = thingChanged(home, id, things.described(id), said);
          newRoom = next.rooms.find(({ name }) => home?.rooms.some((one) => one.name === name) !== true)?.name;
          // Said of a name or a room that was just given, and not at every other change of a thing that has such a name.
          like = said.name === undefined && said.room === undefined ? undefined : namedElsewhere(next, id);
          return next;
        });
        const list = await listNow();
        const sameName = like?.name === undefined ? undefined : { name: like.name, ...definedOnly({ room: like.room }) };
        return list.ok ? { ok: true, result: { ...list.result, ...definedOnly({ newRoom, sameName }) } } : list;
      }
      case "change-all":
        await changeHome((home) => thingsChanged(home, payload.things, things.described));
        return await listNow();
      case "checks": {
        const refused = payload.toAdd === true ? await unproven(payload.password, PHONES_PAGE_MS) : undefined;
        if (refused !== undefined) return refused;
        const failed = await checks();
        // It says why it could not be started, where that is what is wrong.
        if (failed === undefined) await matter.own();
        const about = failed === undefined ? await matter.about() : undefined;
        const wifi = (await kept.get())?.name;
        return { ok: true, result: { hasBluetooth: about?.hasBluetooth === true, ...definedOnly({ failed, wifi }) } };
      }
      case "find": {
        const provider = payload.quiet === true ? matter.running() : await matter.own();
        if (provider === undefined) return { ok: true, result: { found: [] } };
        return { ok: true, result: { found: [...(await provider.find(AbortSignal.timeout(FIND_WITHIN_MS)))] } };
      }
      case "add": {
        const refused = await unproven(payload.password);
        if (refused !== undefined) return refused;
        const { code, wifi: asked } = payload;
        if (typeof code !== "string") {
          if (asked !== undefined) return refuseKeyed("INVALID_INPUT", "error.home.hasNetwork");
          if (!isBeside(code.address)) return refuseKeyed("INVALID_INPUT", "error.home.notAtHome");
        }
        const given = asked === "kept" ? await kept.get() : asked;
        if (asked === "kept" && given === undefined) return refuseKeyed("NOT_FOUND", "error.home.noWifiKept");
        const wifi = given === undefined ? undefined : { name: given.name, password: given.password };
        const isToKeep = typeof asked === "object" && asked.keep === true;
        const job = adding.add(
          await matter.own(),
          typeof code === "string" ? { code, ...definedOnly({ wifi }) } : { handed: code },
          // Only once something came in by it: one that needed none says nothing of a password that was mistyped.
          isToKeep && wifi !== undefined ? async ({ byWifi }) => void (byWifi === true && (await kept.keep(wifi))) : undefined,
        );
        return job === undefined ? refuseKeyed("CONFLICT", "error.home.addsAlready") : { ok: true, result: job };
      }
      case "forget-wifi":
        await kept.forget();
        return await listNow();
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
      case "replace":
        return (
          (await unproven(payload.password)) ?? (await removed({ things, homeNow, changeHome, savePower }, payload.id, { by: payload.by }))
        );
      case "remove":
        return (
          (await unproven(payload.password)) ??
          (await removed({ things, homeNow, changeHome, savePower }, payload.id, { withOthers: payload.withOthers }))
        );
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
        return await listNow();
      }
      case "systems":
        return { ok: true, result: await systems.find() };
      case "connect":
        return (
          (await unproven(payload.password)) ?? {
            ok: true,
            result: await systems.connect(payload.url, payload.origin, await words(), changeHome),
          }
        );
      case "connecting":
        return { ok: true, result: systems.connecting() };
      case "disconnect": {
        const refused = await unproven(payload.password);
        if (refused !== undefined) return refused;
        await systems.disconnect(await homeNow(), changeHome);
        return await listNow();
      }
      case "broker": {
        const { url, username, secret, prefix } = payload;
        const refused = await unproven(payload.password);
        if (refused !== undefined) return refused;
        await systems.broker({ url, username, secret, prefix }, await homeNow(), changeHome);
        return await listNow();
      }
    }
  } catch (error) {
    return refusalFrom(error);
  }
}

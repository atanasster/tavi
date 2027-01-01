import {
  deafIn,
  READ_AT_ONCE,
  refKey,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CatalogueDone,
  type CataloguePayload,
  type CatalogueRead,
  type ControlNow,
  type ControlView,
  type LookedEntry,
} from "@tavi/contracts";
import { useRef, useState } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";

/**
 * The controls of the home's lights, plugs and meters, as the owner shows them to whoever looks: what each can be set to and
 * whether they may, how each is now, and a way to set one. Every row of the page reads from this one, so that the home is
 * asked once for all of them.
 */
export interface HomeControls {
  /** The entry of one thing, or of the several `ids` that are one to say; undefined until it is read, and of what is gone. */
  readonly of: (ids: readonly string[]) => LookedEntry | undefined;
  /** Those of a kind in a room as one, where the room has several. */
  readonly ofRoom: (room: string, kind: string) => LookedEntry | undefined;
  readonly now: (ref: CapabilityRef) => ControlNow | undefined;
  /** Sets one, and says what is wrong where a thing that was told did not do it. */
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
}

/** The first control of `entry` that is called `name`: what a light or a plug has goes by the name of its trait. */
export const viewNamed = (entry: LookedEntry | undefined, name: string): ControlView | undefined =>
  entry?.views.find(({ ref }) => ref.name === name);

/**
 * The controls called `name` of the things `ids` that are one line of a list, each with what tells it from the others where
 * they are several: the one entry that the home has for them, with a control for each part that has one, as a strip of
 * outlets has. Several of one name that stand in no room are no one entry of the home: then each of them has its own, told
 * apart by where it stands in the line.
 */
export function viewsOfLine(
  controls: HomeControls,
  ids: readonly string[],
  name: string,
): readonly { readonly view: ControlView; readonly which?: string }[] {
  const own = controls.of(ids);
  const entries = own === undefined ? ids.flatMap((id) => controls.of([id]) ?? []) : [own];
  const views = entries.flatMap(({ views: all }) => all.filter(({ ref }) => ref.name === name));
  if (views.length < 2) return views.map((view) => ({ view }));
  return views.map((view, at) => ({ view, which: own === undefined ? String(at + 1) : (view.ref.part ?? String(at + 1)) }));
}

/** The watts that `things` draw together, where one of them says what it draws and whoever looks is told. */
export function wattsNow(controls: HomeControls, things: readonly { readonly id: string }[]): number | undefined {
  const said = things.flatMap(({ id }) => {
    const view = viewNamed(controls.of([id]), "power");
    const watts = view === undefined ? undefined : controls.now(view.ref)?.value;
    return typeof watts === "number" ? [watts] : [];
  });
  return said.length === 0 ? undefined : said.reduce((sum, one) => sum + one, 0);
}

interface Read {
  readonly entries: readonly LookedEntry[];
  readonly now: ReadonlyMap<string, ControlNow>;
}

const sameIds = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((id) => other.includes(id));

/** `enabled`: the page draws controls. One that only lists what the home has asks for none. */
export function useHomeControls(enabled = true): {
  readonly controls: HomeControls;
  readonly reload: () => void;
  /** Why they could not be read. */
  readonly error: string | undefined;
  /** They were read once: until then a page has no switch to draw, and after that it has the last that were read. */
  readonly isRead: boolean;
} {
  const { client } = useWorkspace();
  /** What was just set, shown at once: the thing itself takes a moment to say so. */
  const [sent, setSent] = useState<ReadonlyMap<string, CapabilityValue>>(new Map());
  const request = async <T>(payload: CataloguePayload): Promise<Outcome<T>> => await ask<T>(client, "catalogue", payload);
  const { data, error, reload, replace } = useLoaded(
    async (): Promise<Outcome<Read>> => {
      const looked = await request<Catalogue>({ action: "look" });
      if (!looked.ok) return looked;
      // A device's own page shows what a board can be set to.
      const entries = looked.value.entries.filter(({ is }) => is !== "device");
      const refs = entries.flatMap(({ views }) => views.map(({ ref }) => ref));
      const now = new Map<string, ControlNow>();
      for (let at = 0; at < refs.length; at += READ_AT_ONCE) {
        const asked = refs.slice(at, at + READ_AT_ONCE);
        const read = await request<CatalogueRead>({ action: "read", refs: asked });
        if (!read.ok) return read;
        for (const [index, one] of read.value.now.entries()) {
          const ref = asked[index];
          if (ref !== undefined) now.set(refKey(ref), one);
        }
      }
      return { ok: true, value: { entries, now } };
    },
    [],
    { serial: true, enabled },
  );
  // An answer comes after others may have: what it is put into is what is read by then, and not what was when it was asked.
  const latest = useRef(data);
  latest.current = data;
  const forget = (key: string): void =>
    setSent((before) => {
      const next = new Map(before);
      next.delete(key);
      return next;
    });
  const controls: HomeControls = {
    of: (ids) => {
      const [first] = ids;
      if (ids.length === 1) return data?.entries.find(({ id }) => id === first);
      return data?.entries.find(({ is, members }) => is === "group" && members !== undefined && sameIds(members, ids));
    },
    ofRoom: (room, kind) =>
      data?.entries.find((one) => one.is === "group" && one.name === undefined && one.room === room && one.types.includes(kind)),
    now: (ref) => {
      const key = refKey(ref);
      const [read, value] = [data?.now.get(key), sent.get(key)];
      return value === undefined ? read : { ...read, value };
    },
    set: async (ref, value) => {
      const key = refKey(ref);
      setSent((before) => new Map(before).set(key, value));
      const done = await request<CatalogueDone>({ action: "do", ref, value });
      // How the owner says it is now stands in place of what was sent, and where it was refused what was read before does.
      const read = latest.current;
      if (done.ok && read !== undefined) {
        const next = { ...read, now: new Map(read.now).set(key, done.value.now) };
        latest.current = next;
        replace(next);
      }
      forget(key);
      reload();
      if (!done.ok) return done;
      const deaf = done.value.things === undefined ? undefined : deafIn(done.value.things, translateCore);
      return deaf === undefined ? done : { ok: false, message: deaf };
    },
  };
  return { controls, reload, error, isRead: data !== undefined };
}

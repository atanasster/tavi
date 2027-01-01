import {
  isAsSet,
  readThingControls,
  refKey,
  viewAt,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CatalogueDone,
  type CataloguePayload,
  type CatalogueRead,
  type ControlNow,
  type ControlsRead,
  type ControlsSnapshot,
} from "@tavi/contracts";
import { useEffect, useRef, useState } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import type { CardRead } from "../../ui/controls/ThingCard.js";
import { outcomeOfDone } from "../../ui/controls/words.js";
import { useWorkspace } from "../shell/Workspace.js";

/**
 * The controls of the home's lights, plugs and meters, as the owner shows them to whoever looks: what each can be set to and
 * whether they may, how each is now, and a way to set one. Every row of the page reads from this one, so that the home is
 * asked once for all of them.
 */
export interface HomeControls extends ControlsRead {
  /** Sets one, and says what is wrong where a thing that was told did not do it. */
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
  /** What a press here did, in the owner's words, for as long as that is how it is. */
  readonly did: (ref: CapabilityRef) => string | undefined;
  /** When they were read, whether they could not be read since, and a way to read them again: what a card's foot says. */
  readonly read: CardRead;
  /** The zone that the home's times are written in. */
  readonly zone: string | undefined;
}

/** What a press here set, and what the owner says it did. */
interface Press {
  readonly ref: CapabilityRef;
  readonly value: CapabilityValue;
  readonly words: string;
}

/** The owner's refusal, on its way out of the shared reader, which goes on only where it is answered. */
class Refused extends Error {
  readonly outcome: Extract<Outcome<never>, { readonly ok: false }>;
  constructor(outcome: Extract<Outcome<never>, { readonly ok: false }>) {
    super(outcome.message);
    this.outcome = outcome;
  }
}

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
  /** What each press here did, with what it set: said until a read finds it otherwise. */
  const [did, setDid] = useState<ReadonlyMap<string, Press>>(new Map());
  const request = async <T>(payload: CataloguePayload): Promise<Outcome<T>> => await ask<T>(client, "catalogue", payload);
  /** How many presses the owner has answered: a read that began before one tells of how things were. */
  const written = useRef(0);
  // An answer comes after others may have: what it is put into is what is read by then, and not what was when it was asked.
  const latest = useRef<ControlsSnapshot | undefined>(undefined);
  const { data, error, reload, replace } = useLoaded(
    async (): Promise<Outcome<ControlsSnapshot>> => {
      const answered = async <T>(payload: CataloguePayload): Promise<T> => {
        const said = await request<T>(payload);
        if (!said.ok) throw new Refused(said);
        return said.value;
      };
      try {
        const began = written.current;
        const value = await readThingControls(
          async () => await answered<Catalogue>({ action: "look" }),
          async (refs) => await answered<CatalogueRead>({ action: "read", refs: [...refs] }),
        );
        // A press was answered meanwhile: what it said is newer than this, and the read that it asked for follows.
        return { ok: true, value: written.current === began ? value : (latest.current ?? value) };
      } catch (error) {
        if (error instanceof Refused) return error.outcome;
        throw error;
      }
    },
    [],
    { serial: true, enabled },
  );
  latest.current = data;
  const forget = (key: string): void =>
    setSent((before) => {
      const next = new Map(before);
      next.delete(key);
      return next;
    });
  const entries = data?.entries ?? [];
  /** Whether what `press` set is still how it is: not where somebody set it otherwise since, here or at the thing. */
  const isStill = (press: Press, now: ControlNow | undefined): boolean =>
    now?.idle !== true && isAsSet(viewAt(entries, press.ref)?.view, press.value, now?.value);
  // What a read finds otherwise is forgotten, and is not said again once it happens to be so again.
  useEffect(() => {
    if (data === undefined) return;
    setDid((before) => {
      // One that is being told is not read yet.
      const kept = [...before].filter(([key, press]) => sent.has(key) || isStill(press, data.now.get(key)));
      return kept.length === before.size ? before : new Map(kept);
    });
    // Each time the home was read, and at no other: what is compared is what that read found.
  }, [data]);
  const controls: HomeControls = {
    // None until they are read, and after that the last that were.
    entries,
    now: (ref) => {
      const key = refKey(ref);
      const [read, value] = [data?.now.get(key), sent.get(key)];
      return value === undefined ? read : { ...read, value };
    },
    did: (ref) => {
      const key = refKey(ref);
      const press = did.get(key);
      return press !== undefined && isStill(press, data?.now.get(key)) ? press.words : undefined;
    },
    read: { at: data?.at, isUnread: data !== undefined && error !== undefined, again: reload },
    zone: data?.written?.zone,
    set: async (ref, value) => {
      const key = refKey(ref);
      setSent((before) => new Map(before).set(key, value));
      const done = await request<CatalogueDone>({ action: "do", ref, value });
      const words = done.ok && done.value.wrong === undefined ? done.value.did : undefined;
      setDid((before) => {
        const next = new Map(before);
        if (words === undefined) next.delete(key);
        else next.set(key, { ref, value, words });
        return next;
      });
      // How the owner says it is now stands in place of what was sent, and where it was refused what was read before does.
      const read = latest.current;
      if (done.ok) written.current += 1;
      if (done.ok && read !== undefined) {
        const next = { ...read, now: new Map(read.now).set(key, done.value.now) };
        latest.current = next;
        replace(next);
      }
      forget(key);
      reload();
      return outcomeOfDone(done);
    },
  };
  return { controls, reload, error, isRead: data !== undefined };
}

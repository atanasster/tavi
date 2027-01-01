import {
  deafIn,
  readThingControls,
  refKey,
  type CapabilityRef,
  type CapabilityValue,
  type Catalogue,
  type CatalogueDone,
  type CataloguePayload,
  type CatalogueRead,
  type ControlsRead,
  type ControlsSnapshot,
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
export interface HomeControls extends ControlsRead {
  /** Sets one, and says what is wrong where a thing that was told did not do it. */
  readonly set: (ref: CapabilityRef, value: CapabilityValue) => Promise<Outcome<unknown>>;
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
  const request = async <T>(payload: CataloguePayload): Promise<Outcome<T>> => await ask<T>(client, "catalogue", payload);
  const { data, error, reload, replace } = useLoaded(
    async (): Promise<Outcome<ControlsSnapshot>> => {
      const answered = async <T>(payload: CataloguePayload): Promise<T> => {
        const said = await request<T>(payload);
        if (!said.ok) throw new Refused(said);
        return said.value;
      };
      try {
        const value = await readThingControls(
          async () => await answered<Catalogue>({ action: "look" }),
          async (refs) => await answered<CatalogueRead>({ action: "read", refs: [...refs] }),
        );
        return { ok: true, value };
      } catch (error) {
        if (error instanceof Refused) return error.outcome;
        throw error;
      }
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
    // None until they are read, and after that the last that were.
    entries: data?.entries ?? [],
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

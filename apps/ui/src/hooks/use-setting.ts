import { errorMessage } from "@tavi/contracts/util";
import { useEffect, useRef, useState } from "react";

import type { Outcome } from "../lib/ipc.js";

/** How long a row says that its change was saved. */
export const SAVED_SAID_MS = 4_000;

/**
 * What a save answers when the owner wants a yes first and the page is asking for it: the value from before is put back,
 * and nothing went wrong.
 */
export const ASKED: Outcome<never> = { ok: false, message: "" };

/** A setting on its row: what it shows now, and how its last change went. */
export interface Setting<T> {
  readonly value: T;
  readonly saving: boolean;
  /** Its change was just saved. */
  readonly saved: boolean;
  /** Why its last change was not saved; the value is the one from before it. */
  readonly error: string | undefined;
  readonly set: (next: T) => void;
  /** Leaves a refused change be: `error` is said no longer. */
  readonly leave: () => void;
}

/**
 * For a press at a thing of the home (`toldBySave`): it is answered with how the thing is now, which is what it could do
 * and not always what it was told (a white of 5,597 K becomes the lamp's 5,590 K). That stands once the press has
 * answered, and not what was pressed.
 */
export const TOLD_BY_SAVE = { toldBySave: true } as const;

/**
 * One setting that saves as it is changed. The new value shows at once; `save` sends it, and answers as soon as the
 * owner has it. It may start reading `value` again but must not wait for that: a `value` that comes before `save` has
 * answered is not shown. Refused, the value from before is put back and `error` says why, unless the page is asking the
 * reader first (`ASKED`).
 * A change made while one is on its way is sent after it, and of several only the last: a slider dragged across its
 * track does not send every step. `justSaved` is for a page drawn anew by the very change (another language), which
 * still says that it was saved. `toldBySave` is for a save whose answer itself brings how it is now, and has put it in
 * `value` by the time that it answers (a press at a thing of the home, which takes what it can do and not always what it
 * was told): once it has answered, `value` is shown, whether it is what was chosen, something near it, or what stood
 * before.
 */
export function useSetting<T>(
  value: T,
  save: (next: T) => Promise<Outcome<unknown>>,
  { justSaved = false, toldBySave = false }: { readonly justSaved?: boolean; readonly toldBySave?: boolean } = {},
): Setting<T> {
  const [chosen, setChosen] = useState<{ readonly value: T }>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(justSaved);
  const [error, setError] = useState<string>();
  const latest = useRef(save);
  latest.current = save;
  const sending = useRef(false);
  const waiting = useRef<{ readonly value: T }>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // What the owner says now stands, unless a newer choice is still on its way there.
  useEffect(() => {
    if (!sending.current) setChosen(undefined);
  }, [value]);
  useEffect(() => {
    if (!saved) return undefined;
    const quiet = setTimeout(() => setSaved(false), SAVED_SAID_MS);
    return () => clearTimeout(quiet);
  }, [saved]);

  const send = async (): Promise<void> => {
    sending.current = true;
    setSaving(true);
    let outcome: Outcome<unknown> = { ok: true, value: undefined };
    while (waiting.current !== undefined) {
      const next = waiting.current;
      waiting.current = undefined;
      try {
        outcome = await latest.current(next.value);
      } catch (failure) {
        outcome = { ok: false, message: errorMessage(failure) };
      }
    }
    sending.current = false;
    if (!mounted.current) return;
    setSaving(false);
    if (outcome.ok) {
      setSaved(true);
      // No `value` need follow that would take the choice's place: a thing that stayed as it was says nothing new.
      if (toldBySave) setChosen(undefined);
    } else {
      setChosen(undefined);
      if (outcome !== ASKED) setError(outcome.message);
    }
  };
  const set = (next: T): void => {
    setChosen({ value: next });
    setSaved(false);
    setError(undefined);
    waiting.current = { value: next };
    if (!sending.current) void send();
  };
  return { value: chosen === undefined ? value : chosen.value, saving, saved, error, set, leave: () => setError(undefined) };
}

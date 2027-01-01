import type { ThingsAdding, ThingsList, ThingsPayload, ThingsRemoved } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { ask, type AskOptions, type Outcome } from "../../lib/ipc.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { useProven } from "./household-api.js";
import { useHomeControls } from "./use-home-controls.js";

/** One request about the home's lights and plugs, sent; an admin who signed in a while ago gives their password for it first. */
export type AskThings = <T>(payload: ThingsPayload, options?: AskOptions) => Promise<Outcome<T>>;

/**
 * The home's lights, plugs, switches and meters, read again as they change, with the controls of each, and whether one is
 * being added now. `withControls` is false for a page that switches nothing: it asks for none.
 */
export function useThings({ withControls = true }: { readonly withControls?: boolean } = {}) {
  const { client } = useWorkspace();
  const admin = useAdmin();
  const { askProven, dialog } = useProven();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<ThingsList>(client, "things", { action: "list" } satisfies ThingsPayload),
    [],
    { serial: true },
  );
  const adding = useLoaded(
    async (): Promise<Outcome<ThingsAdding | undefined>> => {
      const job = await ask<ThingsAdding>(client, "things", { action: "adding" } satisfies ThingsPayload);
      // Refused where nothing was added since the start: then nothing is.
      return !job.ok && job.code === "NOT_FOUND" ? { ok: true, value: undefined } : job;
    },
    [admin],
    // Only an admin adds anything.
    { serial: true, enabled: admin },
  );
  const home = useHomeControls(withControls);
  const waits = withControls && !home.isRead;
  const look = (): void => {
    reload();
    adding.reload();
    home.reload();
  };
  usePoll(look, LIVE_POLL_MS);
  const askThings: AskThings = async <T>(payload: ThingsPayload, options?: AskOptions) =>
    await askProven((password) => ask<T>(client, "things", password === undefined ? payload : { ...payload, password }, options));
  return {
    // A list that is drawn before its controls are read is one without switches: the page waits for both, and says which of
    // the two could not be read.
    list: waits ? undefined : data,
    controls: home.controls,
    error: error ?? home.error,
    loading: loading || (waits && home.error === undefined),
    look,
    replace,
    isAdding: adding.data?.how === "going",
    askThings,
    dialog,
  };
}

/** A thing that does not answer is waited for before it is let go of untold. */
export const LET_GO_WAIT_MS = 60_000;

/**
 * Takes `ids` out of the home, and says whether each was told. One that is gone already is what was wanted: another try after one
 * that got only so far goes on from there, and one of them may have taken the next along.
 */
export async function takenOut(askThings: AskThings, ids: readonly string[], withOthers: boolean): Promise<Outcome<{ isTold: boolean }>> {
  let isTold = true;
  for (const id of ids) {
    const gone = await askThings<ThingsRemoved>(
      { action: "remove", id, ...(withOthers ? { withOthers } : {}) },
      { timeoutMs: LET_GO_WAIT_MS },
    );
    if (gone.ok) isTold &&= gone.value.isTold;
    else if (gone.code !== "NOT_FOUND") return gone;
  }
  return { ok: true, value: { isTold } };
}
/** It came with others that go with it, which its refusal names: they go once somebody says so. */
export const BRINGS_OTHERS = "CONFLICT";

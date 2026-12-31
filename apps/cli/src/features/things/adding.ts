import type { ThingAddStage, ThingProvider, ThingsAdding, ThingSecret } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";

/**
 * Adding a new thing, which takes up to minutes and goes on whoever watches it: a page that was closed asks again how it
 * goes. One at a time, as one person with one box in their hands does it. The code and the Wi-Fi are kept no longer than it takes.
 */
export interface ThingAdding {
  /** Begins it, or answers undefined while another goes on. */
  add(provider: ThingProvider, secret: ThingSecret): ThingsAdding | undefined;
  /** How it goes, or how the last one ended. */
  look(job: string): ThingsAdding | undefined;
  /** Ends it, and answers once it has ended. */
  stop(job: string): Promise<ThingsAdding | undefined>;
  close(): void;
}

export function createThingAdding(warn: (message: string, fields: Readonly<Record<string, unknown>>) => void): ThingAdding {
  let last: { now: ThingsAdding; readonly controller: AbortController; ended: Promise<void> } | undefined;
  const look = (job: string): ThingsAdding | undefined => (last?.now.job === job ? last.now : undefined);
  return {
    look,
    add: (provider, secret) => {
      if (last?.now.how === "going") return undefined;
      const job = prefixedId("adding");
      const its = {
        now: { job, stage: "finding", how: "going" } as ThingsAdding,
        controller: new AbortController(),
        ended: Promise.resolve(),
      };
      last = its;
      const goes = async (): Promise<void> => {
        try {
          const added = await provider.add(
            secret,
            (stage: ThingAddStage) => {
              if (its.now.how === "going") its.now = { ...its.now, stage };
            },
            its.controller.signal,
          );
          its.now = added.ok
            ? { job, stage: "finishing", how: "done", things: added.things.map(({ id }) => id) }
            : { job, stage: added.stage, how: "failed", why: added.why };
        } catch (error) {
          warn("a thing could not be added", { by: provider.id, error: errorMessage(error) });
          its.now = { ...its.now, how: "failed", why: "failed" };
        }
      };
      its.ended = goes();
      return its.now;
    },
    stop: async (job) => {
      if (last?.now.job !== job) return undefined;
      last.controller.abort();
      await last.ended;
      return look(job);
    },
    close: () => last?.controller.abort(),
  };
}

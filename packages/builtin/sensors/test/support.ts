import type { ThingDescription, ThingProvider, ThingValue } from "@tavi/contracts";
import { afterEach } from "vitest";

/** The fake servers a test started, closed after it. */
export const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

/** Hears of `provider`'s things, keeping what they are, how each part is, and the rest in its order; `controller` ends it. */
export function listenTo(provider: ThingProvider) {
  const things = new Map<string, ThingDescription>();
  const values = new Map<string, ThingValue>();
  /** What a part senses: `[thing part, fact, how old, for how long]`. */
  const senses: [string, unknown, number | undefined, number | undefined][] = [];
  const heard: string[] = [];
  const says = (what: string) => (one: string) => void heard.push(`${what} ${one}`);
  const controller = new AbortController();
  const running = provider.start(
    {
      thing: (thing) => {
        things.set(thing.id, thing);
        heard.push(`${thing.there ? "thing" : "away"} ${thing.id}`);
      },
      value: ({ id, part, trait }, value) => void values.set(`${id} ${part} ${trait}`, value),
      senses: ({ id, part }, fact, ageMs, sinceMs) => void senses.push([`${id} ${part}`, fact, ageMs, sinceMs]),
      unsure: ({ id, part }) => void heard.push(`unsure ${id} ${part}`),
      pressed: ({ id, part, isDoorbell }) => void heard.push(`${isDoorbell === true ? "rang" : "pressed"} ${id} ${part}`),
      away: says("away"),
      gone: (id) => {
        things.delete(id);
        heard.push(`gone ${id}`);
      },
      down: says("down"),
      back: () => void heard.push("back"),
    },
    controller.signal,
  );
  return { things, values, senses, heard, controller, running };
}

/** A sleep that keeps each wait and ends at the first: the first connection's ending alone. */
export function stopAtFirstWait() {
  const waits: number[] = [];
  let stop = (): void => undefined;
  return {
    waits,
    stopsWith: (controller: AbortController): void => {
      stop = () => controller.abort();
    },
    sleep: async (ms: number): Promise<void> => {
      waits.push(ms);
      stop();
    },
  };
}

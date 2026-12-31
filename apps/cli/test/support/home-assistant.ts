import type { ThingsConnecting, ThingsList, ThingsPayload } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { type HeldHome, scriptedHomeAssistant, type ScriptedHomeAssistant } from "@tavi/test-support/home-assistant";

import { addressOf, connectTo } from "./household.js";

/** Each of `sensors` as a device of its own in a scripted Home Assistant: `ha:home/<name>`, by what it is and how. */
export const heldSensors = (
  sensors: Readonly<Record<string, readonly [entity: string, state: string, deviceClass: string, unit?: string]>>,
): HeldHome => {
  const last_reported = new Date().toISOString();
  return {
    areas: [],
    devices: Object.keys(sensors).map((id) => ({ id, name: id })),
    entities: Object.entries(sensors).map(([id, [entity]]) => ({ id: `e-${id}`, entity_id: entity, device_id: id })),
    states: Object.fromEntries(
      Object.values(sensors).map(([entity, state, device_class, unit]) => [
        entity,
        {
          ...{ state, last_reported, last_changed: last_reported },
          attributes: { device_class, ...(unit === undefined ? {} : { unit_of_measurement: unit }) },
        },
      ]),
    ),
  };
};

/** Has a person sign in at `held` as they would, from the owner of `directory`; answers once `count` of its things are there. */
export async function signInAt(
  directory: string,
  ha: { readonly url: string; readonly signIn: (page: string) => string | Promise<string> },
  running: (() => unknown)[],
  count = 1,
): Promise<(payload: ThingsPayload) => Promise<unknown>> {
  const { ask } = await connectTo(addressOf(directory), running);
  const done = async (command: "things" | "channels", payload: unknown): Promise<unknown> => {
    const answer = await ask(command, payload as never);
    if (!answer.ok) throw new Error(answer.error?.message);
    return answer.result;
  };
  const things = async (payload: ThingsPayload): Promise<unknown> => await done("things", payload);
  const { page = "" } = (await things({ action: "connect", url: ha.url, origin: "http://127.0.0.1:4000" })) as ThingsConnecting;
  const { searchParams: said } = new URL(await ha.signIn(page));
  await done("channels", { action: "oauth-callback", state: said.get("state"), code: said.get("code") });
  await waitFor(
    async () => ((await things({ action: "list" })) as ThingsList).things.filter(({ id }) => id.startsWith("ha:")).length >= count,
  );
  return things;
}

/** The same with a scripted one of its own, which ends with the test. */
export async function withHomeAssistant(held: HeldHome, running: (() => unknown)[]): Promise<ScriptedHomeAssistant> {
  const ha = await scriptedHomeAssistant(held);
  running.push(async () => await ha.close());
  return ha;
}

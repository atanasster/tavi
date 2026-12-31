import { readFileSync } from "node:fs";

import type { ThingNow, ThingsList, ThingsPayload, ThingsSet } from "@tavi/contracts";
import { capture, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";

import { serve } from "../../../src/server/serve.js";
import { fixtureServeOptions } from "../../support/serve-fixture.js";
import { signInAt } from "../../support/home-assistant.js";

/**
 * The home's lights and plugs from a real Home Assistant, which `scripts/mcp-homeassistant-live.sh` starts in Docker:
 * `TAVI_LIVE_HA=<secrets.json>` names a file with `{ token, username, password }` of a Home Assistant at `TAVI_LIVE_HA_URL`
 * (default http://localhost:18123/api/mcp). A person signs in at it, brings what it has, and switches it. Not in automated runs.
 */

const secretsFile = process.env["TAVI_LIVE_HA"];
const url = new URL(process.env["TAVI_LIVE_HA_URL"] ?? "http://localhost:18123/").origin;
const directories = temporaryDirectories({ prefix: "tavi-ha-home-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

interface Secrets {
  readonly token: string;
  readonly username: string;
  readonly password: string;
}

/** What its own page does once a person has typed their name and password there: the address it leads back to. */
async function signIn(page: string, { username, password }: Secrets): Promise<string> {
  const { searchParams: asked } = new URL(page);
  const [client_id, redirect_uri] = [asked.get("client_id"), asked.get("redirect_uri") ?? ""];
  const post = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
    const answer = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(`${path}: ${String(answer.status)} ${await answer.text()}`);
    return (await answer.json()) as Record<string, unknown>;
  };
  const flow = await post("/auth/login_flow", { client_id, redirect_uri, handler: ["homeassistant", null] });
  const { result } = await post(`/auth/login_flow/${String(flow["flow_id"])}`, { client_id, username, password });
  const back = new URL(redirect_uri);
  back.searchParams.set("code", String(result));
  back.searchParams.set("state", asked.get("state") ?? "");
  return back.href;
}

describe.skipIf(secretsFile === undefined)("the lights and plugs of a Home Assistant (live)", () => {
  it("are here once somebody signed in there and checked the list, and switch both ways", async () => {
    const secrets = JSON.parse(readFileSync(secretsFile as string, "utf8")) as Secrets;
    const headers = { authorization: `Bearer ${secrets.token}`, "content-type": "application/json" };
    const stateThere = async (entity: string): Promise<{ state: string; attributes: Record<string, unknown> }> =>
      (await (await fetch(`${url}/api/states/${entity}`, { headers })).json()) as never;
    const directory = directories.create("owner");
    const owner = await serve(fixtureServeOptions(directory), { dataDirectory: directory, drainDeadlineMs: 2_000 }, capture().io, {
      modelOverride: createFixtureModel({ turns: [{ text: "Sure." }] }),
    });
    running.push(async () => await owner.shutdown("test cleanup"));

    const things = await signInAt(directory, { url, signIn: async (page) => await signIn(page, secrets) }, running, 7);
    const list = async (): Promise<readonly ThingNow[]> => ((await things({ action: "list" })) as ThingsList).things;
    const named = async (name: string): Promise<ThingNow> => {
      const found = (await list()).find((one) => one.name === name);
      if (found === undefined) throw new Error(`no ${name} among ${(await list()).map((one) => one.name).join(", ")}`);
      return found;
    };
    const socket = await named("Outlet 1");
    expect(socket).toMatchObject({ kind: "plug", isNew: true, foreign: true, area: "Hallway" });
    expect(await named("Hallway light")).toMatchObject({ kind: "light", area: "Hallway" });
    // What is no light, plug or sensor stays there.
    expect((await list()).some((one) => one.name === "Front door")).toBe(false);

    const brought = (await things({
      action: "change-all",
      things: [
        { id: (await named("Kitchen light")).id, room: "Kitchen", name: "Worktop" },
        { id: (await named("Hallway light")).id, room: "Hallway" },
        { id: socket.id, room: "Hallway", holds: "other" },
      ],
    })) as ThingsList;
    expect(brought.things.filter(({ isNew }) => isNew !== true)).toHaveLength(3);

    const set = async (what: Omit<Extract<ThingsPayload, { action: "set" }>, "action">): Promise<void> => {
      const { ends } = (await things({ action: "set", ...what })) as ThingsSet;
      expect(ends.map(({ how }) => how)).toEqual(["done"]);
    };
    await set({ thing: "Worktop", trait: "onOff", value: true });
    expect((await stateThere("light.kitchen_light")).state).toBe("on");
    await set({ thing: "Worktop", trait: "level", value: 80 });
    expect((await stateThere("light.kitchen_light")).attributes["brightness"]).toBe(204);
    await set({ id: socket.id, trait: "onOff", value: true });
    expect((await stateThere("switch.power_strip_with_2_sockets_outlet_1")).state).toBe("on");
    // It says what it draws, in the standard's thousandths.
    expect((await named("Outlet 1")).has.find(({ trait }) => trait === "power")?.value).toBeDefined();

    // Somebody switches it there.
    await fetch(`${url}/api/services/switch/turn_off`, {
      method: "POST",
      headers,
      body: JSON.stringify({ entity_id: "switch.power_strip_with_2_sockets_outlet_1" }),
    });
    await waitFor(async () => (await named("Outlet 1")).has.some(({ trait, value }) => trait === "onOff" && value === false));

    const left = (await things({ action: "disconnect" })) as ThingsList;
    expect(left.things).toEqual([]);
    expect(left.homeAssistant).toBeUndefined();
  }, 120_000);
});

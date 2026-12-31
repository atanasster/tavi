import type { AddressInfo } from "node:net";

import type { ThingHears, ThingSecret, ThingValue } from "@tavi/contracts";
import { delay, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";

import { createMatterProvider } from "../src/index.js";

/** How new things are added and what is heard after a lost connection, against a server made here that says what a test has it say. */

const CODE = "34970112332";
const WIFI: ThingSecret = { code: CODE, wifi: { name: "Attic", password: "correct horse" } };
const lamp = (node: number, isOn = false) => ({
  node_id: node,
  available: true,
  attributes: { "0/40/3": "Bulb", "1/29/0": [{ "0": 256, "1": 1 }], "1/29/1": [3, 6, 29], "1/6/0": isOn, "1/3/65532": 0 },
});
const refuses = (code: number, reason: string) => ({ error_code: code, details: "no", reason });
const answers = (result: unknown) => ({ result });
type Said = Readonly<Record<string, unknown>>;

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** `commissions`: what it says to each try of adding, the last of them to all that follow. `isSeen`: the new one is on the network. */
async function server({ hasBluetooth = true, isSeen = false, commissions = [answers(lamp(7))] as readonly (Said | Promise<Said>)[] } = {}) {
  const asked: { readonly command: string; readonly args: Said }[] = [];
  const sockets = new Set<WebSocket>();
  const state = { nodes: [lamp(1)], after: undefined as Said | undefined };
  let tries = 0;
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  wss.on("connection", (socket) => {
    sockets.add(socket);
    const says = (what: Said): void => socket.send(JSON.stringify(what));
    says({ schema_version: 11 });
    socket.on("message", (data) => {
      const { message_id, command, args } = JSON.parse(String(data)) as { message_id: string; command: string; args: Said };
      asked.push({ command, args });
      const now = (): Said | Promise<Said> => {
        if (command === "start_listening") return answers(state.nodes);
        if (command === "server_info") return answers({ bluetooth_enabled: hasBluetooth });
        if (command === "parse_onboarding_payload") return answers({ type: "manual", short_discriminator: 15 });
        if (command === "discover_commissionable_nodes") return answers(isSeen ? [{ long_discriminator: 3840 }] : []);
        if (command.startsWith("commission_")) return commissions[Math.min(tries++, commissions.length - 1)] ?? answers(null);
        return answers(null);
      };
      const what = now();
      if (what instanceof Promise) return void what.then((later) => says({ message_id, ...later }));
      says({ message_id, ...what });
      // In the same breath as its answer.
      if (command === "start_listening" && state.after !== undefined) says(state.after);
      return undefined;
    });
  });
  stops.push(() => {
    for (const socket of sockets) socket.terminate();
    wss.close();
  });
  const provider = createMatterProvider({
    ...{ server: "attic", at: { url: `ws://127.0.0.1:${String((wss.address() as AddressInfo).port)}/ws` } },
    ...{ againMs: 5, addMs: 100 },
  });
  const values: ThingValue[] = [];
  const heard: string[] = [];
  const says = (what: string) => (id: string) => void heard.push(`${what} ${id}`);
  const hears: ThingHears = {
    ...{ senses: () => undefined, unsure: () => undefined, pressed: () => undefined, away: says("away"), gone: says("gone") },
    ...{ down: () => void heard.push("down"), back: () => void heard.push("back") },
    thing: ({ id }) => void heard.push(`thing ${id}`),
    value: (_at, value) => void values.push(value),
  };
  const controller = new AbortController();
  const ran = provider.start(hears, controller.signal);
  stops.push(async () => (controller.abort(), await ran));
  const commands = () => asked.map(({ command }) => command).filter((one) => !/^(start_listening|parse|discover)/u.test(one));
  const add = async (secret: ThingSecret = { code: CODE }, signal = new AbortController().signal) =>
    await provider.add(secret, () => undefined, signal);
  return { provider, asked, commands, sockets, state, values, heard, add };
}

describe("a new thing", () => {
  it("is given the Wi-Fi for as long as it is added, and it is taken back whatever became of it", async () => {
    const good = await server();
    expect(await good.add(WIFI)).toMatchObject({ ok: true, things: [{ id: "matter:attic/7" }], byWifi: true });
    const steps = ["server_info", "set_wifi_credentials", "commission_with_code", "remove_wifi_credentials"];
    expect(good.commands()).toEqual(steps);
    expect(good.asked.find(({ command }) => command === "commission_with_code")?.args).toMatchObject({ network_only: false });

    const bad = await server({ commissions: [refuses(1, "invalid-payload")] });
    expect(await bad.add(WIFI)).toEqual({ ok: false, stage: "finding", why: "badCode" });
    expect(bad.commands()).toEqual(steps);
  });

  it("that was on the network already came by no Wi-Fi, whatever it was given", async () => {
    const { add } = await server({ isSeen: true });
    expect(await add(WIFI)).not.toHaveProperty("byWifi");
    expect(await (await server()).add()).not.toHaveProperty("byWifi");
  });

  it("that a phone put on the network is let in by its number there, tried once more, and said not to be found where nothing answers", async () => {
    const handed = { handed: { passcode: 20_202_021, address: "192.168.1.40" } };
    const { add, asked } = await server({ commissions: [refuses(1, "other"), answers(lamp(7))] });
    expect(await add(handed)).toMatchObject({ ok: true });
    const said = asked.filter(({ command }) => /^(commission|parse|discover)/u.test(command));
    const args = { setup_pin_code: 20_202_021, filter_type: 0, ip_addr: "192.168.1.40", discovery_timeout_s: 30 };
    expect(said).toEqual(Array.from({ length: 2 }, () => ({ command: "commission_on_network", args })));
    const nowhere = await server({ commissions: [refuses(1, "not-discovered")] });
    expect(await nowhere.add(handed)).toEqual({ ok: false, stage: "finding", why: "notFound" });
  });

  it("is given no Wi-Fi where it could not be reached to take it", async () => {
    const { add, commands } = await server({ hasBluetooth: false });
    expect(await add(WIFI)).toEqual({ ok: false, stage: "finding", why: "noBluetooth" });
    expect(commands()).toEqual(["server_info", "remove_wifi_credentials"]);
  });

  it("is tried once more where the server says that it did not work, and no more than that", async () => {
    const second = await server({ commissions: [refuses(1, "other"), answers(lamp(7))] });
    expect(await second.add()).toMatchObject({ ok: true });
    const never = await server({ commissions: [refuses(1, "not-discovered")] });
    expect(await never.add()).toEqual({ ok: false, stage: "finding", why: "notFound" });
    expect(never.commands()).toEqual(["commission_with_code", "commission_with_code"]);
  });

  it("that comes in after it was stopped is let go of, and the next waits for that", async () => {
    const { promise, resolve } = Promise.withResolvers<Said>();
    const { add, commands, heard } = await server({ commissions: [promise, answers(lamp(8))] });
    const controller = new AbortController();
    const first = add({ code: CODE }, controller.signal);
    await waitFor(() => commands().includes("commission_with_code"), 2_000);
    controller.abort();
    expect(await first).toMatchObject({ ok: false, why: "stopped" });
    const next = add();
    await delay(20);
    expect(commands()).toEqual(["commission_with_code"]);
    resolve(answers(lamp(7)));
    expect(await next).toMatchObject({ ok: true, things: [{ id: "matter:attic/8" }] });
    expect(commands()).toEqual(["commission_with_code", "remove_node", "commission_with_code"]);
    expect(heard).toContain("thing matter:attic/7");
  });

  it("of a pack comes by its own code of the one that is on it, and those that did not are counted", async () => {
    const pack = { code: "MT:AAAAAAAAAAAAAAAAAAA*BBBBBBBBBBBBBBBBBBB*CCCCCCCCCCCCCCCCCCC" };
    const refused = refuses(1, "not-discovered");
    const { add, asked } = await server({ commissions: [answers(lamp(7)), refused, refused, answers(lamp(9))] });
    expect(await add(pack)).toMatchObject({ ok: true, things: [{ id: "matter:attic/7" }, { id: "matter:attic/9" }], missing: 1 });
    const codes = asked.flatMap(({ command, args }) => (command === "commission_with_code" ? [String(args["code"])[3]] : []));
    expect(codes).toEqual(["A", "B", "B", "C"]);
    const none = await server({ commissions: [refused] });
    expect(await none.add(pack)).toEqual({ ok: false, stage: "finding", why: "notFound" });
  });

  it("of a pack that is added again is not looked for where it is in the home, nor counted as one that did not come", async () => {
    const pack = { code: "MT:AAAAAAAAAAAAAAAAAAA*BBBBBBBBBBBBBBBBBBB" };
    const refused = refuses(1, "not-discovered");
    const { add, asked } = await server({ commissions: [answers(lamp(7)), refused, refused, answers(lamp(9))] });
    expect(await add(pack)).toMatchObject({ things: [{ id: "matter:attic/7" }], missing: 1 });
    const again = await add(pack);
    expect(again).toMatchObject({ ok: true, things: [{ id: "matter:attic/7" }, { id: "matter:attic/9" }] });
    expect(again).not.toHaveProperty("missing");
    const codes = asked.flatMap(({ command, args }) => (command === "commission_with_code" ? [String(args["code"])[3]] : []));
    expect(codes).toEqual(["A", "B", "B", "B"]);
  });

  it("of a pack that is stopped with none of it there is stopped, whatever became of the first", async () => {
    const refused = refuses(1, "not-discovered");
    const { add, commands } = await server({ commissions: [refused, refused, new Promise<Said>(() => undefined)] });
    const controller = new AbortController();
    const adding = add({ code: "MT:AAAAAAAAAAAAAAAAAAA*BBBBBBBBBBBBBBBBBBB" }, controller.signal);
    await waitFor(() => commands().length === 3, 2_000);
    controller.abort();
    expect(await adding).toMatchObject({ ok: false, why: "stopped" });
  });

  it("of a pack that came before it was stopped is there, and no other is begun", async () => {
    const { promise } = Promise.withResolvers<Said>();
    const { add, commands } = await server({ commissions: [answers(lamp(7)), promise] });
    const controller = new AbortController();
    const adding = add({ code: "MT:AAAAAAAAAAAAAAAAAAA*BBBBBBBBBBBBBBBBBBB*CCCCCCCCCCCCCCCCCCC" }, controller.signal);
    await waitFor(() => commands().length === 2, 2_000);
    controller.abort();
    expect(await adding).toMatchObject({ ok: true, things: [{ id: "matter:attic/7" }], missing: 2 });
    expect(commands()).toHaveLength(2);
  });

  it("that nobody waits for any longer is not tried beside itself", async () => {
    const { add, commands } = await server({ commissions: [new Promise<Said>(() => undefined)] });
    expect(await add()).toEqual({ ok: false, stage: "finding", why: "failed" });
    expect(commands()).toEqual(["commission_with_code"]);
  });
});

describe("what a server says", () => {
  it("in one breath with all that it has is not lost", async () => {
    const { state, sockets, values } = await server();
    await waitFor(() => values.length === 1, 2_000);
    state.after = { event: "attribute_updated", data: [1, "1/6/0", true] };
    for (const socket of sockets) socket.terminate();
    await waitFor(() => values.at(-1) === true, 2_000);
  });

  it("is heard anew after a lost connection, and what it has no more is gone", async () => {
    const { state, sockets, heard } = await server();
    await waitFor(() => heard.includes("thing matter:attic/1"), 2_000);
    state.nodes = [lamp(2)];
    for (const socket of sockets) socket.terminate();
    await waitFor(() => heard.includes("gone matter:attic/1"), 2_000);
    expect(heard.slice(2)).toEqual(["down", "back", "thing matter:attic/2", "gone matter:attic/1"]);
  });
});

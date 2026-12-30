import { createHash, X509Certificate } from "node:crypto";

import {
  JoinTicketSchema,
  TaviError,
  type BoardCable,
  type DoorAsked,
  type DoorName,
  type DoorPayload,
  type DoorState,
  type DoorStatus,
} from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import type { IpcConnection } from "@tavi/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { openDoor, type DoorAsker, type DoorOptions } from "../../src/features/door/owner.js";
import type { AskedUnit } from "../../src/features/join/askers.js";
import { hostCaller } from "../../src/features/people/caller.js";
import { household } from "../support/link-client.js";

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

const HOST: DoorAsker = { caller: hostCaller(false) };

/** The part of a registry that is of no board and no unit. */
const NO_DEVICES: NonNullable<DoorOptions["devices"]> = {
  get: () => undefined,
  list: () => [],
  admit: async () => expect.fail("no board is let in here"),
  recognise: async () => undefined,
  arrivedOn: async () => undefined,
  comesOnCable: async () => undefined,
  wasHere: async () => {},
  awaits: async () => expect.fail("no unit joins here"),
  waitingUnit: async () => undefined,
  describeUnit: async () => undefined,
  units: async () => [],
  controllerChecked: async () => ({}),
  trusts: async () => {},
  trusting: async () => [],
  saidGone: async () => [],
  released: async () => false,
  left: async () => {},
  onSettled: () => () => {},
  onChange: () => () => {},
};

/** What units know a server by: ids and digests, of nothing a person would read. */
const KNOWN = {
  server: expect.stringMatching(/^[0-9a-f]{16}$/),
  name: expect.stringMatching(/^Tavi [0-9A-F]{4}$/),
  root: expect.stringMatching(/^[0-9a-f]{64}$/),
};

/** An owner's door over settings and a store a test can look into. */
async function owner(
  devices?: DoorOptions["devices"],
  clock = { ms: Date.parse("2027-01-01T00:00:00Z") },
  asks?: DoorOptions["asks"],
  reveals?: DoorOptions["reveals"],
) {
  const settings = new Map<string, string>();
  const secrets = new Map<string, string>();
  const net = { address: "192.168.1.20", listable: true };
  const errors: string[] = [];
  const reads = { fail: false };
  const options: DoorOptions = {
    settings: { get: async (key) => settings.get(key), set: async (key, value) => void settings.set(key, value) },
    secrets: {
      getSecret: async (ref) => {
        if (reads.fail) throw new Error("busy");
        return secrets.get(ref) ?? null;
      },
      setSecret: async (ref, secret) => void secrets.set(ref, secret),
    },
    now: () => new Date(clock.ms),
    newId: (prefix) => `${prefix}-1`,
    folderOf: (id) => `/devices/${id}`,
    onError: (message) => errors.push(message),
    host: {
      interfaces: () => {
        if (!net.listable) throw new Error("no interfaces");
        return { en0: [{ address: net.address, internal: false } as never] };
      },
      hostname: () => "study",
    },
    lookEveryMs: 5,
    ...(devices === undefined ? {} : { devices }),
    ...(asks === undefined ? {} : { asks }),
    ...(reveals === undefined ? {} : { reveals }),
  };
  const open = async () => {
    const door = await openDoor(options);
    running.push(door.close);
    return door;
  };
  const door = await open();
  const ask = async <T>(payload: DoorPayload, from = HOST): Promise<T> => {
    const answer = await door.command(payload, from);
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result as T;
  };
  return { settings, secrets, reads, net, errors, open, door, ask };
}

/** A `tavi door serve`'s connection, and how often it was told that something changed. */
function watcher(told: { changed: number; heard?: boolean; leave?: () => void }): DoorAsker {
  const connection = {
    createSubscription: () => undefined,
    sendDoorChanged: () => {
      told.changed += 1;
      return told.heard !== false;
    },
    onClose: (listener: () => void) => void (told.leave = listener),
  } as unknown as IpcConnection;
  return { ...HOST, connection, requestId: "r1" };
}

const publicKey = household().publicKey.toString("base64");

describe("the door's settings", () => {
  it("is turned off and on by a page where a terminal set it to listen", async () => {
    const { ask, door } = await owner();
    await ask({ action: "on", listen: ["192.168.1.20"], port: 9555 });
    await door.turn(false);
    expect(await ask<DoorStatus>({ action: "status" })).toMatchObject({ on: false });
    await door.turn(true);
    expect(await ask<DoorStatus>({ action: "status" })).toMatchObject({ on: true, port: 9555, listen: ["192.168.1.20"] });
    expect(door.listening()).toEqual({ open: [], port: 9555 });
  });

  it("is off until it is turned on, and keeps where it is to listen", async () => {
    const { ask, open } = await owner();
    expect(await ask<DoorStatus>({ action: "status" })).toEqual({
      on: false,
      port: 9443,
      listen: "auto",
      addresses: [],
      open: [],
      running: false,
    });
    expect(await ask<DoorState>({ action: "state" })).toEqual({ revision: 0, cables: [], devices: [], controllers: [] });
    await ask({ action: "on", listen: ["192.168.1.20"], port: 9500 });
    await ask({ action: "off" });
    expect(await ask<DoorStatus>({ action: "on" })).toMatchObject({ on: true, port: 9500, listen: ["192.168.1.20"] });
    // An owner that starts again finds it as it was left.
    const again = await (await open()).command({ action: "state" }, HOST);
    expect(again).toEqual({
      ok: true,
      result: { revision: 0, reach: { port: 9500, addresses: ["192.168.1.20"], known: KNOWN }, cables: [], devices: [], controllers: [] },
    });
  });

  it("lists itself under a name made of its id, until a person chooses another", async () => {
    const { ask, open, door, settings } = await owner();
    const made = await ask<DoorName>({ action: "name" });
    expect(made).toEqual({ name: `Tavi ${(settings.get("door.id") ?? "").slice(0, 4).toUpperCase()}`, given: false });
    expect(await ask<DoorName>({ action: "name", name: " Вкъщи " })).toEqual({ name: "Вкъщи", given: true });
    await ask({ action: "on" });
    expect(await ask<DoorState>({ action: "state" })).toMatchObject({ reach: { known: { name: "Вкъщи" } } });
    for (const name of ["", "x".repeat(33), "ж".repeat(17), "two\nlines"])
      expect(await door.command({ action: "name", name }, HOST)).toMatchObject({
        error: { code: "INVALID_INPUT", i18n: { key: "error.door.badName", params: { bytes: "32" } } },
      });
    expect(await (await open()).command({ action: "name" }, HOST)).toEqual({ ok: true, result: { name: "Вкъщи", given: true } });
    expect(await ask<DoorName>({ action: "name", name: null })).toEqual(made);
    expect(await ask<DoorState>({ action: "state" })).toMatchObject({ reach: { known: { name: made.name } } });
  });

  it("says to a page what a new device finds it by, and where, and is renamed there", async () => {
    const { ask, door } = await owner();
    const { name } = await ask<DoorName>({ action: "name" });
    expect(await door.server()).toEqual({ ok: true, result: { name, given: false, door: "off", port: 9443, addresses: [] } });
    await ask({ action: "on" });
    expect(await door.server("Our home")).toEqual({
      ok: true,
      result: { name: "Our home", given: true, door: "unheard", port: 9443, addresses: ["192.168.1.20"] },
    });
    expect(await ask<DoorName>({ action: "name" })).toEqual({ name: "Our home", given: true });
    expect(await door.server("two\nlines")).toMatchObject({ error: { code: "INVALID_INPUT", i18n: { key: "error.door.badName" } } });
    expect(await door.server(null)).toMatchObject({ result: { name, given: false } });
  });

  it("tells whoever listens for it that the name changed", async () => {
    const { ask } = await owner();
    const told = { changed: 0 };
    const serving = watcher(told);
    await ask({ action: "watch" }, serving);
    const named = ask<DoorName>({ action: "name", name: "Home" });
    await waitFor(() => told.changed === 1);
    await ask({ action: "serving", revision: 1, addresses: [] }, serving);
    expect(await named).toEqual({ name: "Home", given: true });
  });

  it("tells a unit that asks to be added who this is and what came of it, while the door is on", async () => {
    const called: unknown[] = [];
    const answers: AskedUnit[] = [{}, { refused: "declined" }, { nonce: "b2".repeat(32) }];
    const { ask, door } = await owner(undefined, undefined, async (unit) => {
      called.push(unit);
      return answers.shift() ?? {};
    });
    const asks = { action: "asks", unit: "0a".repeat(16), address: "192.168.1.40", port: 80 } as const;
    expect(await door.command(asks, HOST)).toMatchObject({ error: { i18n: { key: "error.door.off" } } });
    expect(called).toEqual([]);
    await ask({ action: "on" });
    const { server, name } = KNOWN;
    expect(await ask<DoorAsked>(asks)).toEqual({ server, name });
    expect(await ask<DoorAsked>(asks)).toEqual({ server, name, refused: "declined" });
    expect(called[0]).toEqual({ unit: asks.unit, address: asks.address, port: 80 });
    const commit = "5c".repeat(32);
    expect(await ask<DoorAsked>({ ...asks, commit })).toEqual({ server, name, nonce: "b2".repeat(32) });
    expect(called[2]).toEqual({ unit: asks.unit, address: asks.address, port: 80, commit });
  });

  it("has the number of such a unit made with this server's id and the certificate it was shown, while the door is on", async () => {
    const said: unknown[] = [];
    const reveals: DoorOptions["reveals"] = async (value) => said.push(value) === 1;
    const { ask, door } = await owner(undefined, undefined, undefined, reveals);
    const from = { unit: "0a".repeat(16), address: "192.168.1.40", port: 80, nonce: "a1".repeat(32) };
    const reveal = { action: "reveal", ...from, certificate: Buffer.from("shown").toString("base64") } as const;
    expect(await door.command(reveal, HOST)).toMatchObject({ error: { i18n: { key: "error.door.off" } } });
    await ask({ action: "on" });
    expect(await ask(reveal)).toEqual({ numbered: true });
    expect(await ask(reveal)).toEqual({ numbered: false });
    expect(said).toEqual([1, 2].map(() => ({ ...from, server: KNOWN.server, certificate: Buffer.from("shown") })));
  });

  it("is off when what was stored cannot be read", async () => {
    const { settings, open } = await owner();
    settings.set("door.on", "maybe").set("door.name", "x".repeat(99)).set("door.listen", "{").set("door.port", "99999");
    const answer = await (await open()).command({ action: "status" }, HOST);
    expect(answer).toMatchObject({ result: { on: false, listen: "auto", port: 9443 } });
  });

  it("listens at no address the internet reaches, and at no every-address", async () => {
    const { ask, door } = await owner();
    for (const address of ["0.0.0.0", "::", "203.0.113.7"])
      expect(await door.command({ action: "on", listen: ["192.168.1.20", address] }, HOST)).toMatchObject({
        error: { code: "INVALID_INPUT", i18n: { key: "error.door.notPrivate", params: { address } } },
      });
    expect(await ask<DoorStatus>({ action: "status" })).toMatchObject({ on: false });
    // A board simulated on this computer.
    expect(await ask<DoorStatus>({ action: "on", listen: ["127.0.0.1"] })).toMatchObject({ addresses: ["127.0.0.1"] });
  });

  it("is no page's to turn on, to watch or to have a certificate from", async () => {
    const { door } = await owner();
    const board = { client: "ear", tokenSha256: "0".repeat(64) };
    for (const payload of [
      { action: "on" },
      { action: "watch" },
      { action: "certificate", publicKey },
      { action: "root" },
      { action: "renew" },
      { action: "name", name: "Home" },
      { action: "asks", unit: "0a".repeat(16), address: "192.168.1.40", port: 80 },
      { action: "reveal", unit: "0a".repeat(16), address: "192.168.1.40", port: 80, nonce: "a1".repeat(32), certificate: "" },
      { action: "pair", code: "123456", ...board },
      { action: "credential", ...board },
    ] as const)
      expect(await door.command(payload, { caller: hostCaller(true) })).toMatchObject({ error: { code: "NOT_AUTHORIZED" } });
  });

  it("tells whoever listens for it of every change, waits for them, and says where they listen", async () => {
    const { ask, door, net, errors } = await owner();
    const told = { changed: 0 };
    const serving = watcher(told);
    expect(await ask({ action: "watch" }, serving)).toEqual({ subscriptionId: "door-watch-1" });
    await ask({ action: "serving", revision: 0, addresses: [] }, serving);
    const turnedOn = ask<DoorStatus>({ action: "on" });
    await waitFor(() => told.changed === 1);
    // Whoever turned it on waits for the door, which has these to ask first.
    expect(await ask<DoorState>({ action: "state" })).toMatchObject({ reach: { known: KNOWN } });
    await ask({ action: "certificate", publicKey }, serving);
    await ask({ action: "serving", revision: 1, addresses: ["192.168.1.20"] }, serving);
    expect(await turnedOn).toMatchObject({ running: true, addresses: ["192.168.1.20"], open: ["192.168.1.20"] });
    // This computer moved to another network.
    net.address = "10.0.0.7";
    await waitFor(() => told.changed === 2);
    expect(await ask<DoorState>({ action: "state" })).toEqual({
      revision: 2,
      reach: { port: 9443, addresses: ["10.0.0.7"], known: KNOWN },
      cables: [],
      devices: [],
      controllers: [],
    });
    expect(await ask<DoorStatus>({ action: "status" })).toMatchObject({ open: [] });
    net.listable = false;
    await waitFor(() => told.changed === 3);
    expect(errors).toEqual(["could not list this computer's network addresses"]);
    expect(await door.command({ action: "watch" }, HOST)).toMatchObject({ error: { code: "UNAVAILABLE" } });
  });
});

describe("a board that pairs", () => {
  /** A registry that keeps nothing: `fails` is what stops it from letting a board in. */
  const registry = () => {
    const state = { fails: true, listed: true, admitted: [] as string[] };
    const devices: NonNullable<DoorOptions["devices"]> = {
      ...NO_DEVICES,
      get: () => (state.listed ? ({ id: "hall" } as never) : undefined),
      admit: async (id, part) => {
        if (state.fails) throw new TaviError("CONFLICT", "a device is made of at most 8 boards");
        state.admitted.push(`${id}/${part}`);
        return { id } as never;
      },
    };
    return { state, devices };
  };
  const tokenSha256 = "a".repeat(64);

  it("may give its code again when it could not be let in, while its device is there", async () => {
    const { state, devices } = registry();
    const { door, ask } = await owner(devices);
    expect(door.pair("hall")).toMatchObject({ error: { code: "CONFLICT" } });
    await ask({ action: "on" });
    const given = door.pair("hall");
    if (!given.ok) throw new Error(given.error.message);
    expect(given.result).toMatchObject({ port: 9443, addresses: ["192.168.1.20"], running: false });
    const pair = { action: "pair", client: "ear", code: given.result.code, tokenSha256 } as const;
    expect(await door.command(pair, HOST)).toMatchObject({ error: { code: "CONFLICT", message: "a device is made of at most 8 boards" } });
    state.fails = false;
    expect(await ask(pair)).toEqual({ admitted: { deviceId: "hall", part: "ear", folder: "/devices/hall" } });
    expect(await ask(pair)).toEqual({});
    expect(state.admitted).toEqual(["hall/ear"]);
  });

  it("is not let in by a code whose device was taken out meanwhile", async () => {
    const { state, devices } = registry();
    const { door, ask } = await owner(devices);
    await ask({ action: "on" });
    const given = door.pair("hall");
    if (!given.ok) throw new Error(given.error.message);
    const pair = { action: "pair", client: "ear", code: given.result.code, tokenSha256 } as const;
    state.listed = false;
    expect(await door.command(pair, HOST)).toMatchObject({ ok: false });
    state.fails = false;
    expect(await ask(pair)).toEqual({});
  });
});

describe("a unit that joins", () => {
  const unit = { id: "0a".repeat(16), kind: "bench", store: "open" } as const;
  const join = { action: "join", client: "coach", board: "esp32-s3", unit, tokenSha256: "b".repeat(64) } as const;
  const ticketOf = async (door: Awaited<ReturnType<typeof owner>>["door"], client?: string) => {
    const made = await door.ticket(client);
    if (!made.ok) throw new Error(made.error.message);
    return made.result;
  };

  it("is given whom to trust, whom to look for and one way in, while the door is on", async () => {
    const { door, ask, settings } = await owner(NO_DEVICES);
    expect(await door.ticket()).toMatchObject({ error: { code: "CONFLICT" } });
    await ask({ action: "on" });
    expect(await door.ticket("a coach")).toMatchObject({ error: { code: "INVALID_INPUT" } });
    const { ticket, expiresAt, running: serves } = await ticketOf(door, "coach");
    expect(JoinTicketSchema.parse(ticket)).toEqual(ticket);
    expect(ticket).toMatchObject({ client: "coach", hint: "192.168.1.20:9443", server: settings.get("door.id") });
    expect([expiresAt, serves]).toEqual(["2027-01-01T00:10:00.000Z", false]);
    const { root } = await ask<{ root: string }>({ action: "root" });
    expect(new X509Certificate(Buffer.from(ticket.root, "base64")).fingerprint256).toBe(new X509Certificate(root).fingerprint256);
    const other = (await ticketOf(door)).ticket;
    expect(other).toMatchObject({ server: ticket.server, root: ticket.root, client: expect.stringMatching(/^board-[0-9a-f]{6}$/) });
    expect(other.token).not.toBe(ticket.token);
  });

  it("waits once with a ticket, which is still good when it could not be let in", async () => {
    const state = { full: true, came: [] as string[] };
    const { door, ask } = await owner({
      ...NO_DEVICES,
      awaits: async ({ unit: { id }, tokenSha256 }) => {
        if (state.full) throw new TaviError("CONFLICT", "at most 8 units wait at once");
        state.came.push(tokenSha256);
        return { id } as never;
      },
      waitingUnit: async (tokenSha256) => (state.came.includes(tokenSha256) ? ({ id: unit.id } as never) : undefined),
    });
    await ask({ action: "on" });
    const { token: ticket } = (await ticketOf(door)).ticket;
    expect(await door.command({ ...join, ticket }, HOST)).toMatchObject({ error: { code: "CONFLICT" } });
    state.full = false;
    expect(await ask({ ...join, ticket })).toEqual({ waits: { unitId: unit.id } });
    expect(await ask({ ...join, ticket })).toEqual({});
    expect(await ask({ action: "credential", client: "coach", tokenSha256: join.tokenSha256 })).toEqual({ waits: { unitId: unit.id } });
    await ask({ action: "off" });
    expect(await door.command({ ...join, ticket }, HOST)).toMatchObject({ error: { code: "CONFLICT" } });
  });

  it("is known though it is let in while it is asked about", async () => {
    let waits = true;
    const { ask } = await owner({
      ...NO_DEVICES,
      get: () => ({ id: "hall", parts: [{ part: "coach", unitId: unit.id }] }) as never,
      waitingUnit: async () => {
        const found = waits ? ({ id: unit.id } as never) : undefined;
        waits = false;
        return found;
      },
      recognise: async () => {
        const found = waits ? undefined : { deviceId: "hall", part: "coach" };
        waits = false;
        return found;
      },
    });
    const credential = { action: "credential", client: "coach", tokenSha256: join.tokenSha256 } as const;
    expect(await ask(credential)).toEqual({ waits: { unitId: unit.id } });
    expect(await ask(credential)).toMatchObject({ admitted: { deviceId: "hall" } });
  });

  it("is known by its token as a board, whatever its image calls itself; a board with no id of its own only by its name", async () => {
    const parts = [
      { part: "bench", unitId: unit.id },
      { part: "ear", unitId: null },
    ];
    let part = "bench";
    const { ask } = await owner({
      ...NO_DEVICES,
      get: () => ({ id: "hall", parts }) as never,
      recognise: async () => ({ deviceId: "hall", part }),
    });
    const credential = { action: "credential", client: "coach", tokenSha256: join.tokenSha256 } as const;
    expect(await ask(credential)).toEqual({ admitted: { deviceId: "hall", part: "bench", folder: "/devices/hall" } });
    part = "ear";
    expect(await ask(credential)).toEqual({});
  });

  it("is told that it was let go, and says that it is reset", async () => {
    const left: string[] = [];
    const { ask } = await owner({
      ...NO_DEVICES,
      released: async (tokenSha256) => tokenSha256 === join.tokenSha256,
      recognise: async () => expect.fail("it is no part of a device"),
      left: async (tokenSha256) => void left.push(tokenSha256),
    });
    expect(await ask({ action: "credential", client: "coach", tokenSha256: join.tokenSha256 })).toEqual({ released: true });
    // Let go between the owner's two looks.
    let looks = 0;
    const late = await owner({ ...NO_DEVICES, released: async () => (looks += 1) > 1 });
    expect(await late.ask({ action: "credential", client: "coach", tokenSha256: join.tokenSha256 })).toEqual({ released: true });
    expect(await ask({ action: "left", tokenSha256: join.tokenSha256 })).toEqual({});
    expect(left).toEqual([join.tokenSha256]);
  });
});

describe("a new root", () => {
  const household = {
    id: "hall",
    parts: [
      { part: "ear", cable: null, goneAt: null },
      // It was reset, and trusts nobody any more.
      { part: "eye", cable: null, goneAt: "2026-12-01T00:00:00.000Z" },
      { part: "uno", cable: { port: "/dev/ttyACM0", baud: 115_200 }, goneAt: null },
    ],
  };

  it("takes the old one's place once every board trusts it, or when a person says so all the same", async () => {
    const trusted = new Map<string, string>();
    const waits: { id: string; cable: BoardCable | null }[] = [
      { id: "0a".repeat(16), cable: null },
      // It has no root to be given another.
      { id: "0b".repeat(16), cable: { port: "/dev/ttyACM1", baud: 115_200 } },
    ];
    const { door, ask } = await owner({
      ...NO_DEVICES,
      list: () => [household] as never,
      units: async () => waits as never,
      // It said so itself.
      saidGone: async () => [{ deviceId: "hall", part: "eye" }],
      trusts: async (tokenSha256, root) => void trusted.set(tokenSha256 === "e".repeat(64) ? "hall/ear" : "", root),
      trusting: async (root) =>
        [...trusted]
          .filter(([, one]) => one === root)
          .map(([name]) => ({ deviceId: name.split("/")[0] ?? "", part: name.split("/")[1] ?? "" })),
    });
    await ask({ action: "on" });
    const known = async () => (await ask<DoorState>({ action: "state" })).reach?.known;
    expect(await door.command({ action: "renew", finish: true }, HOST)).toMatchObject({ error: { i18n: { key: "error.door.noNewRoot" } } });
    const before = await known();
    const old = await ask<{ root: string }>({ action: "root" });
    const missing = ["hall/ear", "0a".repeat(16)];
    expect(await ask({ action: "renew" })).toEqual({ finished: false, trusting: [], missing, state: "unheard" });
    const offered = await known();
    expect(offered).toEqual({ ...before, next: expect.any(String) });
    // Asked again it is the same one; and until it is in force the old one signs.
    await ask({ action: "renew" });
    expect(await known()).toEqual(offered);
    expect(await ask({ action: "root" })).toEqual(old);
    const made = await door.ticket();
    const ticket = made.ok ? made.result.ticket.token : "";

    const next = createHash("sha256")
      .update(Buffer.from(offered?.next ?? "", "base64"))
      .digest("hex");
    await ask({ action: "trusts", tokenSha256: "e".repeat(64), root: next });
    expect(await door.command({ action: "renew", finish: true }, HOST)).toMatchObject({
      error: { i18n: { key: "error.door.rootUntrusted", params: { boards: "0a0a0a0a" } } },
    });
    waits.length = 0;
    expect(await ask({ action: "renew", finish: true })).toMatchObject({ finished: true, trusting: ["hall/ear"], missing: [] });
    expect(await known()).toEqual({ ...before, root: next });
    const { certificate, root } = await ask<{ certificate: string; root: string }>({ action: "certificate", publicKey });
    expect(new X509Certificate(certificate).checkIssued(new X509Certificate(root))).toBe(true);
    expect(root).not.toBe(old.root);
    // A ticket names the root it was made with.
    const unit = { id: "0c".repeat(16), kind: "bench", store: "open" } as const;
    expect(await ask({ action: "join", client: "coach", board: "esp32", unit, ticket, tokenSha256: "b".repeat(64) })).toEqual({});

    await ask({ action: "renew" });
    expect(await ask({ action: "renew", finish: true, force: true })).toMatchObject({
      finished: true,
      trusting: [],
      missing: ["hall/ear"],
    });
  });

  it("counts a board that somebody else may have said is gone, until it said so itself", async () => {
    const gone = { part: "ear", cable: null, goneAt: "2026-12-26T10:00:00.000Z" };
    const said: { deviceId: string; part: string }[] = [];
    const { door, ask } = await owner({
      ...NO_DEVICES,
      list: () => [{ id: "hall", parts: [gone] }] as never,
      saidGone: async () => said,
    });
    await ask({ action: "on" });
    expect(await ask({ action: "renew" })).toMatchObject({ missing: ["hall/ear"] });
    expect(await door.command({ action: "renew", finish: true }, HOST)).toMatchObject({
      error: { i18n: { key: "error.door.rootUntrusted", params: { boards: "hall/ear" } } },
    });
    said.push({ deviceId: "hall", part: "ear" });
    expect(await ask({ action: "renew", finish: true })).toMatchObject({ finished: true, missing: [] });
  });

  it("is said to be unknown, once, while it cannot be read, and is what it was after", async () => {
    const { ask, errors, reads } = await owner(NO_DEVICES);
    await ask({ action: "on" });
    const known = async () => (await ask<DoorState>({ action: "state" })).reach?.known;
    const before = await known();
    reads.fail = true;
    expect([await known(), await known()]).toEqual([undefined, undefined]);
    expect(errors).toEqual(["could not read what the door shows to boards"]);
    reads.fail = false;
    expect(await known()).toEqual(before);
  });

  it("needs the owner that knows the boards", async () => {
    const { door } = await owner();
    expect(await door.command({ action: "renew" }, HOST)).toMatchObject({ error: { code: "UNAVAILABLE" } });
  });
});

describe("a board on a cable", () => {
  it("is named to the door by its port, whether the door is on or off, and let in while it is one", async () => {
    const cable = { port: "/dev/ttyACM0", baud: 115_200 };
    const hall = {
      id: "hall",
      parts: [
        { part: "uno", cable },
        { part: "ear", cable: null },
      ],
    };
    const { ask } = await owner({
      ...NO_DEVICES,
      get: () => hall as never,
      list: () => [hall as never],
      arrivedOn: async (port) => (port === cable.port ? { deviceId: "hall", part: "uno" } : undefined),
    });
    const cables = [{ ...cable, board: "hall/uno" }];
    expect(await ask<DoorState>({ action: "state" })).toEqual({ revision: 0, cables, devices: ["hall"], controllers: [] });
    await ask({ action: "on" });
    expect(await ask<DoorState>({ action: "state" })).toMatchObject({ reach: { port: 9443 }, cables });
    expect(await ask({ action: "plugged", port: cable.port, client: "uno", board: "uno-r3" })).toEqual({
      admitted: { deviceId: "hall", part: "uno", folder: "/devices/hall" },
    });
    expect(await ask({ action: "plugged", port: "/dev/ttyACM1", client: "uno", board: "uno-r3" })).toEqual({});
    // Of two doors one reads the ports: each would get a part of what a board says. The other does once that one is gone.
    const told: Parameters<typeof watcher>[0][] = [{ changed: 0 }, { changed: 0 }];
    const [first, second] = told.map((one) => watcher(one));
    if (first === undefined || second === undefined) return expect.fail();
    for (const from of [first, second]) await ask({ action: "watch" }, from);
    expect(await ask<DoorState>({ action: "state" }, first)).toMatchObject({ cables });
    expect(await ask<DoorState>({ action: "state" }, second)).toMatchObject({ cables: [] });
    told[0]?.leave?.();
    expect(told.map(({ changed }) => changed)).toEqual([0, 1]);
    expect(await ask<DoorState>({ action: "state" }, second)).toMatchObject({ cables });
  });
});

describe("a board that another carries", () => {
  it("is among the new ones for a minute after it last said who it is, and while the other is there", async () => {
    const clock = { ms: Date.parse("2027-01-01T00:00:00Z") };
    let parts = [{ part: "pi", cable: null }];
    const hall = () => ({ id: "hall", parts }) as never;
    const { ask, door } = await owner({ ...NO_DEVICES, get: () => hall(), list: () => [hall()] }, clock);
    const says = async (name: string) => await ask({ action: "plugged", port: `hall/pi/${name}`, client: name, board: "uno-r3" });
    expect(await says("uno")).toEqual({});
    clock.ms += 40_000;
    await says("mega");
    expect(door.carried()).toEqual(["hall/pi/mega", "hall/pi/uno"]);
    clock.ms += 40_000;
    expect(door.carried()).toEqual(["hall/pi/mega"]);
    // No port of this computer's, for a door to open.
    expect(await ask<DoorState>({ action: "state" })).toMatchObject({ cables: [] });
    parts = [];
    expect(door.carried()).toEqual([]);
  });
});

describe("how a board is", () => {
  it("is shown while it says so, and no longer once it left or was taken out", async () => {
    const hall = { id: "hall", parts: [{ part: "ear" }, { part: "eye" }] };
    let changed = (_change: object): unknown => undefined;
    const left: string[] = [];
    const start = Date.parse("2027-01-01T00:00:00Z");
    const clock = { ms: start };
    const devices: DoorOptions["devices"] = {
      ...NO_DEVICES,
      wasHere: async (id, part) => void left.push(`${id}/${part}`),
      get: (id) => (id === "hall" ? (hall as never) : undefined),
      onChange: (listener) => {
        changed = listener as never;
        return () => {};
      },
    };
    const { door, ask } = await owner(devices, clock);
    const says = async (part: string, health: { uptime: number } | null) => await ask({ action: "health", deviceId: "hall", part, health });
    await says("ear", { uptime: 5 });
    await says("eye", { uptime: 6 });
    expect(door.healthOf("hall").map(({ part, health }) => [part, health.uptime])).toEqual([
      ["ear", 5],
      ["eye", 6],
    ]);
    await says("ear", null);
    expect(door.healthOf("hall").map(({ part }) => part)).toEqual(["eye"]);
    // It was here until then; one that never said how it is was not.
    await says("ear", null);
    expect(left).toEqual(["hall/ear"]);
    expect(door.heardSince()).toBeUndefined();
    await expect(says("nose", { uptime: 1 })).rejects.toThrow("no board nose");
    // A door that died said goodbye of nobody.
    const [first, second] = [
      { changed: 0, leave: () => {} },
      { changed: 0, leave: () => {} },
    ];
    for (const told of [first, second]) {
      const from = watcher(told);
      await ask({ action: "watch" }, from);
      await ask({ action: "serving", revision: 0, addresses: [] }, from);
    }
    first.leave();
    expect(door.healthOf("hall")).toHaveLength(1);
    expect(door.heardSince()).toBe(start);
    // A computer that slept heard nobody meanwhile, and a board that says nothing now was heard then.
    clock.ms += 8 * 3_600_000;
    expect(door.heardSince()).toBe(clock.ms);
    expect(door.healthOf("hall")).toEqual([]);
    expect([door.heardAt("hall", "eye"), door.heardAt("hall", "nose")]).toEqual([start, undefined]);
    clock.ms += 1;
    expect(door.heardSince()).toBe(clock.ms - 1);
    second.leave();
    expect(door.healthOf("hall")).toEqual([]);
    expect(door.heardAt("hall", "eye")).toBe(start);
    // While no door listens, nobody can be said to be quiet.
    expect(door.heardSince()).toBeUndefined();
    await says("eye", { uptime: 6 });
    // One paired later under the same name begins with nothing.
    await changed({ kind: "changed", device: { ...hall, parts: [{ part: "ear" }] } });
    expect(door.healthOf("hall")).toEqual([]);
    expect(door.heardAt("hall", "eye")).toBeUndefined();
  });
});

describe("the household's root", () => {
  it("is made once, stays with the owner, and signs while the door is on", async () => {
    const { ask, door, secrets } = await owner();
    expect(await door.command({ action: "certificate", publicKey }, HOST)).toMatchObject({ error: { code: "CONFLICT" } });
    expect(secrets.size).toBe(0);
    await ask({ action: "on" });
    const [first, second] = await Promise.all([
      ask<{ root: string; certificate: string }>({ action: "certificate", publicKey }),
      ask<{ root: string; certificate: string }>({ action: "certificate", publicKey }),
    ]);
    expect(first.root).toBe(second.root);
    expect(first.certificate).not.toBe(second.certificate);
    expect(JSON.stringify(first)).not.toContain("PRIVATE KEY");
    expect(await door.command({ action: "certificate", publicKey: "AAAA" }, HOST)).toMatchObject({ error: { code: "INVALID_INPUT" } });
  });

  it("is never replaced when it cannot be read", async () => {
    const { ask, secrets } = await owner();
    await ask({ action: "on" });
    secrets.set("household-root", "damaged");
    await expect(ask({ action: "certificate", publicKey })).rejects.toThrow();
    expect(secrets.get("household-root")).toBe("damaged");
  });
});

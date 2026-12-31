import { type MadeSetting, manifestOf } from "@tavi/test-support";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createIpcClient, readDiscovery, readToken } from "../../packages/runtime/src/owner-attach.js";

import { root } from "../../scripts/docs/browser.mjs";
import { cli, env, openSession, type Session } from "../../scripts/docs/session.mjs";

/**
 * A home to walk Settings in: a throwaway Tavi that people sign in to (Alex, its main admin; Maya, invited), with a
 * chat app whose token is made up, on which Leo may write and Tavi has a room, a notes app whose tools wait for a
 * review, rules, small devices that said what they are and what they measure, and one that waits to be let in. Nothing
 * of it is reachable from the network: it listens, beside this computer, at an address that is no computer's.
 */

const NOBODYS_ADDRESS = "10.255.255.1";

/** An object as the owner digests it: its keys in order. */
const inOrder = (value: unknown): string =>
  JSON.stringify(value, (_key, one: unknown) =>
    one !== null && typeof one === "object" && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  );

const percent = (id: string, title: string, usual: number): MadeSetting => ({
  id,
  title,
  type: "integer",
  min: 0,
  max: 100,
  unit: "%",
  default: usual,
  level: "preference",
});

const DEVICES = [
  {
    id: "mini-tavi",
    name: "Mini Tavi",
    manifest: manifestOf({
      device: { model: "mini-tavi", title: "Mini Tavi", maker: "Example" },
      about: "A small speaker with a screen and room sensors.",
      capabilities: {
        speaks: { rateHz: 16000, duplex: "half" },
        inputs: [{ id: "stop" }],
        shows: {
          ...{ catalog: ["caption", "card.message"], face: "procedural", width: 320, height: 240, shape: "rect" },
          ...{ color: "rgb565", update: "fast", pointer: "none", buttons: 0 },
          text: { scripts: ["latin"], lines: 8, columns: 30 },
        },
      },
      readings: [
        { id: "temperature", quantity: "temperatureC", unit: "Cel" },
        { id: "humidity", quantity: "humidityPct", unit: "%" },
        { id: "co2", quantity: "co2Ppm", unit: "[ppm]" },
      ],
      events: [
        { id: "sink", kind: "safety.water" },
        { id: "balcony", kind: "contact.door" },
      ],
      settings: [
        percent("volume", "Volume", 60),
        percent("brightness", "Brightness", 80),
        { id: "night_light", title: "Night light", type: "boolean", default: false, level: "preference" },
      ],
    }),
    says: { temperatureC: 21.5, humidityPct: 44, co2Ppm: 720 },
  },
  {
    id: "kitchen",
    name: "Kitchen",
    manifest: manifestOf({
      device: { model: "kitchen-speaker", maker: "Example" },
      capabilities: { speaks: { rateHz: 16000, duplex: "half" }, inputs: [{ id: "stop" }] },
      readings: [{ id: "temperature", quantity: "temperatureC", unit: "Cel" }],
      settings: [percent("volume", "Volume", 60)],
    }),
    says: { temperatureC: 23.1 },
  },
  {
    id: "porch",
    name: "Porch",
    waits: true,
    manifest: manifestOf({
      device: { model: "porch-sensor", maker: "Example" },
      capabilities: {},
      readings: [{ id: "temperature", quantity: "temperatureC", unit: "Cel" }],
      events: [{ id: "gate", kind: "contact.door" }],
    }),
    says: {},
  },
] as const;

interface Connections {
  readonly connections: readonly { readonly connectionId: string }[];
}

/** Which reading is what, and in which room. */
const PLACED = [
  ["mini-tavi/air.temp", "temperature", "Living room"],
  ["mini-tavi/air.hum", "humidity", "Living room"],
  ["mini-tavi/air.co2", "co2", "Living room"],
  ["kitchen/air.temp", "temperature", "Kitchen"],
] as const;

export interface Home extends Session {
  /** The end of Maya's invite link, after the address: her account is made with it. */
  readonly invite: string;
  /** Lets go of the devices; the session itself is cleaned up as any other (`cleanUp`). */
  readonly close: () => Promise<void>;
}

/** One device that says what it is, is let in, and says what it measures. */
async function connect({ dataDir, tavi }: Session, device: (typeof DEVICES)[number]) {
  const { id, name, manifest, says } = device;
  tavi("device", "add", id, "--name", name);
  const folder = join(dataDir, "devices", id);
  const at = JSON.parse(readFileSync(join(folder, "device.json"), "utf8")) as Record<"endpoint" | "sessionId", string> & {
    readonly protocolVersion: number;
  };
  const client = await createIpcClient({
    ...{ endpoint: at.endpoint, sessionId: at.sessionId, token: readFileSync(join(folder, "device.token"), "utf8") },
    ...{ speaks: at.protocolVersion, protocolVersion: at.protocolVersion, maxAttempts: 1 },
  });
  let sent = 0;
  const tell = async (payload: Record<string, unknown>): Promise<void> => {
    const answer = await client.request("device", payload, `${id}-${String(++sent)}`);
    if (!answer.ok) throw new Error(`${id}: ${JSON.stringify(answer.error)}`);
  };
  client.onEvent(({ event }) => {
    const set = event as unknown as { readonly kind: string; readonly id: string; readonly value: unknown; readonly n: number };
    if (set.kind === "device.set")
      void tell({ action: "applied", id: set.id, value: set.value, status: "applied", n: set.n }).catch(() => {});
  });
  await tell({ action: "manifest", text: inOrder(manifest) });
  await tell({ action: "watch" });
  const digest = /--digest ([0-9a-f]+)/.exec(tavi("device", "show", id))?.[1];
  if (digest === undefined) throw new Error(`${id} was not waiting to be let in`);
  if ("waits" in device) return client;
  tavi("device", "approve", id, "--digest", digest);
  for (const [quantity, value] of Object.entries(says))
    await tell({ action: "sensor", kind: "env.reading", eventId: `${id}-${quantity}`, data: { quantity, value } });
  return client;
}

/** Lets somebody write on the first channel, as People does: the commands that do it want a code sent on the channel. */
async function allow(dataDir: string, sender: string, principalId: string, name: string): Promise<void> {
  const { endpoint, sessionId, protocolVersion } = readDiscovery(dataDir) ?? {};
  const token = readToken(dataDir);
  if (endpoint === undefined || sessionId === undefined || protocolVersion === undefined || token === undefined)
    throw new Error("no owner is published");
  const client = await createIpcClient({ endpoint, sessionId, token, protocolVersion, maxAttempts: 1 });
  const ask = async (payload: Record<string, unknown>): Promise<unknown> => {
    const answer = await client.request("channels", { workspaceId: "default", ...payload }, `${principalId}-${String(payload["action"])}`);
    if (!answer.ok) throw new Error(`${name}: ${JSON.stringify(answer.error)}`);
    return answer.result;
  };
  try {
    const { connections } = (await ask({ action: "list" })) as Connections;
    await ask({ action: "allow", connectionId: connections[0]?.connectionId, sender, principalId, name });
  } finally {
    await client.close();
  }
}

/** A room as the owner keeps one. Adding it as a person does wants the bot connected, and this one's token is made up. */
function addRoom(dataDir: string, connectionId: string, conversationId: string, label: string): void {
  const db = new DatabaseSync(join(dataDir, "tavi.sqlite"));
  const at = new Date().toISOString();
  db.prepare(
    `INSERT INTO tavi_channel_rooms (connection_id, conversation_id, workspace_id, label, trigger_json, members, context, intro_state, created_at, updated_at)
     VALUES (?, ?, 'default', ?, '["mention","reply"]', 'bound', 'off', 'sent', ?, ?)`,
  ).run(connectionId, conversationId, label, at, at);
  db.close();
}

export async function openHome(seed: Parameters<typeof openSession>[0]["seed"] = []): Promise<Home> {
  const session = await openSession({ configured: true, ...(seed === undefined ? {} : { seed }) });
  const { dataDir, tavi } = session;
  const secret = (name: string, value: string): string => {
    const file = join(dataDir, name);
    writeFileSync(file, value, { mode: 0o600 });
    return file;
  };
  const hub = spawnSync(
    process.execPath,
    [
      ...[cli, "hub", "on", "--name", "Alex", "--home", "Our home"],
      ...["--listen", NOBODYS_ADDRESS, "--port", "8797", "--password-stdin", "--data-dir", dataDir],
    ],
    { env, input: "a-password-for-this-walk\n", encoding: "utf8" },
  );
  if (hub.status !== 0) throw new Error(`hub on: ${hub.stderr}`);
  const invite = /#join=\S+/.exec(tavi("people", "invite", "Maya", "--role", "member"))?.[0];
  if (invite === undefined) throw new Error("people invite printed no link");
  tavi("permissions", "add", "--tool", "browser.*", "--decision", "ask", "--note", "Ask before the browser does anything");
  tavi("permissions", "add", "--tool", "sandbox.run", "--decision", "allow", "--match", "git status*");
  // One word longer than a phone is wide: it takes as many lines as it needs.
  tavi("permissions", "add", "--tool", "http.request", "--decision", "allow", "--match", `GET https://${"example".repeat(24)}.com/*`);
  tavi("channels", "add", "telegram", "--secret-file", `token=${secret("bot", "123456789:AAexampleexampleexampleexampleexample")}`);
  await allow(dataDir, "5551234", "leo", "Leo");
  const telegram = (JSON.parse(tavi("channels", "list", "--format", "json")) as Connections).connections[0]?.connectionId ?? "";
  addRoom(dataDir, telegram, "-1001234567890", "Family");
  tavi("channels", "grant", telegram, "room", "-1001234567890", "reminders.create", "deny");
  // The notes server of the guides, left waiting for its review.
  tavi("mcp", "add", "notes", "--dir", join(root, "tests/guides/fixtures/add-an-mcp-server/notes-server"), "--", "node", "server.mjs");
  const devices: Awaited<ReturnType<typeof connect>>[] = [];
  const close = async (): Promise<void> => void (await Promise.allSettled(devices.map(async (device) => await device.close())));
  try {
    for (const device of DEVICES) devices.push(await connect(session, device));
    // Rooms, so that the pages about readings and screens have something to say.
    for (const [sensor, is, room] of PLACED) tavi("sensor", "place", sensor, "--is", is, "--room", room);
    tavi("sensor", "history", "--kinds", "temperature,co2");
    tavi("device", "shows", "mini-tavi", "--kinds", "temperature,co2", "--asked", "humidity");
    tavi("device", "rule", "mini-tavi", "--when", "button:stop", "--stop", "kitchen");
  } catch (error) {
    await close();
    throw error;
  }
  return { ...session, invite, close };
}

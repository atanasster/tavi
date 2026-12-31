import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { type WebSocket, WebSocketServer } from "ws";

/** What a Home Assistant holds, as its own lists and states have it. */
export interface HeldEntity {
  readonly state: string;
  readonly attributes: Record<string, unknown>;
  readonly last_reported?: string;
  readonly last_changed?: string;
}
export interface HeldHome {
  areas: Record<string, unknown>[];
  devices: Record<string, unknown>[];
  entities: Record<string, unknown>[];
  states: Record<string, HeldEntity>;
}

export interface ScriptedHomeAssistant {
  readonly url: string;
  /** Every message that came by its socket, in their order. */
  readonly asked: readonly Record<string, unknown>[];
  calls(): readonly Record<string, unknown>[];
  /** These kinds of message are refused, each with its code. */
  readonly refuses: Map<string, string>;
  /** These kinds of message are done and never answered. */
  readonly holds: Set<string>;
  says(event: Record<string, unknown>): void;
  changes(entity: string, state: string, attributes?: Record<string, unknown>, gone?: readonly string[]): void;
  /** One of its lists is another now. */
  listed(event: string): void;
  /** Every connection ends at once. */
  drops(): void;
  /** A person signs in on `page` and lets it in: the address that their browser is sent back to. */
  signIn(page: string): string;
  /** How many are signed in and did not give that back. */
  signedIn(): number;
  /** It lets in nobody that it let in before. */
  forgets(): void;
  close(): Promise<void>;
}
export interface ScriptedHomeAssistantOptions {
  /** Whom its socket lets in; those that signed in, and `good`, by default. */
  readonly isLetIn?: (token: string) => boolean;
  readonly now?: () => number;
}

const formOf = async (request: IncomingMessage): Promise<URLSearchParams> => {
  let text = "";
  for await (const part of request) text += String(part);
  return new URLSearchParams(text);
};

/** A Home Assistant in the test process: it signs people in, checks the key, answers what is asked, and does what a service is called for. */
export async function scriptedHomeAssistant(its: HeldHome, options: ScriptedHomeAssistantOptions = {}): Promise<ScriptedHomeAssistant> {
  const { now = Date.now } = options;
  const [codes, permissions, keys] = [new Map<string, string>(), new Map<string, string>(), new Set<string>(["good"])];
  const { isLetIn = (token) => keys.has(token) } = options;
  const answers = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const says = (status: number, body: unknown): void =>
      void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.url === "/manifest.json") return says(200, { name: "Home Assistant", short_name: "Home Assistant" });
    if (request.method !== "POST") return says(404, {});
    const form = await formOf(request);
    if (request.url === "/auth/revoke") {
      permissions.delete(form.get("token") ?? "");
      return says(200, {});
    }
    if (request.url !== "/auth/token") return says(404, {});
    const [code, kept, client] = [form.get("code") ?? "", form.get("refresh_token") ?? "", form.get("client_id")];
    const isFirst = form.get("grant_type") === "authorization_code";
    if (client === null || (isFirst ? codes.get(code) : permissions.get(kept)) !== client) return says(400, { error: "invalid_grant" });
    codes.delete(code);
    const [key, permission] = [randomUUID(), randomUUID()];
    keys.add(key);
    if (isFirst) permissions.set(permission, client);
    return says(200, { access_token: key, token_type: "Bearer", expires_in: 1_800, ...(isFirst ? { refresh_token: permission } : {}) });
  };
  const http = createServer((request, response) => void answers(request, response));
  const server = new WebSocketServer({ server: http, path: "/api/websocket" });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", () => resolve()));
  const sockets = new Set<WebSocket>();
  const asked: Record<string, unknown>[] = [];
  const refuses = new Map<string, string>();
  const holds = new Set<string>();
  const followers = new Map<WebSocket, number>();
  const events = new Map<string, number>();
  const says = (event: Record<string, unknown>): void => {
    for (const [socket, id] of followers) socket.send(JSON.stringify({ id, type: "event", event }));
  };
  const changes: ScriptedHomeAssistant["changes"] = (entity, state, attributes = {}, gone = []) => {
    const kept = Object.fromEntries(Object.entries(its.states[entity]?.attributes ?? {}).filter(([name]) => !gone.includes(name)));
    its.states[entity] = { state, attributes: { ...kept, ...attributes } };
    says({ c: { [entity]: { "+": { s: state, a: attributes, lc: now() / 1_000 }, "-": { a: gone } } } });
  };
  const LISTS: Record<string, () => unknown> = {
    "config/area_registry/list": () => its.areas,
    "config/device_registry/list": () => its.devices,
    "config/entity_registry/list": () => its.entities,
    get_states: () => Object.entries(its.states).map(([entity_id, one]) => ({ entity_id, ...one })),
  };
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => (sockets.delete(socket), followers.delete(socket)));
    socket.send(JSON.stringify({ type: "auth_required" }));
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as Record<string, unknown> & { readonly type: string; readonly id: number };
      asked.push(message);
      const { type, id } = message;
      if (type === "auth") {
        const isIn = isLetIn(String(message["access_token"]));
        socket.send(JSON.stringify({ type: isIn ? "auth_ok" : "auth_invalid" }));
        if (!isIn) socket.close();
        return;
      }
      if (type === "ping") return socket.send(JSON.stringify({ id, type: "pong" }));
      const why = refuses.get(type);
      const result = LISTS[type]?.() ?? null;
      const answer = why === undefined ? { success: true, result } : { success: false, error: { code: why } };
      if (!holds.has(type)) socket.send(JSON.stringify({ id, type: "result", ...answer }));
      if (why !== undefined) return;
      if (type === "subscribe_events") events.set(String(message["event_type"]), id);
      if (type === "subscribe_entities") {
        followers.set(socket, id);
        const all = (message["entity_ids"] as string[]).flatMap((one) => {
          const held = its.states[one];
          if (held === undefined) return [];
          const at = held.last_changed === undefined ? {} : { lc: Date.parse(held.last_changed) / 1_000 };
          return [[one, { s: held.state, a: held.attributes, ...at }]];
        });
        socket.send(JSON.stringify({ id, type: "event", event: { a: Object.fromEntries(all) } }));
      }
      if (type !== "call_service") return;
      const { service, service_data, target } = message as unknown as {
        readonly service: string;
        readonly service_data: Record<string, unknown>;
        readonly target: { readonly entity_id: string | string[] };
      };
      const mode =
        service_data["hs_color"] !== undefined
          ? { color_mode: "hs" }
          : service_data["color_temp_kelvin"] !== undefined
            ? { color_mode: "color_temp" }
            : {};
      for (const entity of [target.entity_id].flat()) changes(entity, service === "turn_on" ? "on" : "off", { ...service_data, ...mode });
    });
  });
  const drops = (): void => {
    for (const socket of sockets) socket.terminate();
  };
  return {
    url: `http://127.0.0.1:${String((http.address() as AddressInfo).port)}`,
    ...{ asked, refuses, holds, says, changes, drops },
    calls: () => asked.filter(({ type }) => type === "call_service"),
    listed: (event) => {
      for (const socket of sockets) socket.send(JSON.stringify({ id: events.get(event), type: "event", event: {} }));
    },
    signIn: (page) => {
      const { searchParams: said } = new URL(page);
      const code = randomUUID();
      codes.set(code, said.get("client_id") ?? "");
      const back = new URL(said.get("redirect_uri") ?? "");
      back.search = new URLSearchParams({ code, state: said.get("state") ?? "" }).toString();
      return back.href;
    },
    signedIn: () => permissions.size,
    forgets: () => {
      permissions.clear();
      keys.clear();
    },
    close: async () => {
      drops();
      server.close();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

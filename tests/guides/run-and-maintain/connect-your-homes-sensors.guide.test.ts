import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";
import { WebSocketServer } from "ws";

import { showFolderAs, walkGuide } from "../support/walk.js";

const PORT = 8131;
const URL = `http://127.0.0.1:${String(PORT)}`;
const TOKEN = "walk-home-assistant-token";
const ENTITIES = ["binary_sensor.hall_motion", "binary_sensor.front_door", "binary_sensor.kitchen_smoke", "sensor.office_temperature"];
const STAND_IN =
  "Home Assistant is the walk's stand-in on 127.0.0.1, which speaks its WebSocket API (auth, then subscribe_entities with the states of the entities asked for) and takes only the stored token; the mapping of each device class, reconnecting and a refused token are the sensors plugin's tests'";

/** The states the stand-in answers with: someone in the hall, the door shut, no smoke, 21.5 °C. */
const STATES: Readonly<Record<string, { s: string; a: Record<string, unknown> }>> = {
  "binary_sensor.hall_motion": { s: "on", a: { device_class: "motion", friendly_name: "Hall motion" } },
  "binary_sensor.front_door": { s: "off", a: { device_class: "door", friendly_name: "Front door" } },
  "binary_sensor.kitchen_smoke": { s: "off", a: { device_class: "smoke", friendly_name: "Kitchen smoke" } },
  "sensor.office_temperature": { s: "21.5", a: { device_class: "temperature", unit_of_measurement: "°C" } },
};

const server = new WebSocketServer({ port: PORT, host: "127.0.0.1" });
server.on("connection", (socket) => {
  socket.send(JSON.stringify({ type: "auth_required", ha_version: "2026.11.0" }));
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw)) as { type: string; id?: number; access_token?: string; entity_ids?: string[] };
    if (message.type === "auth") {
      const ok = message.access_token === TOKEN;
      socket.send(JSON.stringify({ type: ok ? "auth_ok" : "auth_invalid", message: "Invalid access token" }));
      if (!ok) socket.close();
    }
    if (message.type === "subscribe_entities") {
      socket.send(JSON.stringify({ id: message.id, type: "result", success: true, result: null }));
      const added = Object.fromEntries((message.entity_ids ?? []).flatMap((id) => (STATES[id] === undefined ? [] : [[id, STATES[id]]])));
      socket.send(JSON.stringify({ id: message.id, type: "event", event: { a: added } }));
    }
  });
});

/** The reader's token file, in a folder shown as theirs. */
const directories = temporaryDirectories();
const home = directories.create("tavi-docs-home-");
showFolderAs(home, "~");
const tokenFile = join(home, "ha-token.txt");
writeFileSync(tokenFile, `${TOKEN}\n`);
chmodSync(tokenFile, 0o600);
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  directories.cleanup();
});

interface Sources {
  readonly runtime: {
    readonly sensorSources: readonly { readonly state: string; readonly sensors: number; readonly lastEventAt?: string }[];
  };
}

walkGuide("run-and-maintain/connect-your-homes-sensors", {
  configured: false,
  steps: {
    "store-home-assistant-s-token": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi credentials set homeassistant.token --file ha-token.txt",
        args: ["credentials", "set", "homeassistant.token", "--file", tokenFile],
      });
      expect(screen.join("\n")).toContain("homeassistant.token");
      expect(walk.tavi("credentials", "list")).toContain("homeassistant.token");
      walk.unwalked(STAND_IN);
    },
    "choose-the-sensors-tavi-reads": async (walk) => {
      const args = ["sensor", "source", "add", "home-assistant", "--url", URL, ...ENTITIES.flatMap((entity) => ["--entity", entity])];
      const screen = await walk.terminal({ title: "tavi sensor source add home-assistant --url … --entity …", args, cols: 120 });
      expect(screen.join("\n")).toContain(`Reading 4 entities from home-assistant at ${URL}.`);
    },
    "check-that-it-is-connected": async (walk) => {
      for (let waited = 0; waited < 20_000; waited += 250) {
        const source = walk.taviJson<Sources>("doctor").runtime.sensorSources[0];
        if (source?.state === "connected" && source.lastEventAt !== undefined) break;
        await delay(250);
      }
      expect(walk.taviJson<Sources>("doctor").runtime.sensorSources).toEqual([
        expect.objectContaining({ state: "connected", sensors: 4, lastEventAt: expect.any(String) }),
      ]);
      const screen = await walk.terminal({ title: "tavi doctor --format text", args: ["doctor", "--format", "text"], cols: 130 });
      expect(screen.join("\n")).toMatch(/Home Assistant: connected, 4 entities, last heard/);
    },
    "see-what-tavi-knows-of-the-house": async (walk) => {
      const screen = await walk.terminal({ title: "tavi sensor source list", args: ["sensor", "source", "list"] });
      const text = screen.join("\n");
      for (const entity of ENTITIES) expect(text).toContain(entity);
      walk.tavi("sensor", "source", "remove", "home-assistant");
      expect(walk.taviJson<Sources>("doctor").runtime.sensorSources).toEqual([]);
    },
  },
});

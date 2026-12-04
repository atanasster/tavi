import { describe, expect, it } from "vitest";

import { homeAssistantUrlProblem, matterUrlProblem, mqttUrlProblem, SensorSourcesSchema } from "../src/index.js";

describe("the home systems' addresses", () => {
  it("takes each adapter's own schemes, and no credential, query or fragment in the address", () => {
    expect(homeAssistantUrlProblem("http://homeassistant.local:8123")).toBeUndefined();
    expect(homeAssistantUrlProblem("mqtt://b")).toBe("not http, https, ws or wss");
    expect(mqttUrlProblem("mqtts://192.168.1.20:8883")).toBeUndefined();
    expect(mqttUrlProblem("mqtt://b/topic")).toBe("a path in the address");
    expect(mqttUrlProblem("mqtt://me:pw@b")).toBe("a user name or password in the address");
    expect(matterUrlProblem("ws://127.0.0.1:5580/ws")).toBeUndefined();
    expect(matterUrlProblem("wss://matter.local/ws")).toBeUndefined();
    expect(matterUrlProblem("http://127.0.0.1:5580/ws")).toBe("not ws or wss");
    expect(matterUrlProblem("ws://127.0.0.1:5580/ws?token=x")).toBe("a query or fragment in the address");
    expect(matterUrlProblem("not a url")).toBe("not a URL");
  });

  it("reads a Matter source as endpoints, <node id>/<endpoint>", () => {
    expect(SensorSourcesSchema.safeParse({ matter: { url: "ws://127.0.0.1:5580/ws", entities: ["4/1", "12/3"] } }).success).toBe(true);
    expect(SensorSourcesSchema.safeParse({ matter: { url: "ws://127.0.0.1:5580/ws", entities: ["sensor.x"] } }).success).toBe(false);
    expect(SensorSourcesSchema.safeParse({ matter: { url: "ws://127.0.0.1:5580/ws", entities: [] } }).success).toBe(false);
    expect(SensorSourcesSchema.safeParse({ matter: { url: "ws://127.0.0.1:5580/ws", entities: ["4/1"], tokenRef: "x" } }).success).toBe(
      false,
    );
  });
});

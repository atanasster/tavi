import { DEVICE_RULES_MAX, EVERYONE_AT_HOME, type DeviceRule } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-03-01T01:00:00.000Z";
const PRESSED = { kind: "button.pressed", button: "stop" } as const;
const STOPS: DeviceRule = { id: "one", device: "box", when: PRESSED, does: { do: "stop", device: "rover" } };

const opened = async (...devices: readonly string[]) => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  const { repositories } = store.asPort();
  for (const id of devices) repositories.devices.add({ id, handle: id, name: id, area: null, about: null, approves: false }, AT);
  repositories.tasks.admit({
    workspaceId: "default",
    principalId: "operator",
    operationKey: "op-garden",
    kind: "start",
    intent: { prompt: "hi" },
    checkpointNamespace: "",
    newTaskId: () => "garden",
    newAdmissionId: () => "adm-garden",
    newThreadId: () => "thread-garden",
    now: () => AT,
  });
  return { store, repositories, rules: repositories.deviceRules };
};

describe("what a device sets off by itself", () => {
  it("is kept as it was said, in the order it was made, for its device alone", async () => {
    const { rules } = await opened("box", "rover", "hall");
    const says: DeviceRule = {
      id: "a-later-one",
      device: "box",
      when: { kind: "motion.tap" },
      does: { do: "call", device: "hall", tool: "say", input: { text: "Somebody knocked" } },
      while: { device: "rover", somebody: true },
    };
    expect(rules.add(STOPS, AT)).toEqual(STOPS);
    rules.add(says, AT);
    rules.add({ ...STOPS, id: "of-the-hall", device: "hall" }, AT);

    expect(rules.list("box")).toEqual([STOPS, says]);
    expect(rules.list()).toHaveLength(3);
    expect(rules.remove("hall", "one"), "a rule of another device").toBe(false);
    expect(rules.remove("box", "one")).toBe(true);
    expect(rules.list("box")).toEqual([says]);
  });

  it("goes as the chat it tells is shared: a device speaks for one person", async () => {
    const { rules, repositories } = await opened("box");
    rules.add({ ...STOPS, does: { do: "tell", to: { kind: "chat", id: "garden" }, words: "Hello" } }, AT);
    const result = { status: "completed", finalText: "" } as const;
    repositories.tasks.commitAdmission({ admissionId: "adm-garden", taskId: "garden", state: "committed", result });
    expect(repositories.tasks.share({ taskId: "garden", by: "operator", with: [EVERYONE_AT_HOME], now: AT })).toBe("shared");
    expect(rules.list()).toEqual([]);
  });

  it("goes with its device, the one it acts on, the one it looks at, and the chat it tells", async () => {
    for (const gone of ["box", "rover", "hall"]) {
      const { rules, repositories } = await opened("box", "rover", "hall");
      rules.add({ ...STOPS, does: { do: "call", device: "rover", tool: "wave" }, while: { device: "hall", somebody: false } }, AT);
      repositories.devices.remove(gone, AT);
      expect(rules.list(), gone).toEqual([]);
    }
    const { rules, store } = await opened("box");
    rules.add({ ...STOPS, does: { do: "tell", to: { kind: "chat", id: "garden" }, words: "It rang" } }, AT);
    expect(rules.list()).toHaveLength(1);
    store.handle.prepare("DELETE FROM tavi_tasks WHERE task_id = 'garden'").run();
    expect(rules.list()).toEqual([]);
  });

  it("names nobody who is not there, and is one of a few", async () => {
    const { rules } = await opened("box", "rover");
    expect(() => rules.add({ ...STOPS, does: { do: "stop", device: "nobody" } }, AT)).toThrow(/nobody/);
    expect(() => rules.add({ ...STOPS, does: { do: "tell", to: { kind: "chat", id: "none" }, words: "Hello" } }, AT)).toThrow(/none/);
    for (let at = 0; at < DEVICE_RULES_MAX; at += 1) rules.add({ ...STOPS, id: `rule-${String(at)}` }, AT);
    expect(() => rules.add(STOPS, AT)).toThrow(String(DEVICE_RULES_MAX));
  });
});

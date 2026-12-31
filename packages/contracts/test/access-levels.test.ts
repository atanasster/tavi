import { describe, expect, it } from "vitest";
import { z } from "zod";

import { mayAsk, PAGE_ACCESS_LEVELS, pageAccessLevel } from "../src/access-levels.js";
import { IpcCommandPayloadSchemas, UI_BRIDGE_COMMANDS, UI_BRIDGE_REFUSED } from "../src/index.js";

/** Every action a command's published schema takes; `""` when a payload may name none. */
function actionsOf(schema: z.ZodType): string[] {
  const found = new Set<string>();
  const walk = (node: Record<string, unknown>): void => {
    const branches = (node["anyOf"] ?? node["oneOf"]) as Record<string, unknown>[] | undefined;
    if (branches !== undefined) {
      for (const branch of branches) walk(branch);
      return;
    }
    const action = (node["properties"] as Record<string, { const?: string; enum?: string[] }> | undefined)?.["action"];
    if (action === undefined || !((node["required"] as string[] | undefined) ?? []).includes("action")) found.add("");
    for (const name of action?.enum ?? (action?.const === undefined ? [] : [action.const])) found.add(name);
  };
  walk(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>);
  return [...found];
}

describe("the level each page request needs", () => {
  it("names every command a page may send, and every action of one", () => {
    expect(Object.keys(PAGE_ACCESS_LEVELS).sort()).toEqual([...UI_BRIDGE_COMMANDS].sort());
    const missing = UI_BRIDGE_COMMANDS.flatMap((command) =>
      actionsOf(IpcCommandPayloadSchemas[command])
        .filter((action) => pageAccessLevel(command, action === "" ? {} : { action }) === undefined)
        .map((action) => `${command} ${action}`),
    );
    expect(missing).toEqual([]);
  });

  it("answers nothing for a command or an action it does not know", () => {
    for (const command of [...UI_BRIDGE_REFUSED, "constructor", "__proto__", "toString"])
      expect(pageAccessLevel(command, { action: "list" }), command).toBeUndefined();
    for (const action of ["constructor", "__proto__", "lists", "", 7, null, ["ui"]])
      expect(pageAccessLevel("plugins", { action }), String(action)).toBeUndefined();
    // One that is a member's throughout still has to name what it opens.
    for (const command of ["tasks", "heartbeat", "routines", "reminders", "center"])
      expect(pageAccessLevel(command, { action: "wipe" }), command).toBeUndefined();
    for (const payload of [undefined, null, "ui", []]) expect(pageAccessLevel("plugins", payload)).toBeUndefined();
  });

  it("keeps the household's settings an admin's, and the host's own a terminal's", () => {
    const ask = (command: string, action?: string) => pageAccessLevel(command, action === undefined ? {} : { action });
    for (const [command, action] of [
      ["credentials", "list"],
      ["search", "list"],
      ["browse"],
      ["mcp", "list"],
      ["models", "add"],
      ["plugins", "install"],
      ["channels", "allow"],
      ["apps", "connect"],
      ["folder", "attach"],
      ["memory", "set-provider"],
      ["memory", "consolidate-now"],
      ["memory", "review-now"],
      ["skills", "trace"],
      ["workspace-settings", "set"],
      ["hub", "status"],
      ["hub", "tailscale"],
      ["hub", "off"],
      ["things", "power"],
      ["things", "change"],
      ["things", "room"],
    ] as const)
      expect(ask(command, action), `${command} ${action ?? ""}`).toBe("admin");
    for (const [command, action] of [["reset-instance"], ["permissions", "add"], ["people", "set-password"], ["hub", "on"]] as const)
      expect(ask(command, action), command).toBe("terminal");
    // What a member's chat page reads as it opens.
    for (const [command, action] of [
      ["plugins", "ui"],
      ["channels", "catalog"],
      ["system-prompt", "preview"],
      ["permissions", "rules"],
      ["permissions", "remove"],
      ["browser", "clear-profile"],
      ["workspace-settings", "get"],
      ["agents"],
      ["run"],
      ["things", "list"],
      ["things", "set"],
      ["things", "undo"],
    ] as const)
      expect(ask(command, action), command).toBe("member");
  });

  it("lets a member do what is a member's, an admin that and more, and a page never the terminal's", () => {
    expect((["member", "admin", "terminal", undefined] as const).map((level) => [mayAsk("member", level), mayAsk("admin", level)])).toEqual(
      [
        [true, true],
        [false, true],
        [false, false],
        [false, false],
      ],
    );
  });
});

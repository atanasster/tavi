import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { HOME_TOOL_ID, registerHomeTool } from "../../../src/features/device/home-tool.js";
import { registerReachTools } from "../../../src/features/device/reach-tools.js";
import { SENSORS_SNAPSHOT_TOOL_ID, registerSensorsSnapshotTool } from "../../../src/features/device/world.js";
import { THINGS_POWER_TOOL_ID, THINGS_SET_TOOL_ID, THINGS_TOOL_ID } from "../../../src/features/things/ids.js";
import { registerThingsTools } from "../../../src/features/things/tools.js";

/** Made and never called: what each says of itself is all that is read here. */
const none = {} as never;

describe("the tools that read the home as it is now", () => {
  const tools = new ToolRegistry();
  registerThingsTools(tools, none);
  registerHomeTool(tools, none);
  registerReachTools(tools, none, none);
  registerSensorsSnapshotTool(tools, none);

  it.each([THINGS_TOOL_ID, THINGS_POWER_TOOL_ID, HOME_TOOL_ID, "devices.read", SENSORS_SNAPSHOT_TOOL_ID])(
    "%s is live: asked again, a figure that moved by itself is no news",
    (id) => {
      expect(tools.get(id)).toMatchObject({ live: true, effect: "read-only" });
    },
  );

  it("what changes the home is not", () => {
    expect(tools.get(THINGS_SET_TOOL_ID)?.live).toBeUndefined();
  });
});

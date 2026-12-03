import { DEFAULT_VOICE_CORE } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { effectiveVoiceCore, setAttachedDeviceTools } from "../../../src/features/device/voice-tools.js";

describe("a spoken chat's tools", () => {
  it("are the default with what is attached now, unless the workspace lists its own", () => {
    const registry = {};
    expect(effectiveVoiceCore({}, registry)).toEqual(DEFAULT_VOICE_CORE);
    let attached: string[] = ["camera.look", "motion.stop"];
    setAttachedDeviceTools(registry, () => attached);
    expect(effectiveVoiceCore({}, registry)).toEqual([...DEFAULT_VOICE_CORE, "camera.look", "motion.stop"]);
    // The camera's watch ended: it is offered no longer.
    attached = ["motion.stop"];
    expect(effectiveVoiceCore({}, registry)).toEqual([...DEFAULT_VOICE_CORE, "motion.stop"]);
    // A workspace's own list is never widened.
    expect(effectiveVoiceCore({ voiceCore: ["reminders.list"] }, registry)).toEqual(["reminders.list"]);
  });
});

import { describe, expect, it } from "vitest";

import { mainReader } from "../../src/runtime/main-reader.js";

describe("what is the workspace's own principal's", () => {
  const settings = {
    get: async (workspaceId: string, principalId?: string) => ({
      workspaceId,
      revision: 1,
      settings:
        principalId === "operator"
          ? { locale: "bg" as const, timezone: "Asia/Tokyo" }
          : { locale: "en" as const, timezone: "Europe/Berlin" },
      updatedBy: "operator:cli",
      updatedAt: null,
    }),
  };
  it("speaks their own language in their own zone, and the workspace's where nobody runs it", async () => {
    const reader = mainReader(settings as never, {
      resolveWorkspace: (workspaceId) => (workspaceId === "default" ? { principalId: "operator" } : undefined),
    });
    expect([await reader.localeOf("default"), await reader.zoneOf("default")]).toEqual(["bg", "Asia/Tokyo"]);
    expect([await reader.localeOf("other"), await reader.zoneOf("other")]).toEqual(["en", "Europe/Berlin"]);
  });
});

// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { IncomingAddress } from "../../../src/features/apps/IncomingAddress.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { fill, mountSettled, settle } from "../../support/dom.js";
import { rowIn } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";

/** The address services on the internet reach Tavi at: each field saved by itself, saying when it could not be used. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** `slow`: what is saved is never read again, as when the owner is still answering. */
async function page(answer: unknown = { applied: true }, { slow = false } = {}) {
  const saved: unknown[] = [];
  let ingress: { port: number; publicUrl?: string } = { port: 8025 };
  const client = {
    request: async (_command: string, payload: unknown) => {
      const { action, port, publicUrl } = payload as { action: string; port: number; publicUrl: string };
      if (action === "catalog") return { ok: true, result: { channels: [] } };
      if (action === "list" && slow && saved.length > 0) return await new Promise(() => undefined);
      if (action === "list") return { ok: true, result: { connections: [], ingress } };
      if (action === "people") return { ok: true, result: { people: [], household: [] } };
      saved.push(payload);
      if ((answer as { code?: string }).code !== undefined) return { ok: false, error: answer };
      ingress = { port, ...(publicUrl === "" ? {} : { publicUrl }) };
      return { ok: true, result: answer };
    },
  } as unknown as SettingsClient;
  const view = await mountSettled(
    <InWorkspace client={client}>
      <IncomingAddress />
    </InWorkspace>,
  );
  const enter = async (name: string, text: string): Promise<void> => {
    await fill(rowIn(view, name).querySelector("input"), text);
    await act(async () =>
      rowIn(view, name)
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await settle();
  };
  return { view, saved, enter };
}

describe("the address for incoming messages", () => {
  it("saves the address and the port each by itself, the other as it was", async () => {
    const { view, saved, enter } = await page();
    await enter("Address on the internet", " https://hooks.example.com/tavi ");
    expect(saved).toEqual([{ action: "ingress", port: 8025, publicUrl: "https://hooks.example.com/tavi" }]);
    expect(rowIn(view, "Address on the internet").textContent).toContain("Saved");
    await enter("Port on Tavi's computer", "9000");
    expect(saved.at(-1)).toEqual({ action: "ingress", port: 9000, publicUrl: "https://hooks.example.com/tavi" });
    // Emptied, no app is told an address.
    await enter("Address on the internet", "");
    expect(saved.at(-1)).toEqual({ action: "ingress", port: 9000, publicUrl: "" });
  });

  it("sends the address just saved with the port, though it was not read again yet", async () => {
    const { saved, enter } = await page(undefined, { slow: true });
    await enter("Address on the internet", "https://hooks.example.com/tavi");
    await enter("Port on Tavi's computer", "9000");
    expect(saved.at(-1)).toEqual({ action: "ingress", port: 9000, publicUrl: "https://hooks.example.com/tavi" });
  });

  it("saves no port a program may not listen on", async () => {
    const { saved, enter } = await page();
    for (const port of ["80", "70000", "80a", ""]) await enter("Port on Tavi's computer", port);
    expect(saved).toEqual([]);
  });

  it("says on the row when what was saved could not be used, and why the owner refused it", async () => {
    const { view, enter } = await page({ applied: false, notApplied: "port in use" });
    await enter("Port on Tavi's computer", "9000");
    expect(rowIn(view, "Port on Tavi's computer").querySelector('[role="alert"]')?.textContent).toContain(
      "Saved, but not in use yet: port in use",
    );
    const refused = await page({ code: "INVALID_INPUT", message: "It must start with https://" });
    await refused.enter("Address on the internet", "hooks.example.com");
    expect(rowIn(refused.view, "Address on the internet").querySelector('[role="alert"]')?.textContent).toContain(
      "It must start with https://",
    );
  });
});

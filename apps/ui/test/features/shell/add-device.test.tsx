// @vitest-environment jsdom
import type { Pairing, PeoplePayload } from "@tavi/contracts";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddDevice } from "../../../src/features/shell/AddDevice.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, settledBy, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOME = "http://192.168.1.20:8790";
const phone = { label: "Safari on iPhone", via: "lan" } as const;
const { mount, click } = settledBy(async () => await act(async () => void (await vi.advanceTimersByTimeAsync(0))));

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] }));
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

async function dialog(refusal?: string) {
  const base = { id: "p1", expiresAt: "2026-03-01T08:05:00.000Z" };
  let now: Pairing = { ...base, state: "waiting", device: null };
  let made = 0;
  let closed = 0;
  let known = true;
  const asked: PeoplePayload[] = [];
  const request = async (_command: string, given: unknown) => {
    const payload = given as PeoplePayload;
    if (payload.action !== "pairing") asked.push(payload);
    if (refusal !== undefined) return { ok: false, error: { code: "CONFLICT", message: refusal } };
    if (payload.action !== "pair" && !known)
      return { ok: false, error: { code: "NOT_FOUND", message: "make a new one on the other device" } };
    if (payload.action === "pair") {
      known = true;
      made += 1;
      now = { ...base, id: `p${String(made)}`, state: "waiting", device: null };
      return { ok: true, result: { pairing: now, code: "BCDFGHJK", forMs: 300_000, urls: [HOME] } };
    }
    if (payload.action === "confirm-pair")
      now = { ...base, id: payload.pairingId, state: payload.allow ? "allowed" : "refused", device: phone };
    return { ok: true, result: now };
  };
  const view = await mount(
    <InWorkspace client={{ request } as unknown as SettingsClient}>
      <AddDevice name="Maya" origin={HOME} onClose={() => (closed += 1)} />
    </InWorkspace>,
  );
  const pass = async (ms: number) => await act(async () => await vi.advanceTimersByTimeAsync(ms));
  return {
    view,
    asked,
    pass,
    closed: () => closed,
    forget: () => (known = false),
    press: async (label: string) => await click(button(view, label)),
    become: async (state: "claimed" | "over") => {
      now = { ...base, id: now.id, state, device: state === "claimed" ? phone : null } as Pairing;
      await pass(1_500);
    },
  };
}

describe("signing in on another device, from this one", () => {
  it("shows a code to scan and to type, and how long it is good", async () => {
    const { view, pass } = await dialog();
    expect(view.querySelector("[data-pairing-code]")?.textContent).toBe("BCDF-GHJK");
    expect(view.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("QR code that signs in another device");
    expect(view.textContent).toContain("Or open 192.168.1.20:8790 on the other device");
    expect(view.textContent).toContain("Ends in 5m 00s");
    await pass(8_000);
    expect(view.textContent).toContain("Ends in 4m 52s");
  });

  it("asks whether the device that gave the code is theirs, and lets it in", async () => {
    const { view, asked, become, press, closed } = await dialog();
    await become("claimed");
    expect(view.textContent).toContain("Safari on iPhone wants to sign in as you");
    expect(view.textContent).toContain("Asked just now, on the home network.");
    expect(document.activeElement?.textContent).toBe("Safari on iPhone wants to sign in as you");
    await press("Allow");
    expect(asked.at(-1)).toEqual({ action: "confirm-pair", pairingId: "p1", allow: true });
    expect(view.textContent).toContain("Safari on iPhone is signed in.");
    await press("Done");
    expect(closed()).toBe(1);
    expect(asked.map((one) => one.action)).toEqual(["pair", "confirm-pair"]);
  });

  it("turns away a device that is not theirs, and makes another code", async () => {
    const { view, asked, become, press } = await dialog();
    await become("claimed");
    await press("Not mine");
    expect(asked.at(-1)).toEqual({ action: "confirm-pair", pairingId: "p1", allow: false });
    expect(view.textContent).toContain("Safari on iPhone was turned away");
    await press("New code");
    expect(view.querySelector("[data-pairing-code]")).not.toBeNull();
  });

  it("says when the code is over, and takes one that is not used back on closing", async () => {
    const { view, asked, become, press, closed } = await dialog();
    await become("over");
    expect(view.textContent).toContain("This code is over");
    await press("New code");
    await press("Cancel");
    expect(asked.at(-1)).toEqual({ action: "cancel-pair", pairingId: "p2" });
    expect(closed()).toBe(1);
  });

  it("is over when the owner no longer knows the code, while it waits and when it is answered", async () => {
    const { view, become, forget, pass, press } = await dialog();
    forget();
    await pass(1_500);
    expect(view.textContent).toContain("This code is over");
    await press("New code");
    await become("claimed");
    forget();
    await press("Allow");
    expect(view.textContent).toContain("This code is over");
    expect(view.textContent).not.toContain("on the other device");
  });

  it("says why there is no code", async () => {
    const { view } = await dialog("Nobody can sign in yet");
    expect(view.textContent).toContain("Nobody can sign in yet");
    expect(view.querySelector("[data-pairing-code]")).toBeNull();
  });
});

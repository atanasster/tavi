// @vitest-environment jsdom
import type { UiPairedAnswer, UiPairRequest, UiSignedInAnswer } from "@tavi/contracts";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SignIn } from "../../../src/features/startup/SignIn.js";
import type { Outcome } from "../../../src/lib/ipc.js";
import { button, fill, settledBy, unmountAll } from "../../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SIGNED_IN = { secret: "s3cret", person: { id: "p1", name: "Maya" } };
const { mount, click } = settledBy(async () => await act(async () => void (await vi.advanceTimersByTimeAsync(0))));

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

async function page(code: string | undefined, answers: Outcome<UiPairedAnswer>[] = [], refusal?: string) {
  const given: UiPairRequest[] = [];
  const entered: UiSignedInAnswer[] = [];
  let asks = 0;
  const view = await mount(
    <SignIn
      names={["Ana"]}
      code={code}
      accounts={{
        signIn: async () => ({ ok: false, message: "unused" }),
        pair: async (request) => {
          given.push(request);
          return refusal === undefined
            ? { ok: true, value: { claim: "c".repeat(43), name: "Maya" } }
            : { ok: false, message: refusal, code: "NOT_FOUND" };
        },
        paired: async () => {
          asks += 1;
          return answers.shift() ?? { ok: true, value: { waiting: true } };
        },
      }}
      onSignedIn={(answer) => entered.push(answer)}
    />,
  );
  const pass = async (ms: number) => await act(async () => await vi.advanceTimersByTimeAsync(ms));
  const field = () => view.querySelector<HTMLInputElement>('input[name="code"]');
  return { view, given, entered, pass, field, asks: () => asks, press: async (label: string) => await click(button(view, label)) };
}

// Its own chunk: here before the page asks for it.
beforeAll(async () => void (await import("../../../src/features/startup/UseCode.js")));

describe("signing in with a code", () => {
  it("waits for its person to allow it, through an owner that does not answer, and is then in", async () => {
    const { view, given, entered, pass, field, press, asks } = await page(undefined, [
      { ok: true, value: { waiting: true } },
      { ok: false, message: "tavi ui is not answering" },
      { ok: true, value: SIGNED_IN },
    ]);
    expect(field()).toBeNull();
    await press("Use a code from another device");
    await fill(field(), " bcdf-ghjk ");
    await press("Go on");
    expect(given).toEqual([{ code: "BCDFGHJK", keep: true }]);
    expect(view.textContent).toContain("you are signed in here as Maya");
    await pass(3_000);
    expect(entered).toEqual([]);
    await pass(1_500);
    expect(entered).toEqual([SIGNED_IN]);
    await pass(10_000);
    expect(asks()).toBe(3);
  });

  it("has the code of a scanned link, and sends it only when asked to", async () => {
    const { given, field, press } = await page("BCDFGHJK");
    expect(field()?.value).toBe("BCDF-GHJK");
    expect(given).toEqual([]);
    await press("Go on");
    expect(given).toHaveLength(1);
  });

  it("says when it was turned away, and asks for another code", async () => {
    const { view, pass, field, press } = await page("BCDFGHJK", [
      { ok: false, message: "The other device turned this one away", code: "CONFLICT" },
    ]);
    await press("Go on");
    await pass(1_500);
    expect(view.textContent).toContain("The other device turned this one away");
    expect(field()?.value).toBe("");
  });

  it("says what is wrong with a code, and leads back to the password", async () => {
    const { view, given, field, press } = await page("", [], "That code is not good");
    await fill(field(), "BCDF-GHJA");
    await press("Go on");
    expect(view.textContent).toContain("A code is 8 letters");
    expect(given).toEqual([]);
    await fill(field(), "BCDF-GHJK");
    await press("Go on");
    expect(view.textContent).toContain("That code is not good");
    await press("Use a password instead");
    expect(view.querySelector('input[name="password"]')).not.toBeNull();
  });
});

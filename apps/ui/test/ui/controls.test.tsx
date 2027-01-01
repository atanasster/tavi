// @vitest-environment jsdom
import { CONTROL_KINDS, viewOf, type Capability, type CapabilityValue, type ControlNow, type ControlView } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { Control } from "../../src/ui/controls/Control.js";
import { clickSettled, fill, mountSettled, unmountAll } from "../support/dom.js";
import { rowIn, rowNames } from "../support/setting-rows.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => unmountAll());

/** One capability of a home as the page draws it: the component of its kind, from its view alone. */

const view = (capability: Capability, cannot?: ControlView["cannot"]): ControlView => {
  const made = viewOf({ id: "fake:1" }, capability);
  if (made === undefined) throw new Error(`${capability.name} is no control`);
  return cannot === undefined ? made : { ...made, cannot };
};
const VIEWS = {
  reading: view({ name: "temperature", sort: "read", type: "number", of: "temperatureC", unit: "Cel" }),
  state: view({ name: "door", sort: "read", type: "boolean", of: "door" }),
  toggle: view({ name: "onOff", sort: "set", type: "boolean" }),
  figure: view({ name: "rest", sort: "set", type: "integer", unit: "s", min: 60, max: 3_600, title: "Rest" }),
  level: view({ name: "level", sort: "set", type: "integer", unit: "%", min: 1, max: 100 }),
  choice: view({ name: "scent", sort: "set", type: "choice", values: ["pine", "citrus"], title: "Scent" }),
  colour: view({ name: "color", sort: "set", type: "colour" }),
  command: view({ name: "puff", sort: "do", title: "Puff" }, { why: "chat" }),
} as const satisfies Readonly<Record<(typeof CONTROL_KINDS)[number], ControlView>>;

async function shown(one: ControlView, now?: ControlNow, more: { readonly isOut?: boolean } = {}) {
  const sent: CapabilityValue[] = [];
  const page = await mountSettled(
    <div className="setting-rows">
      <Control
        view={one}
        now={now}
        set={async (value) => {
          sent.push(value);
          return await Promise.resolve({ ok: true, value: undefined });
        }}
        {...more}
      />
    </div>,
  );
  return { page, sent };
}

describe("a control of a home", () => {
  it("has a kind for every view, each named in words that nobody wrote for it", async () => {
    expect(Object.keys(VIEWS).toSorted()).toEqual([...CONTROL_KINDS].toSorted());
    const names: (string | null | undefined)[] = [];
    for (const one of Object.values(VIEWS)) names.push(...rowNames((await shown(one)).page));
    expect(names).toEqual(["Temperature", "Door", "Switch", "Rest", "Brightness", "Scent", "Colour", "Puff"]);
  });

  it("shows what is only read, with how old it is once that is too old to go by", async () => {
    const fresh = await shown(VIEWS.reading, { value: 21.4, ageMs: 4_000 });
    expect(rowIn(fresh.page, "Temperature").textContent).toBe("Temperature21.4\u00a0°C");
    const old = await shown(VIEWS.reading, { value: 21.4, ageMs: 7_200_000, stale: true });
    expect(old.page.querySelector(".muted")?.textContent).toBe("21.4\u00a0°C");
    // Its value is dimmed, and how long ago it was stands under it: that says it is too old to go by.
    expect(old.page.textContent).toContain("2 hours ago");
    const door = await shown(VIEWS.state, { value: true, sinceMs: 600_000 });
    expect(rowIn(door.page, "Door").textContent).toContain("open");
    expect(door.page.textContent).toContain("for 10 minutes");
    expect((await shown(VIEWS.reading)).page.textContent).toContain("not known");
  });

  it("switches, and stands still where the next press is not for whoever looks", async () => {
    const free = await shown(VIEWS.toggle, { value: false });
    await clickSettled(free.page.querySelector("[role=switch]"));
    expect(free.sent).toEqual([true]);
    // It may be switched off by anybody, and on by an admin alone.
    const heater = { ...VIEWS.toggle, cannot: { why: "admin", only: "on" } } as const;
    const off = await shown(heater, { value: false });
    expect(off.page.querySelector<HTMLButtonElement>("[role=switch]")?.disabled).toBe(true);
    expect(off.page.textContent).toContain("Only an admin changes it");
    const on = await shown(heater, { value: true });
    expect(on.page.querySelector<HTMLButtonElement>("[role=switch]")?.disabled).toBe(false);
    expect(on.page.textContent).not.toContain("Only an admin");
    const away = await shown(VIEWS.toggle, { value: true }, { isOut: true });
    expect(away.page.querySelector<HTMLButtonElement>("[role=switch]")?.disabled).toBe(true);
  });

  it("slides an amount that somebody has said, and has one that nobody has said typed", async () => {
    const said = await shown(VIEWS.level, { value: 40 });
    const slider = said.page.querySelector<HTMLInputElement>('input[type="range"]');
    expect([slider?.min, slider?.max, slider?.value, slider?.getAttribute("aria-valuetext")]).toEqual(["1", "100", "40", "40%"]);
    const unsaid = await shown(VIEWS.level);
    expect(unsaid.page.querySelector('input[type="range"]')).toBeNull();
    await fill(unsaid.page.querySelector("input"), "55");
    await clickSettled(unsaid.page.querySelector('button[type="submit"]'));
    expect(unsaid.sent).toEqual([55]);
    expect(unsaid.page.textContent).toContain("From 1 to 100 %");
    // An amount that is no whole number and has no step of its own is not a slider of two places.
    const part = await shown(view({ name: "mix", sort: "set", type: "number", min: 0, max: 1 }), { value: 0.35 });
    const fine = part.page.querySelector<HTMLInputElement>('input[type="range"]');
    expect([fine?.step, fine?.value]).toEqual(["0.01", "0.35"]);
  });

  it("offers the usual lengths of time, the named values and the named colours", async () => {
    const rest = await shown(VIEWS.figure, { value: 300 });
    expect(rest.page.querySelector('[role="combobox"]')?.textContent).toContain("5 minutes");
    const scent = await shown(VIEWS.choice, { value: "pine" });
    expect(scent.page.querySelector('[role="combobox"]')?.textContent).toContain("pine");
    const colour = await shown(VIEWS.colour, { value: { hue: 120, saturation: 100 } });
    const pressed = (): (string | null)[] =>
      [...colour.page.querySelectorAll('[aria-pressed="true"]')].map((one) => one.getAttribute("aria-label"));
    expect(pressed()).toEqual(["Green"]);
    await clickSettled(colour.page.querySelector('[aria-label="Blue"]'));
    expect(colour.sent).toEqual([{ hue: 235, saturation: 100 }]);
    // One that is none of those that people name shows none of them pressed.
    const odd = await shown(VIEWS.colour, { value: { hue: 200, saturation: 20 } });
    expect(odd.page.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  });

  it("says why what is not set here is not, and sets none of it", async () => {
    const puff = await shown(VIEWS.command);
    expect(puff.page.textContent).toContain("Ask for it in a chat");
    expect(puff.page.querySelector("button")).toBeNull();
    const held = await shown({ ...VIEWS.level, cannot: { why: "device" } }, { value: 40 });
    expect(held.page.querySelector("input")).toBeNull();
    expect(rowIn(held.page, "Brightness").textContent).toContain("40%");
    expect(held.page.textContent).toContain("It is changed at the device alone");
    // A switch that nobody presses from a page is no switch on one.
    const locked = await shown({ ...VIEWS.toggle, cannot: { why: "device" } }, { value: true });
    expect(locked.page.querySelector("button")).toBeNull();
    expect(rowIn(locked.page, "Switch").textContent).toContain("on");
    const untold = await shown(VIEWS.reading, { untold: "admin" });
    expect(untold.page.textContent).toContain("Only an admin is told how it is");
  });
});

// @vitest-environment jsdom
import { CONTROL_KINDS, viewOf, type Capability, type CapabilityValue, type ControlNow, type ControlView } from "@tavi/contracts";
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";

import { Control } from "../../src/ui/controls/Control.js";
import type { ControlProps } from "../../src/ui/controls/words.js";
import { clickSettled, fill, mountSettled, settle, slide, unmountAll } from "../support/dom.js";
import { pick } from "../pick.js";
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

async function shown(
  one: ControlView,
  now?: ControlNow,
  {
    held,
    stays = false,
    ...more
  }: Pick<ControlProps, "isOut" | "sending" | "did"> & {
    readonly held?: Promise<void>;
    /** The thing stays as it was, though it took the press: one that rounds what it is told. */
    readonly stays?: boolean;
  } = {},
) {
  const sent: CapabilityValue[] = [];
  // As a page's reader of the home: the answer to a press brings how the thing is now, before the press is answered.
  function Read() {
    const [read, setRead] = useState(now);
    return (
      <div className="setting-rows">
        <Control
          view={one}
          now={read}
          set={async (value) => {
            sent.push(value);
            // A thing that takes its time: the press is on its way until it is let through.
            await held;
            if (!stays) flushSync(() => setRead({ value }));
            return { ok: true, value: undefined };
          }}
          {...more}
        />
      </div>
    );
  }
  const page = await mountSettled(<Read />);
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
    // A door that was open so long ago is as little to go by as a figure.
    expect((await shown(VIEWS.state, { value: true, said: "Open" })).page.querySelector(".muted")).toBeNull();
    const ajar = await shown(VIEWS.state, { value: true, said: "Open", ageMs: 7_200_000, stale: true });
    expect(ajar.page.querySelector(".muted")?.textContent).toBe("Open");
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
    // One that nobody has said anything of says so beside its switch, which stands at off whatever it is.
    expect(free.page.querySelector(".setting-value")).toBeNull();
    for (const unsaid of [await shown(VIEWS.toggle), await shown(VIEWS.toggle, {})]) {
      const words = unsaid.page.querySelector(".setting-value");
      expect(words?.textContent).toBe("not known");
      // A screen reader is given the words with the switch, which would else say "off" alone.
      const box = unsaid.page.querySelector("[role=switch]");
      expect(box?.getAttribute("aria-describedby")?.split(" ")).toContain(words?.id);
      // Pressed, it says what was chosen and no more that it is not known.
      await clickSettled(box);
      expect(unsaid.page.querySelector(".setting-value")).toBeNull();
    }
  });

  it("slides an amount that somebody has said, and one that nobody has said with no thumb until it is set", async () => {
    const said = await shown(VIEWS.level, { value: 40 });
    const slider = said.page.querySelector<HTMLInputElement>('input[type="range"]');
    expect([slider?.min, slider?.max, slider?.value, slider?.getAttribute("aria-valuetext")]).toEqual(["1", "100", "40", "40%"]);
    // Its track is drawn under it, filled as far as its amount: 39 of the 99 steps between its ends.
    const along = (page: Element) => Number(page.querySelector<HTMLElement>(".slider")?.style.getPropertyValue("--slider-along"));
    expect(along(said.page)).toBeCloseTo(39 / 99);
    expect(said.page.querySelectorAll(".slider-track > .slider-fill")).toHaveLength(1);
    expect(said.page.querySelector(".setting-slider-unsaid")).toBeNull();
    // Nobody has said it: a thumb would stand at an amount as if that were it, so it has none, and says so.
    const unsaid = await shown(VIEWS.level);
    const bare = unsaid.page.querySelector<HTMLInputElement>('input[type="range"]');
    expect(unsaid.page.querySelector(".setting-slider-unsaid")).not.toBeNull();
    expect(bare?.getAttribute("aria-valuetext")).toBe("not known");
    expect(rowIn(unsaid.page, "Brightness").textContent).toBe("Brightnessnot known");
    expect(along(unsaid.page)).toBe(0);
    // Let go at the very end that it is drawn at, it is set to that: nothing was there before.
    await slide(bare, "1");
    expect(unsaid.sent).toEqual([1]);
    // A browser says no change of a value that did not move: a key or a pointer that is let go there sets it, once.
    const byKey = await shown(VIEWS.level);
    const keyed = byKey.page.querySelector<HTMLInputElement>('input[type="range"]');
    await act(async () => void keyed?.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true })));
    expect(byKey.sent).toEqual([]);
    await act(async () => {
      keyed?.dispatchEvent(new KeyboardEvent("keyup", { key: "Home", bubbles: true }));
      // What a browser that does say the change says after it is the same press.
      keyed?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(byKey.sent).toEqual([1]);
    const byPointer = await shown(VIEWS.level);
    await act(
      async () => void byPointer.page.querySelector('input[type="range"]')?.dispatchEvent(new Event("pointerup", { bubbles: true })),
    );
    await settle();
    expect(byPointer.sent).toEqual([1]);
    // One that somebody has said is set by a change alone: a key let go where it stands sets nothing.
    await act(async () => void slider?.dispatchEvent(new KeyboardEvent("keyup", { key: "Home", bubbles: true })));
    expect(said.sent).toEqual([]);
    // One whose ends nobody knows is typed.
    const open = await shown(view({ name: "gain", sort: "set", type: "integer", min: 1, title: "Gain" }));
    expect(open.page.querySelector('input[type="range"]')).toBeNull();
    expect(open.page.querySelector(".setting-unit")).toBeNull();
    await fill(open.page.querySelector("input"), "55");
    await clickSettled(open.page.querySelector('button[type="submit"]'));
    expect(open.sent).toEqual([55]);
    // A bare figure says nothing of how much it is: its unit stands beside the field, where no ends say it.
    const every = await shown(view({ name: "every", sort: "set", type: "integer", min: 1, unit: "s", title: "Reports every" }), {
      value: 30,
    });
    expect(every.page.querySelector(".setting-unit")?.textContent).toBe("s");
    // A reader of the screen is given it with the field.
    const unit = every.page.querySelector(".setting-unit");
    expect(every.page.querySelector("input")?.getAttribute("aria-describedby")?.split(" ")).toContain(unit?.id);
    expect(unit?.id).not.toBe("");
    const ended = await shown(view({ name: "wait", sort: "set", type: "number", min: 0.5, max: 2.5, unit: "V", title: "Level" }), {
      value: 1,
    });
    expect(ended.page.querySelector(".setting-unit")).toBeNull();
    // An amount that is no whole number and has no step of its own is not a slider of two places.
    const part = await shown(view({ name: "mix", sort: "set", type: "number", min: 0, max: 1 }), { value: 0.35 });
    const fine = part.page.querySelector<HTMLInputElement>('input[type="range"]');
    expect([fine?.step, fine?.value]).toEqual(["0.01", "0.35"]);
  });

  it("says under a control that a press is on its way, then what it did, and dims nothing once it is done", async () => {
    let through = (): void => undefined;
    const held = new Promise<void>((done) => {
      through = done;
    });
    const lamp = await shown(VIEWS.level, { value: 40 }, { held, sending: "Telling it…", did: "Set to 40% here, 06:00" });
    const row = rowIn(lamp.page, "Brightness");
    const line = () => [...row.querySelectorAll(".setting-help, .setting-help .setting-line")].at(-1)?.textContent;
    // What an earlier press did stands under it.
    expect(line()).toBe("Set to 40% here, 06:00");
    expect(row.className).not.toContain("setting-saving");
    await slide(row.querySelector('input[type="range"]'), "70");
    // On its way: the slider shows what was chosen, its row is marked for the page to dim, and the line says so.
    expect(row.querySelector<HTMLInputElement>('input[type="range"]')?.value).toBe("70");
    expect(row.className).toContain("setting-saving");
    expect(line()).toBe("Telling it…");
    await act(async () => {
      through();
      await held;
    });
    await settle();
    expect(row.className).not.toContain("setting-saving");
    expect(line()).toBe("Set to 40% here, 06:00");
    // A switch says it under its row too, and not beside the switch.
    let pass = (): void => undefined;
    const slow = new Promise<void>((done) => {
      pass = done;
    });
    const plug = await shown(VIEWS.toggle, { value: false }, { held: slow, sending: "Telling it…" });
    await clickSettled(plug.page.querySelector("[role=switch]"));
    expect(rowIn(plug.page, "Switch").querySelector(".setting-help")?.textContent).toBe("Telling it…");
    expect(rowIn(plug.page, "Switch").querySelector(".setting-control")?.textContent).toBe("");
    await act(async () => {
      pass();
      await slow;
    });
  });

  it("shows what the thing took once a press has answered, and not what was pressed", async () => {
    function Lamp() {
      const [now, setNow] = useState<ControlNow>({ value: 40 });
      return (
        <div className="setting-rows">
          <Control
            view={VIEWS.level}
            now={now}
            set={async () => {
              await Promise.resolve();
              // The answer brings how it is now, before the press itself is answered: a lamp of few steps took 68.
              flushSync(() => setNow({ value: 68 }));
              return { ok: true, value: undefined };
            }}
          />
        </div>
      );
    }
    const page = await mountSettled(<Lamp />);
    const slider = () => rowIn(page, "Brightness").querySelector<HTMLInputElement>('input[type="range"]');
    await slide(slider(), "70");
    await settle();
    expect([slider()?.value, slider()?.getAttribute("aria-valuetext")]).toEqual(["68", "68%"]);
  });

  it("goes back to how the thing is where it stayed as it was, though the press was taken", async () => {
    // A lamp that rounds what it is told: 5,597 K is the 5,590 K that it already has, and no new value follows.
    const tone = view({ name: "colorTemp", sort: "set", type: "integer", unit: "K", min: 2000, max: 6500 });
    const lamp = await shown(tone, { value: 5590 }, { stays: true });
    const slider = () => rowIn(lamp.page, "White tone").querySelector<HTMLInputElement>('input[type="range"]');
    await slide(slider(), "5597");
    await settle();
    expect(lamp.sent).toEqual([5597]);
    expect(slider()?.value).toBe("5590");
  });

  it("keeps a second choice that was made while the first was on its way, and sends it next", async () => {
    const told: number[] = [];
    const answers: (() => void)[] = [];
    function Lamp() {
      const [now, setNow] = useState<ControlNow>({ value: 40 });
      return (
        <div className="setting-rows">
          <Control
            view={VIEWS.level}
            now={now}
            set={async (value) => {
              told.push(value as number);
              await new Promise<void>((resolve) => answers.push(resolve));
              flushSync(() => setNow({ value: value as number }));
              return { ok: true, value: undefined };
            }}
          />
        </div>
      );
    }
    const page = await mountSettled(<Lamp />);
    const slider = () => rowIn(page, "Brightness").querySelector<HTMLInputElement>('input[type="range"]');
    await slide(slider(), "60");
    await slide(slider(), "80");
    // The first is answered with what the lamp took of it: the newer choice still stands in the slider.
    await act(async () => {
      answers[0]?.();
      await Promise.resolve();
    });
    expect([told, slider()?.value]).toEqual([[60, 80], "80"]);
    await act(async () => {
      answers[1]?.();
      await Promise.resolve();
    });
    await settle();
    expect(slider()?.value).toBe("80");
  });

  it("puts back how it was where the press was refused, whatever was read meanwhile", async () => {
    function Lamp() {
      const [now, setNow] = useState<ControlNow>({ value: 40 });
      return (
        <div className="setting-rows">
          <Control
            view={VIEWS.level}
            now={now}
            set={async () => {
              await Promise.resolve();
              // Somebody else dimmed it while the press was on its way.
              flushSync(() => setNow({ value: 20 }));
              return { ok: false, message: "It did not answer." };
            }}
          />
        </div>
      );
    }
    const page = await mountSettled(<Lamp />);
    const slider = () => rowIn(page, "Brightness").querySelector<HTMLInputElement>('input[type="range"]');
    await slide(slider(), "70");
    await settle();
    expect(slider()?.value).toBe("20");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("It did not answer.");
  });

  it("draws a white light's tone on a track of flat steps, its word over its figure, and dims one that is not in use", async () => {
    const tone = view({ name: "colorTemp", sort: "set", type: "integer", unit: "K", min: 2000, max: 6500 });
    const white = await shown(tone, { value: 3330 });
    const row = rowIn(white.page, "White tone");
    expect(row.querySelectorAll(".slider-track > .slider-step")).toHaveLength(5);
    expect(row.querySelector(".slider-fill")).toBeNull();
    expect(row.querySelector<HTMLElement>(".slider-step")?.style.background).toBe("hsl(var(--tone-1))");
    expect([...row.querySelectorAll(".setting-slider > span:last-child > span")].map((part) => part.textContent)).toEqual([
      "Warm",
      "3,330\u00a0K",
    ]);
    // A reader of the screen hears both in one.
    expect(row.querySelector("input")?.getAttribute("aria-valuetext")).toBe("Warm · 3,330\u00a0K");
    expect(row.className).not.toContain("setting-idle");
    // In a colour, the lamp still says the white that it had: it is dimmed, and says why.
    const idle = await shown(tone, { value: 3330, idle: true });
    const dimmed = rowIn(idle.page, "White tone");
    expect(dimmed.className).toContain("setting-idle");
    expect(dimmed.querySelector(".setting-help")?.textContent).toBe("Not in use while a colour is on");
    // Setting it is what puts it in use again.
    expect(dimmed.querySelector<HTMLInputElement>("input")?.disabled).toBe(false);
  });

  it("goes back to the colour and the length that the thing has where it stayed as it was, though the press was taken", async () => {
    // A lamp that takes the press and keeps its green: the blue that was pressed is not left standing as if it were lit.
    const colour = await shown(VIEWS.colour, { value: { hue: 120, saturation: 100 } }, { stays: true });
    const pressed = (): (string | null)[] =>
      [...colour.page.querySelectorAll('[aria-pressed="true"]')].map((one) => one.getAttribute("aria-label"));
    await clickSettled(colour.page.querySelector('[aria-label="Blue"]'));
    await settle();
    expect(colour.sent).toEqual([{ hue: 235, saturation: 100 }]);
    expect(pressed()).toEqual(["Green"]);
    // And a rest that keeps its five minutes.
    const rest = await shown(VIEWS.figure, { value: 300 }, { stays: true });
    await pick(rest.page.querySelector('[role="combobox"]'), "600");
    await settle();
    expect(rest.sent).toEqual([600]);
    expect(rest.page.querySelector('[role="combobox"]')?.textContent).toContain("5 minutes");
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
    // Each is drawn in the page's own colour of that name, and the pressed one has a mark in it as well as a ring.
    const green = colour.page.querySelector<HTMLElement>('[aria-label="Green"]');
    expect(green?.style.getPropertyValue("--swatch")).toBe("hsl(var(--swatch-green, 120 100% 50%))");
    expect(colour.page.querySelectorAll(".swatch > .icon")).toHaveLength(1);
    expect(green?.querySelector(".icon")).not.toBeNull();
    // Where they do not fit in one line they stand in two of as many each.
    expect(colour.page.querySelector<HTMLElement>(".setting-swatches")?.style.getPropertyValue("--swatches-half")).toBe("4");
    await clickSettled(colour.page.querySelector('[aria-label="Blue"]'));
    expect(colour.sent).toEqual([{ hue: 235, saturation: 100 }]);
    // The owner says which colours there are to press, and what each is called to whoever looks.
    const named = await shown(
      {
        ...VIEWS.colour,
        colours: [
          { id: "red", label: "Червено", hue: 0, saturation: 100 },
          { id: "amber", label: "Кехлибар", hue: 40, saturation: 90 },
        ],
      },
      { value: { hue: 0, saturation: 100 } },
    );
    expect([...named.page.querySelectorAll(".swatch")].map((one) => one.getAttribute("aria-label"))).toEqual(["Червено", "Кехлибар"]);
    await clickSettled(named.page.querySelector('[aria-label="Кехлибар"]'));
    expect(named.sent).toEqual([{ hue: 40, saturation: 90 }]);
    // One of the owner's that the page has no name for is found pressed all the same.
    const amber = await shown(
      { ...VIEWS.colour, colours: [{ id: "amber", label: "Кехлибар", hue: 40, saturation: 90 }] },
      { value: { hue: 40, saturation: 90 } },
    );
    expect(amber.page.querySelector('[aria-label="Кехлибар"]')?.getAttribute("aria-pressed")).toBe("true");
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

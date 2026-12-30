// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SAVED_SAID_MS, useSetting } from "../../src/hooks/use-setting.js";
import type { Outcome } from "../../src/lib/ipc.js";
import { Details } from "../../src/ui/Details.js";
import { SettingGroup } from "../../src/ui/SettingGroup.js";
import { ActionRow, ChoiceRow, LinkRow, SliderRow, SwitchRow, TextRow, ValueRow } from "../../src/ui/SettingRow.js";
import { pick, selected } from "../pick.js";
import { button, clickSettled, fill, flush, mountSettled, rerender, settle } from "../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => void vi.useRealTimers());

/** An owner that keeps one value: it takes what `refuse` does not name, when `hold` lets it answer. */
function keeper<T>(first: T, { refuse, hold }: { readonly refuse?: string; readonly hold?: () => Promise<void> } = {}) {
  const sent: T[] = [];
  function Kept({ children }: { readonly children: (setting: ReturnType<typeof useSetting<T>>) => React.ReactNode }) {
    const [value, setValue] = useState(first);
    const setting = useSetting(value, async (next): Promise<Outcome<unknown>> => {
      sent.push(next);
      await hold?.();
      if (refuse !== undefined) return { ok: false, message: refuse };
      setValue(next);
      return { ok: true, value: undefined };
    });
    return <>{children(setting)}</>;
  }
  return { sent, Kept };
}
/** The words an element is named or described by. */
const words = (element: Element | null | undefined, by: "aria-labelledby" | "aria-describedby"): string =>
  (element?.getAttribute(by) ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

describe("a setting's row", () => {
  it("turns on and off at once, says that it was saved, and then no longer", async () => {
    const { sent, Kept } = keeper(false);
    const view = await mountSettled(
      <Kept>{(setting) => <SwitchRow label="Video" help="From a prompt or a picture." setting={setting} />}</Kept>,
    );
    const control = view.querySelector("[role=switch]");
    expect([control?.getAttribute("aria-label"), words(control, "aria-describedby")]).toEqual(["Video", "From a prompt or a picture."]);
    expect(view.querySelector("[role=status]")?.textContent).toBe("");
    vi.useFakeTimers();
    await clickSettled(control, () => flush(6));
    expect([sent, control?.getAttribute("aria-checked")]).toEqual([[true], "true"]);
    expect(view.querySelector("[role=status]")?.textContent).toContain("Saved");
    await act(async () => void (await vi.advanceTimersByTimeAsync(SAVED_SAID_MS)));
    expect(view.querySelector("[role=status]")?.textContent).toBe("");
  });

  it("puts the value from before back when it was refused, and says why beside it", async () => {
    const { Kept } = keeper(true, { refuse: "Somebody else changed it" });
    const view = await mountSettled(<Kept>{(setting) => <SwitchRow label="Video" setting={setting} />}</Kept>);
    const control = view.querySelector("[role=switch]") as HTMLElement;
    await clickSettled(control);
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(view.querySelector("[role=alert]")?.textContent).toBe("Somebody else changed it");
    expect(words(control, "aria-describedby")).toBe("Somebody else changed it");
    expect(view.textContent).not.toContain("Saved");
  });

  it("sends a change made meanwhile after the one on its way, and of several only the last", async () => {
    const answers: (() => void)[] = [];
    const { sent, Kept } = keeper(0, { hold: () => new Promise((resolve) => answers.push(resolve)) });
    let setting: ReturnType<typeof useSetting<number>> | undefined;
    await mountSettled(
      <Kept>
        {(now) => {
          setting = now;
          return null;
        }}
      </Kept>,
    );
    for (const next of [1, 2, 3]) act(() => setting?.set(next));
    expect([sent, setting?.value, setting?.saving]).toEqual([[1], 3, true]);
    answers.shift()?.();
    await settle();
    expect([sent, setting?.value]).toEqual([[1, 3], 3]);
    answers.shift()?.();
    await settle();
    expect([setting?.value, setting?.saving, setting?.saved]).toEqual([3, false, true]);
  });

  it("offers one of several by name", async () => {
    const { sent, Kept } = keeper("en");
    const view = await mountSettled(
      <Kept>
        {(setting) => (
          <ChoiceRow label="Language" help="In your chats." setting={setting}>
            <option value="en">English</option>
            <option value="bg">Български</option>
          </ChoiceRow>
        )}
      </Kept>,
    );
    const choice = view.querySelector("[data-value]");
    expect(choice?.getAttribute("aria-label")).toBe("Language");
    await pick(choice, "bg");
    expect([sent, selected(view.querySelector("[data-value]"))]).toEqual([["bg"], "bg"]);
  });

  it("saves an amount where the slider is let go, and says it with its unit", async () => {
    const { sent, Kept } = keeper(60);
    const view = await mountSettled(
      <Kept>{(setting) => <SliderRow label="Volume" min={0} max={100} say={(value) => `${String(value)}%`} setting={setting} />}</Kept>,
    );
    const slider = view.querySelector("input") as HTMLInputElement;
    expect([words(slider, "aria-labelledby"), slider.getAttribute("aria-valuetext")]).toEqual(["Volume", "60%"]);
    const drag = (value: string): void => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, value);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    };
    act(() => drag("70"));
    act(() => drag("80"));
    expect([sent, view.textContent]).toEqual([[], "Volume80%"]);
    act(() => void slider.dispatchEvent(new Event("change", { bubbles: true })));
    await settle();
    expect([sent, slider.value]).toEqual([[80], "80"]);
  });

  it("shows Save beside words once they are changed, and takes them back on Cancel", async () => {
    const { sent, Kept } = keeper("Alex");
    const view = await mountSettled(<Kept>{(setting) => <TextRow label="Name" setting={setting} />}</Kept>);
    const input = view.querySelector("input");
    expect(button(view, "Save")).toBeUndefined();
    await fill(input, "Sasha");
    button(view, "Cancel")?.focus();
    await clickSettled(button(view, "Cancel"));
    expect([input?.value, button(view, "Save"), sent]).toEqual(["Alex", undefined, []]);
    expect(document.activeElement).toBe(input);
    await fill(input, "  ");
    expect(button(view, "Save")?.disabled).toBe(true);
    await fill(input, " Sasha ");
    button(view, "Save")?.focus();
    await clickSettled(button(view, "Save"));
    expect([sent, input?.value, button(view, "Save")]).toEqual([["Sasha"], "Sasha", undefined]);
    expect(view.textContent).toContain("Saved");
    expect(document.activeElement).toBe(input);
    expect(view.querySelector<HTMLLabelElement>("label")?.control).toBe(input);
  });

  it("says that words are being saved until the owner has them", async () => {
    let answer = (): void => undefined;
    const { Kept } = keeper("Alex", { hold: () => new Promise((resolve) => (answer = resolve)) });
    const view = await mountSettled(<Kept>{(setting) => <TextRow label="Name" setting={setting} />}</Kept>);
    await fill(view.querySelector("input"), "Sasha");
    await clickSettled(button(view, "Save"));
    expect(button(view, "Saving…")?.disabled).toBe(true);
    answer();
    await settle();
    expect([button(view, "Saving…"), button(view, "Save")]).toEqual([undefined, undefined]);
  });

  it("says no longer why words were refused once they are typed over, the old ones included", async () => {
    const { Kept } = keeper("Alex", { refuse: "Somebody here is called Maya already" });
    const view = await mountSettled(<Kept>{(setting) => <TextRow label="Name" setting={setting} />}</Kept>);
    const input = view.querySelector("input");
    await fill(input, "Maya");
    await clickSettled(button(view, "Save"));
    await fill(input, "Alex");
    expect([input?.getAttribute("aria-invalid"), view.querySelector("[role=alert]")]).toEqual([null, null]);
  });

  it("keeps a button, and the keyboard on it, while its words change", async () => {
    const row = (label: string) => <ActionRow label="Profile" deeds={[{ label, name: "Clear profile…", onPress: () => undefined }]} />;
    let say = (_label: string): void => undefined;
    function Changing() {
      const [label, setLabel] = useState("Clear…");
      say = setLabel;
      return row(label);
    }
    const view = await mountSettled(<Changing />);
    const pressed = view.querySelector("button");
    pressed?.focus();
    act(() => say("Clearing…"));
    expect([view.querySelector("button"), document.activeElement]).toEqual([pressed, pressed]);
  });

  it("keeps refused words as they were typed, to be put right", async () => {
    const { Kept } = keeper("Alex", { refuse: "Somebody here is called Maya already" });
    const view = await mountSettled(<Kept>{(setting) => <TextRow label="Name" setting={setting} />}</Kept>);
    const input = view.querySelector("input");
    await fill(input, "Maya");
    await clickSettled(button(view, "Save"));
    expect([input?.value, input?.getAttribute("aria-invalid")]).toEqual(["Maya", "true"]);
    expect(words(input, "aria-describedby")).toBe("Somebody here is called Maya already");
    await clickSettled(button(view, "Cancel"));
    expect([input?.value, view.querySelector("[role=alert]")]).toEqual(["Alex", null]);
  });

  it("has at most two buttons, and the rest behind More", async () => {
    const pressed: string[] = [];
    const press = (what: string) => () => void pressed.push(what);
    const view = await mountSettled(
      <ActionRow
        label="Phone"
        help="At home"
        state="Online"
        deeds={[{ label: "Sign out", name: "Sign out Phone", onPress: press("out") }]}
        more={[{ label: "Forget", danger: true, onSelect: press("forget") }]}
      />,
    );
    await clickSettled(view.querySelector('[aria-label="Sign out Phone"]') as HTMLElement);
    await clickSettled(view.querySelector('[aria-label="More for Phone"]') as HTMLElement);
    await clickSettled(document.querySelector('[role="menuitem"]') as HTMLElement);
    expect(pressed).toEqual(["out", "forget"]);
    expect(view.textContent).toContain("Online");
  });

  it("keeps the focus on a button that is at work, whose presses do nothing meanwhile", async () => {
    let pressed = 0;
    const row = (busy: boolean) => <ActionRow label="Phone" busy={busy} deeds={[{ label: "Test", onPress: () => (pressed += 1) }]} />;
    const view = await mountSettled(row(false));
    const test = view.querySelector("button") as HTMLButtonElement;
    test.focus();
    await clickSettled(test);
    await rerender(row(true));
    expect(document.activeElement).toBe(test);
    expect(test.getAttribute("aria-disabled")).toBe("true");
    await clickSettled(test);
    expect(pressed).toBe(1);
  });

  it("opens a page from anywhere on it, tells what is so, and folds away what few need, all in a named group", async () => {
    const view = await mountSettled(
      <SettingGroup title="Tools" about="What Tavi may use.">
        <LinkRow
          label="Web search"
          help="Where it looks"
          value="Tavily"
          link={(className, children) => (
            <a className={className} href="/settings/abilities/web-search">
              {children}
            </a>
          )}
        />
        <ValueRow label="Weather" value="Open-Meteo" details={<Details of="Weather">tavi weather</Details>} />
      </SettingGroup>,
    );
    expect(words(view.querySelector("section"), "aria-labelledby")).toBe("Tools");
    expect(view.querySelector("a")?.textContent).toBe("Web searchWhere it looksTavily");
    const details = view.querySelector("details");
    expect([details?.open, details?.querySelector("summary")?.getAttribute("aria-label")]).toEqual([false, "Details: Weather"]);
  });
});

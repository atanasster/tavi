// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { delay } from "../../src/lib/delay.js";
import { Select } from "../../src/ui/Select.js";
import { mount } from "../support/dom.js";

const open = async (page: HTMLElement) => {
  const trigger = page.querySelector<HTMLElement>('[role="combobox"]');
  await act(async () => {
    trigger?.focus();
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // The list moves focus a frame after it opens, and once more 20 ms later.
    await delay(60);
  });
};

describe("a select's focus when it opens", () => {
  // jsdom lays nothing out: the list's scroll to its selected option is a no-op here.
  Element.prototype.scrollIntoView ??= () => undefined;

  it("lands in the search field of a list that asks for it, as the time zone pickers do (SER8 RT-UI-2)", async () => {
    const page = await mount(
      <Select
        aria-label="Time zone"
        value="Europe/Sofia"
        searchable
        focusSearch
        searchPlaceholder="Search zones…"
        onChange={() => undefined}
      >
        <option value="Europe/London">Europe/London</option>
        <option value="Europe/Sofia">Europe/Sofia</option>
      </Select>,
    );
    await open(page);
    const active = document.activeElement as HTMLElement | null;
    expect(active?.tagName).toBe("INPUT");
    expect(active?.getAttribute("placeholder")).toBe("Search zones…");
  });

  it("stays on the chosen option of a list that does not, searchable or not", async () => {
    const page = await mount(
      <Select aria-label="Pick" value="b" searchable onChange={() => undefined}>
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    await open(page);
    expect(document.activeElement?.getAttribute("role")).toBe("option");
    expect(document.activeElement?.getAttribute("data-value")).toBe("b");
  });
});

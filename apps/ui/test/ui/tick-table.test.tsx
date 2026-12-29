// @vitest-environment jsdom
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { CheckList } from "../../src/ui/CheckList.js";
import { TickTable } from "../../src/ui/TickTable.js";
import { clickSettled, fill, mountSettled } from "../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("a table of ticks", () => {
  it("has a row for each and a column for each thing, a tick named by both, and none where it is not theirs", async () => {
    const onTick = vi.fn();
    const table = (busy: boolean) => (
      <TickTable
        label="Who may what"
        who="Chats"
        columns={[
          { key: "read", label: "Reads it" },
          { key: "use", label: "Uses it" },
        ]}
        rows={[
          {
            key: "ada",
            name: "Ada",
            more: "an admin",
            ticks: { read: { on: true, fixed: true }, use: { on: false, label: "Has it speak" } },
          },
          { key: "hall", name: "Hall", ticks: { read: { on: false } } },
        ]}
        busy={busy}
        onTick={onTick}
      />
    );
    const view = await mountSettled(table(false));
    const boxes = [...view.querySelectorAll("input")];
    expect(boxes.map((box) => box.getAttribute("aria-label"))).toEqual(["Ada: Reads it", "Ada: Has it speak", "Hall: Reads it"]);
    expect(boxes.map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
    expect(view.querySelector("tbody th")?.textContent).toBe("Ada · an admin");
    expect(view.querySelectorAll("td.tick-none")).toHaveLength(1);
    await clickSettled(boxes[1]);
    expect(onTick).toHaveBeenCalledWith("ada", "use", true);
    const saving = await mountSettled(table(true));
    // The keyboard stays where it is while a tick is saved, and another one waits.
    onTick.mockClear();
    const [, second] = saving.querySelectorAll("input");
    expect(second?.disabled).toBe(false);
    expect(saving.querySelector("table")?.getAttribute("aria-busy")).toBe("true");
    await clickSettled(second);
    expect(onTick).not.toHaveBeenCalled();
    expect(second?.checked).toBe(false);
  });
});

describe("a list of ticks", () => {
  it("is found in by typing, and takes so many at most", async () => {
    function Pick() {
      const [chosen, setChosen] = useState<readonly string[]>(["a"]);
      const options = ["a", "b", "c"].map((value) => ({ value, label: `Tool ${value}`, help: value === "a" ? "The first" : undefined }));
      return <CheckList label="Tools" options={options} chosen={chosen} most={2} search="Find a tool" onChange={setChosen} />;
    }
    const view = await mountSettled(<Pick />);
    const boxes = () => [...view.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(view.querySelector("legend")?.textContent).toBe("Tools");
    expect(view.textContent).toContain("The first");
    await fill(view.querySelector('input[type="search"]'), "TOOL B");
    expect(boxes()).toHaveLength(1);
    await clickSettled(boxes()[0]);
    await fill(view.querySelector('input[type="search"]'), "");
    // What was ticked while another was looked for stays, and there is no room for a third.
    expect(boxes().map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [true, false],
      [true, false],
      [false, true],
    ]);
    await clickSettled(boxes()[0]);
    expect(boxes().map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [false, false],
      [true, false],
      [false, false],
    ]);
  });
});

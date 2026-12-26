// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { SettingsNav } from "../../../src/features/settings/SettingsNav.js";
import { Bar } from "../../../src/features/shell/Bar.js";
import { useAsking } from "../../../src/features/shell/use-asking.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { mount } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => undefined;
const DOT = ".unread-dot";

describe("the dot while a device asks to be added", () => {
  it("is worn by Settings and by its Hardware, and says what it is", async () => {
    const shell = async (asking: number) =>
      await mount(
        <InWorkspace>
          <Bar state={{ connection: "ready", runs: [] } as never} route="chat" onRoute={noop} needs={0} asking={asking} />
          <SettingsNav view="general" asking={asking} onView={noop} />
        </InWorkspace>,
      );
    expect((await shell(0)).querySelector(DOT)).toBeNull();
    const dots = [...(await shell(1)).querySelectorAll(DOT)];
    expect(dots.map((dot) => dot.closest("button")?.textContent)).toEqual(["Settings", "Hardware"]);
    expect(dots[0]?.getAttribute("aria-label")).toBe("1 device asks to be added.");
  });

  it("is read by an admin's page alone, and again as time goes by", async () => {
    vi.useFakeTimers();
    try {
      let units: object[] = [];
      const request = vi.fn(async () => ({ ok: true, result: { units } }));
      const client = { request } as unknown as SettingsClient;
      const Asks = ({ enabled }: { readonly enabled: boolean }) => <output>{useAsking(client, enabled, false)}</output>;
      expect((await mount(<Asks enabled={false} />)).textContent).toBe("0");
      expect(request).not.toHaveBeenCalled();
      const view = await mount(<Asks enabled />);
      expect(view.textContent).toBe("0");
      units = [{}];
      await act(async () => vi.advanceTimersByTimeAsync(20_000));
      expect(view.textContent).toBe("1");
    } finally {
      vi.useRealTimers();
    }
  });
});

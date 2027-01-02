// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { SettingsNav } from "../../../src/features/settings/SettingsNav.js";
import type { SettingsView } from "../../../src/features/shell/route.js";
import { button, clickSettled, mountSettled, rerender, settle, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chunk = vi.hoisted(() => ({ away: true, asked: 0 }));
vi.mock("../../../src/features/settings/SettingsList.js", () => ({
  get SettingsList() {
    chunk.asked += 1;
    if (chunk.away) throw new Error("chunk unreachable");
    return () => <p>every page</p>;
  },
}));

afterEach(() => {
  unmountAll();
  vi.restoreAllMocks();
});

const nav = (view: SettingsView) => (
  <InWorkspace>
    <SettingsNav view={view} onOpen={() => undefined} onCollapse={() => undefined} />
  </InWorkspace>
);

it("says in its column that the list of Settings did not come, and fetches it again on another page and on Try again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const page = await mountSettled(nav("models"));
  const alert = () => page.querySelector('.settings-nav [role="alert"]')?.textContent;
  expect(alert()).toContain("chunk unreachable");
  expect(page.querySelector('[aria-label="Hide settings"]')).not.toBeNull();
  expect(chunk.asked).toBe(1);

  await rerender(nav("people"));
  await settle();
  expect(chunk.asked).toBe(2);
  expect(alert()).toContain("chunk unreachable");

  chunk.away = false;
  await clickSettled(button(page, "Try again"));
  expect(alert()).toBeUndefined();
  expect(page.querySelector(".settings-nav")?.textContent).toContain("every page");
});

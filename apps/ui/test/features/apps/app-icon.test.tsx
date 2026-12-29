// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { AppIcon } from "../../../src/features/apps/AppIcon.js";
import { mount, rerender, unmountAll } from "../../support/dom.js";

/** An app's icon: the bridge's, else a drawn one for what kind of app it is. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AppIcon", () => {
  it("loads an icon only from the bridge's plugin route", async () => {
    const served = await mount(<AppIcon category="notes" icon={`/plugin-ui/acme.notes/${"a".repeat(64)}/assets/notes.svg`} />);
    expect(served.querySelector("img")?.getAttribute("src")).toBe(`/plugin-ui/acme.notes/${"a".repeat(64)}/assets/notes.svg`);
    unmountAll();
    for (const icon of ["https://tracker.example/icon.svg", "//tracker.example/icon.svg", undefined]) {
      const view = await mount(<AppIcon category="home" icon={icon} />);
      expect(view.querySelector("img")).toBeNull();
      expect(view.querySelector("svg")).not.toBeNull();
      unmountAll();
    }
  });

  it("shows the drawn one when the icon fails to load", async () => {
    const view = await mount(<AppIcon category="notes" icon="/plugin-ui/acme.notes/x/notes.svg" />);
    await act(async () => view.querySelector("img")?.dispatchEvent(new Event("error")));
    expect(view.querySelector("img")).toBeNull();
    expect(view.querySelector("svg")).not.toBeNull();
    // Another version's icon is tried again.
    await rerender(<AppIcon category="notes" icon="/plugin-ui/acme.notes/y/notes.svg" />);
    expect(view.querySelector("img")?.getAttribute("src")).toBe("/plugin-ui/acme.notes/y/notes.svg");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ConnectingShell } from "../../../src/features/startup/ConnectingShell.js";

/** The page's frame while it connects (UI-30): the shell's shape at once, the line inside it. */
describe("ConnectingShell", () => {
  it("draws the header, the sidebar and the main column, the connecting line in the main column", () => {
    const html = renderToStaticMarkup(<ConnectingShell text="Connecting to the owner…" />);
    expect(html).toContain('class="canvas canvas-connecting" aria-busy="true"');
    expect(html).toContain('<header class="bar"><span class="brand brand-connecting">');
    expect(html).toContain('class="side-panel sidebar" aria-hidden="true"');
    expect(html).toMatch(/<main class="main" id="main"><p class="message" role="status">Connecting to the owner…<\/p><\/main>/);
  });

  it("is the bare frame before the language loads, and leaves the sidebar out on a phone", () => {
    const html = renderToStaticMarkup(<ConnectingShell phone />);
    expect(html).toContain('<p class="message" role="status"></p>');
    expect(html).not.toContain("sidebar");
  });
});

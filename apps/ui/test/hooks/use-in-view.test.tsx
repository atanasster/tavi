// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { useInView } from "../../src/hooks/use-in-view.js";
import { mount } from "../support/dom.js";
import { playedScreen, tabShown } from "../support/in-view.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Seen() {
  const [inView, frame] = useInView<HTMLParagraphElement>();
  return <p ref={frame}>{inView ? "in view" : "not in view"}</p>;
}

it("is in view while it is on screen in a tab that is shown, and not once it is scrolled away or the tab is hidden", async () => {
  const screen = playedScreen();
  const view = await mount(<Seen />);
  expect(view.textContent).toBe("not in view");
  await screen.show(true);
  expect(view.textContent).toBe("in view");
  await tabShown(false);
  expect(view.textContent).toBe("not in view");
  await tabShown(true);
  expect(view.textContent).toBe("in view");
  await screen.show(false);
  expect(view.textContent).toBe("not in view");
});

it("is in view for as long as its tab is shown where a browser cannot say what is on screen", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const view = await mount(<Seen />);
  expect(view.textContent).toBe("in view");
  await tabShown(false);
  expect(view.textContent).toBe("not in view");
});

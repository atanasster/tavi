import { act } from "react";
import { vi } from "vitest";

/**
 * A page whose elements come on screen and leave it as a test says: every `IntersectionObserver` made after this is one
 * of `watched`, in the order they were made, and says nothing by itself.
 */
export function playedScreen(): {
  /** Puts what the observers from `from` on watch on screen, or takes it off. */
  readonly show: (isOn: boolean, from?: number) => Promise<void>;
  readonly watched: () => number;
} {
  const seen: ((isIntersecting: boolean) => void)[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly #say: (entries: readonly { readonly isIntersecting: boolean }[]) => void;
      constructor(say: (entries: readonly { readonly isIntersecting: boolean }[]) => void) {
        this.#say = say;
      }
      observe(): void {
        seen.push((isIntersecting) => this.#say([{ isIntersecting }]));
      }
      disconnect(): void {}
    },
  );
  return {
    show: async (isOn, from = 0) => await act(async () => seen.slice(from).forEach((say) => say(isOn))),
    watched: () => seen.length,
  };
}

/** Hides the tab, or shows it again, as a person who goes to another does. */
export async function tabShown(isShown: boolean): Promise<void> {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(isShown ? "visible" : "hidden");
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
}

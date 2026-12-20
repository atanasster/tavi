/**
 * The canvas's stand-in for `@tavi/contracts`' `hint-screen.ts` (`vite.config.ts` puts it in that module's place).
 * The canvas never screens a recognition hint: the owner does, where it compiles them for a device and when
 * `voice.hints` is set. The schemas that screen are only built here, never parsed, so these never run; if one ever
 * does, it says so instead of letting a hint through unscreened.
 */

const screenedOnTheOwner = (): never => {
  throw new Error("a recognition hint is screened on the owner, not in the web canvas");
};

export const hintRefusalCode: (text: string) => "words" | "marks" | "orders" | undefined = screenedOnTheOwner;
export const mishearingRefusalCode: (heard: string) => "words" | "marks" | "orders" | "everyday" | undefined = screenedOnTheOwner;

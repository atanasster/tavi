import { optionalImport } from "./optional-import.js";

/** The `terminal-ui` pack's packages, which the terminal UI's chunk imports statically: Ink, and the React it renders with. */
const TERMINAL_UI_PACKAGES = ["ink", "react"] as const;

/** The terminal UI: `tavi chat` and onboarding's interactive prompter. */
type TerminalUi = typeof import("../tui/index.js");

/**
 * The terminal UI, or `undefined` when the `terminal-ui` pack is not installed. Loaded for the command that needs
 * it alone: no other command pays for React, Ink and Yoga.
 */
export async function loadTerminalUi(): Promise<TerminalUi | undefined> {
  return await optionalImport<TerminalUi>("../tui/index.js", TERMINAL_UI_PACKAGES, () => import("../tui/index.js"));
}

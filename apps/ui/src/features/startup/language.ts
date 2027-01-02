import { delay } from "../../lib/delay.js";
import type { Outcome } from "../../lib/ipc.js";

/**
 * Takes up the language that is set for the home before anything of the page is drawn, so that nothing is shown first
 * in the browser's. It waits for the home no longer than `withinMs`, and a home that does not say is not asked twice: a
 * page that is drawn late is worse than one that is in another language for a moment.
 */
export async function takeUpLanguage<L extends string>(
  said: () => Promise<Outcome<{ readonly locale?: L | undefined }>>,
  speak: (locale: L) => Promise<unknown>,
  withinMs: number,
): Promise<void> {
  const home = await Promise.race([said(), delay(withinMs).then(() => undefined)]);
  if (home?.ok === true && home.value.locale !== undefined) await speak(home.value.locale);
}

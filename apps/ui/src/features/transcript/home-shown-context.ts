import { createContext } from "react";

import type { createHomeShown, HomeShown } from "./home-shown.js";

/**
 * Where a chat's cards of the home find what reads it. Apart from the reader itself, which comes with the first card: the
 * page's first load carries neither, as most chats show nothing of a home.
 */

/** The page's reader of what its chats show of the home; none until a card asks for it, and none above a transcript that is drawn without the app around it. */
export const HomeShownContext = createContext<HomeShown | undefined>(undefined);

/** Has the page make its reader, which every card then shares; undefined where no page reads the home. */
export const MakeHomeShownContext = createContext<((make: typeof createHomeShown) => void) | undefined>(undefined);

/**
 * Whether the turn that a card stands under is not its chat's latest. Its words are of then and the card is of now:
 * "The lamp is off" over a card that says On reads as a contradiction, unless the card says that it is the later one.
 */
export const EarlierTurnContext = createContext(false);

/**
 * Whether a turn began after the one at `index`. A prompt that waits its turn has asked nothing yet: the card of the
 * answer that is still being written is as new as it can be.
 */
export const hasLaterTurn = (runs: readonly { readonly queued?: boolean | undefined }[], index: number): boolean =>
  runs.slice(index + 1).some(({ queued }) => queued !== true);

/** Opens the home's page, where all of it is. */
export const OpenHomePageContext = createContext<(() => void) | undefined>(undefined);

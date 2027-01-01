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

/** Opens the home's page, where all of it is. */
export const OpenHomePageContext = createContext<(() => void) | undefined>(undefined);

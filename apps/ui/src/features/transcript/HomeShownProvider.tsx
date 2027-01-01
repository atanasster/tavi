import type { CataloguePayload } from "@tavi/contracts";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { ask } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";
import { HomeShownContext, MakeHomeShownContext, OpenHomePageContext } from "./home-shown-context.js";
import type { createHomeShown } from "./home-shown.js";

/**
 * One reader of the home for every chat under it, which asks the owner as whoever is signed in; `onOpenHomePage` opens the
 * home's page. It is made once the first card of the home is drawn, by what that card brings with it.
 */
export function HomeShownProvider({
  onOpenHomePage,
  children,
}: {
  readonly onOpenHomePage: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { client } = useWorkspace();
  const [make, setMake] = useState<typeof createHomeShown>();
  // A function kept as state is handed over in another, or React would call it.
  const makeHome = useCallback((made: typeof createHomeShown) => setMake(() => made), []);
  const home = useMemo(() => make?.(async <T,>(payload: CataloguePayload) => await ask<T>(client, "catalogue", payload)), [client, make]);
  useEffect(() => () => home?.close(), [home]);
  return (
    <MakeHomeShownContext.Provider value={makeHome}>
      <HomeShownContext.Provider value={home}>
        <OpenHomePageContext.Provider value={onOpenHomePage}>{children}</OpenHomePageContext.Provider>
      </HomeShownContext.Provider>
    </MakeHomeShownContext.Provider>
  );
}

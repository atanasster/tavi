import type { CataloguePayload } from "@tavi/contracts";
import { useEffect, useMemo, type ReactNode } from "react";

import { ask } from "../../lib/ipc.js";
import { useWorkspace } from "../shell/Workspace.js";
import { createHomeShown, HomeShownContext, OpenHomePageContext } from "./home-shown.js";

/** One reader of the home for every chat under it, which asks the owner as whoever is signed in; `onOpenHomePage` opens the home's page. */
export function HomeShownProvider({
  onOpenHomePage,
  children,
}: {
  readonly onOpenHomePage: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { client } = useWorkspace();
  const home = useMemo(
    () => createHomeShown(async <T,>(payload: CataloguePayload) => await ask<T>(client, "catalogue", payload)),
    [client],
  );
  useEffect(() => () => home.close(), [home]);
  return (
    <HomeShownContext.Provider value={home}>
      <OpenHomePageContext.Provider value={onOpenHomePage}>{children}</OpenHomePageContext.Provider>
    </HomeShownContext.Provider>
  );
}

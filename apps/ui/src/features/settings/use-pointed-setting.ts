import { useEffect } from "react";

import { settingNames } from "./settings-index.js";

/** How long a page may take to show a setting that a search found, while it reads what it shows. */
const LOOK_MS = 10_000;

/** Brings the setting that a search found into view, marked, with the keyboard on it: once the page shows it. */
export function usePointedSetting(find: { readonly name: string } | undefined): void {
  useEffect(() => {
    const page = document.getElementById("main") ?? document.body;
    if (find === undefined) return undefined;
    let marked: HTMLElement | undefined;
    const point = (): boolean => {
      const named = settingNames(page).find(({ name }) => name === find.name)?.element;
      if (named === undefined) return false;
      marked = named.closest<HTMLElement>(".setting-row, .role-row, .access-step, .setting-list") ?? named;
      for (let fold = marked.closest("details"); fold !== null; fold = fold.parentElement?.closest("details") ?? null) fold.open = true;
      marked.classList.add("setting-found");
      if (!marked.matches("a")) marked.tabIndex = -1;
      // On a slow page the reader may be doing something else by now: it is marked, and they are left to it.
      if (document.activeElement !== null && document.activeElement !== document.body && document.activeElement !== page) return true;
      marked.focus({ preventScroll: true });
      marked.scrollIntoView?.({ block: "center" });
      return true;
    };
    const watch = new MutationObserver(() => {
      if (point()) stop();
    });
    const stop = (): void => {
      watch.disconnect();
      clearTimeout(late);
    };
    const late = setTimeout(() => watch.disconnect(), LOOK_MS);
    if (point()) stop();
    else watch.observe(page, { childList: true, subtree: true, characterData: true });
    return () => {
      stop();
      marked?.classList.remove("setting-found");
    };
  }, [find]);
}

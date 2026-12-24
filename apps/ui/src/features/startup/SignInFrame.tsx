import type { ReactNode } from "react";

import { TaviMark, Wordmark } from "../../ui/TaviMark.js";

/** The frame of a page with nobody signed in on it: the mark, what the home is called, and one column. */
export function SignInFrame({ home, children }: { readonly home: string | undefined; readonly children: ReactNode }) {
  return (
    <div className="canvas sign-in-page">
      <header className="bar">
        <span className="brand">
          <TaviMark />
          <Wordmark />
        </span>
        {home === undefined ? null : <span className="sign-in-home muted">{home}</span>}
      </header>
      <main className="sign-in" id="main">
        {children}
      </main>
    </div>
  );
}

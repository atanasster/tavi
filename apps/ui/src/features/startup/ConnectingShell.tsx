import { TaviMark, Wordmark } from "../../ui/TaviMark.js";

/**
 * The page's frame while it connects (UI-30): the header with the mark breathing as it does
 * while the connection is made, an empty sidebar and the main column — drawn at once, so the
 * page has its shape from the first paint and the line that says what it waits for sits inside
 * it, not alone on an empty page. Without `text` (the language still loading) it is the bare frame.
 * The sidebar is left out on a phone, where it would be a strip above the column.
 */
export function ConnectingShell({ text, phone = false }: { readonly text?: string; readonly phone?: boolean }) {
  return (
    <div className="canvas canvas-connecting" aria-busy="true">
      <header className="bar">
        <span className="brand brand-connecting">
          <TaviMark />
          <Wordmark />
        </span>
      </header>
      <div className="body">
        {phone ? null : <div className="side-panel sidebar" aria-hidden="true" />}
        <main className="main" id="main">
          <p className="message" role="status">
            {text ?? ""}
          </p>
        </main>
      </div>
    </div>
  );
}

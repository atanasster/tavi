import { errorMessage, isRecord } from "@tavi/contracts/util";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import { saveFile } from "../../lib/download.js";
import { decimal } from "../../lib/format.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Notice } from "../../ui/Parts.js";

/**
 * How the transcript reads a file of the chat's folders by the path a tool's result shows: its bytes, as the Files
 * tab's download reads them, or why not. Absent, a clip's card names the file without a button.
 */
export const FolderFileContext = createContext<
  | ((
      path: string,
    ) => Promise<
      { readonly ok: true; readonly value: { readonly bytes: Uint8Array<ArrayBuffer> } } | { readonly ok: false; readonly message: string }
    >)
  | undefined
>(undefined);

/** The file a completed `audio.speak` call saved, and how long it is. */
export function spokenClipOf(output: unknown): { readonly path: string; readonly seconds: number | undefined } | undefined {
  if (!isRecord(output)) return undefined;
  const path = output["output"];
  const seconds = output["durationSec"];
  if (typeof path !== "string" || path === "") return undefined;
  return { path, seconds: typeof seconds === "number" && Number.isFinite(seconds) ? seconds : undefined };
}

/** The file a call that still runs, or failed, was asked to make or to read: what heads its card until it has a result. */
export function spokenClipAsked(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const named = input["output"] ?? input["path"];
  return typeof named === "string" && named !== "" ? named : undefined;
}

/**
 * A text read aloud, on its call's card: the file's name and length, a button that fetches it and plays it here, and
 * one that saves it. The sound is fetched once, when first asked for, and played from a `blob:` address that is let go
 * with the card.
 */
export function SpokenClip({ output }: { readonly output: unknown }) {
  const t = useT();
  const read = useContext(FolderFileContext);
  const clip = spokenClipOf(output);
  const fetched = useRef<Promise<Uint8Array<ArrayBuffer>> | undefined>(undefined);
  const shown = useRef(true);
  const [busy, setBusy] = useState<{ readonly play: boolean; readonly save: boolean }>({ play: false, save: false });
  const [url, setUrl] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  useEffect(() => (url === undefined ? undefined : () => URL.revokeObjectURL(url)), [url]);
  if (clip === undefined) return null;
  const { path, seconds } = clip;
  if (read === undefined)
    return (
      <p className="meta-sm fill-review-download spoken-clip">
        <code>{path}</code>
      </p>
    );
  /** The clip's bytes, then `use` of them, unless the card has gone; a failure is said, and the next press reads again. */
  const withClip = (doing: "play" | "save", use: (bytes: Uint8Array<ArrayBuffer>) => void): void => {
    if (busy[doing]) return;
    setBusy((now) => ({ ...now, [doing]: true }));
    setFailed(undefined);
    fetched.current ??= read(path).then((answer) => {
      if (!answer.ok) throw new Error(answer.message);
      return answer.value.bytes;
    });
    void fetched.current
      .then(
        (bytes) => {
          // An address made for a card that is gone would never be let go.
          if (shown.current) use(bytes);
        },
        (error: unknown) => {
          fetched.current = undefined;
          if (shown.current) setFailed(errorMessage(error));
        },
      )
      .finally(() => {
        if (shown.current) setBusy((now) => ({ ...now, [doing]: false }));
      });
  };
  const play = (): void => withClip("play", (bytes) => setUrl(URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }))));
  const save = (): void => withClip("save", (bytes) => saveFile(bytes, "audio/wav", path.split("/").at(-1) ?? path));
  return (
    <div className="spoken-clip">
      <p className="meta-sm fill-review-download">
        <code>{path}</code>
        {seconds === undefined ? null : <span>{t("transcript.speak.length", { seconds: decimal(seconds) })}</span>}
        {url !== undefined ? null : (
          <Button size="sm" busy={busy.play} aria-busy={busy.play} onClick={play}>
            {busy.play ? t("transcript.speak.loading") : t("transcript.speak.play")}
          </Button>
        )}
        <Button size="sm" busy={busy.save} aria-busy={busy.save} onClick={save}>
          {busy.save ? t("transcript.fill.downloading") : t("transcript.fill.download")}
        </Button>
      </p>
      {url === undefined ? null : (
        // The browser's own player: its controls are reached and worked from the keyboard. It takes the place of the
        // button that was pressed, and the focus that button had.
        // biome-ignore lint/a11y/useMediaCaption: the words said are the call's text, on this card
        <audio
          ref={(player) => player?.focus()}
          tabIndex={0}
          className="spoken-clip-player"
          controls
          autoPlay
          src={url}
          aria-label={t("transcript.speak.player", { path })}
        />
      )}
      {failed === undefined ? null : <Notice role="alert">{failed}</Notice>}
    </div>
  );
}

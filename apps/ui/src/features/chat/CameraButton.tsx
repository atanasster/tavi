import { useEffect, useRef, useState } from "react";

import { errorMessage } from "@tavi/contracts/util";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { IconButton } from "../../ui/IconButton.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { CameraSession, cameraMode, cameraUnavailable, grabFrame, isCameraClosed, type CameraHost } from "./camera.js";

/**
 * The composer's **Camera** button. With a stream (a secure context with `getUserMedia`), it opens a preview and
 * **Take** draws one picture through a canvas, within the photo budget, and turns the camera off at once; **Cancel**
 * turns it off too. Without one, once the camera was refused, or where there is none, it is a file input with `capture="environment"`,
 * which opens a phone's camera. Either way each picture is one click, and nothing runs in the background.
 */
export function CameraButton({
  disabled,
  label,
  onPicture,
  onPhoto,
  host,
  grab = grabFrame,
}: {
  readonly disabled: boolean;
  /** What the picture is for, where it is not attached to a message. */
  readonly label?: string | undefined;
  /** A picture taken in the page: already a JPEG within the budget. */
  readonly onPicture: (file: File) => void;
  /** A photo from the file input: read as any attached photo is. */
  readonly onPhoto: (files: readonly File[]) => void;
  /** The page's secure context and media devices; the window's own unless a test gives them. */
  readonly host?: CameraHost | undefined;
  /** How a picture is drawn from the preview; `grabFrame` unless a test gives another. */
  readonly grab?: ((video: HTMLVideoElement) => Promise<File>) | undefined;
}) {
  const t = useT();
  const [refused, setRefused] = useState(false);
  const [open, setOpen] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const mode = refused ? "file" : cameraMode(host);
  return (
    <>
      {/* Only where the button falls back to it: a live preview needs no file input beside the composer's own. */}
      {mode === "file" && (
        <input
          ref={photoInput}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (files.length > 0) onPhoto(files);
          }}
        />
      )}
      <IconButton
        icon="camera"
        label={label ?? t("chat.camera.open")}
        tooltip={label ?? t("chat.camera.tip")}
        disabled={disabled}
        onClick={() => (mode === "stream" ? setOpen(true) : photoInput.current?.click())}
      />
      {open ? (
        <CameraDialog
          media={(host ?? globalThis).navigator.mediaDevices}
          grab={grab}
          onPicture={(file) => {
            setOpen(false);
            onPicture(file);
          }}
          onRefused={() => setRefused(true)}
          onChoosePhoto={() => {
            setOpen(false);
            photoInput.current?.click();
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function CameraDialog({
  media,
  grab,
  onPicture,
  onRefused,
  onChoosePhoto,
  onClose,
}: {
  readonly media: Pick<MediaDevices, "getUserMedia"> | undefined;
  readonly grab: (video: HTMLVideoElement) => Promise<File>;
  readonly onPicture: (file: File) => void;
  readonly onRefused: () => void;
  readonly onChoosePhoto: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  // One session per opening: a remount (React's strict mode) opens a fresh one rather than a closed one.
  const session = useRef<CameraSession | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    if (media === undefined) {
      setError(t("chat.camera.failed"));
      return;
    }
    const opened = new CameraSession(media);
    session.current = opened;
    opened
      .open()
      .then((stream) => {
        const element = video.current;
        if (element === null) return;
        element.srcObject = stream;
      })
      .catch((failure: unknown) => {
        if (isCameraClosed(failure)) return;
        const unavailable = cameraUnavailable(failure);
        if (unavailable === undefined) {
          setError(t("chat.camera.failed"));
          return;
        }
        setRefused(true);
        onRefused();
        setError(t(unavailable === "refused" ? "chat.camera.refused" : "chat.camera.none"));
      });
    // Unmounted (closed, or the chat left): the camera goes off with it.
    return () => opened.close();
  }, [media]);

  const take = (): void => {
    const element = video.current;
    const opened = session.current;
    if (opened === undefined || element === null) return;
    setTaking(true);
    opened
      .take(() => grab(element))
      .then(onPicture)
      .catch((failure: unknown) => {
        // The camera is off after a failed take: Take stays off too, until the dialog is opened again.
        setReady(false);
        setError(errorMessage(failure));
        setTaking(false);
      });
  };

  return (
    <Modal title={t("chat.camera.title")} busy={taking} onClose={onClose}>
      {/* Muted and inline: a phone shows it in place, and it plays without a gesture of its own. */}
      <video
        ref={video}
        className="camera-preview"
        autoPlay
        playsInline
        muted
        aria-label={t("chat.camera.preview")}
        // Take is on once the stream has a frame to take.
        onLoadedMetadata={() => setReady(true)}
      />
      <Failure message={error || undefined} />
      <div className="actions">
        <Button variant="ghost" disabled={taking} onClick={onClose}>
          {t("chat.camera.cancel")}
        </Button>
        {refused ? (
          <Button variant="primary" onClick={onChoosePhoto}>
            {t("chat.camera.choose")}
          </Button>
        ) : (
          <Button variant="primary" disabled={!ready || taking} onClick={take}>
            {t("chat.camera.take")}
          </Button>
        )}
      </div>
    </Modal>
  );
}

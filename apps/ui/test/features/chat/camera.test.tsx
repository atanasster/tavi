// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { CameraButton } from "../../../src/features/chat/CameraButton.js";
import { sizeWithin } from "../../../src/features/chat/attachments.js";
import { CameraSession, cameraAttachment, cameraMode, cameraUnavailable, type CameraHost } from "../../../src/features/chat/camera.js";
import { mount, settle } from "../../support/dom.js";

/** The composer's camera: one picture a click, and the camera off once it is taken, cancelled or failed. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A stream of one video track whose `stop` is counted. */
function fakeStream(): { readonly stream: MediaStream; readonly stopped: () => number } {
  let stops = 0;
  const track = { stop: () => void (stops += 1) };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  return { stream, stopped: () => stops };
}

const media = (answer: () => Promise<MediaStream>): Pick<MediaDevices, "getUserMedia"> => ({ getUserMedia: vi.fn(answer) });

const picture = (): File => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "camera.jpg", { type: "image/jpeg" });

describe("which camera the composer offers", () => {
  it("offers the stream only in a secure context that has getUserMedia", () => {
    const devices = media(async () => fakeStream().stream);
    expect(cameraMode({ isSecureContext: true, navigator: { mediaDevices: devices } })).toBe("stream");
    // The UI opened by LAN address over HTTP: no stream, so the phone's own camera through a file input.
    expect(cameraMode({ isSecureContext: false, navigator: { mediaDevices: devices } })).toBe("file");
    expect(cameraMode({ isSecureContext: true, navigator: {} })).toBe("file");
  });

  it("shrinks a picture to the budget on its longer side and never enlarges one", () => {
    expect(sizeWithin(4032, 3024, 1568)).toEqual({ width: 1568, height: 1176 });
    expect(sizeWithin(640, 480, 1568)).toEqual({ width: 640, height: 480 });
  });

  it("offers the file input when the camera is refused or there is none, not for any other failure", () => {
    expect(cameraUnavailable(new DOMException("no", "NotAllowedError"))).toBe("refused");
    expect(cameraUnavailable(new DOMException("none", "NotFoundError"))).toBe("none");
    expect(cameraUnavailable(new DOMException("busy", "NotReadableError"))).toBeUndefined();
  });

  it("attaches a picture as a photo upload, as it is", () => {
    const file = picture();
    expect(cameraAttachment(file)).toEqual({ kind: "upload", media: "image", name: "camera.jpg", file });
  });
});

describe("a camera session", () => {
  it("stops every track once the picture is taken", async () => {
    const { stream, stopped } = fakeStream();
    const session = new CameraSession(media(async () => stream));
    await session.open();
    const file = picture();
    await expect(session.take(async () => file)).resolves.toBe(file);
    expect(stopped()).toBe(1);
  });

  it("stops every track when the picture fails", async () => {
    const { stream, stopped } = fakeStream();
    const session = new CameraSession(media(async () => stream));
    await session.open();
    await expect(
      session.take(async () => {
        throw new Error("no frame");
      }),
    ).rejects.toThrow("no frame");
    expect(stopped()).toBe(1);
  });

  it("stops every track on cancel, and a stream that arrives after it at once", async () => {
    const first = fakeStream();
    const open = new CameraSession(media(async () => first.stream));
    await open.open();
    open.close();
    expect(first.stopped()).toBe(1);

    // Cancelled while the browser was still asking: the stream it gives later is stopped, not kept.
    const late = fakeStream();
    let give: (stream: MediaStream) => void = () => undefined;
    const pending = new CameraSession(media(() => new Promise<MediaStream>((resolve) => (give = resolve))));
    const opening = pending.open();
    pending.close();
    give(late.stream);
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(late.stopped()).toBe(1);
  });
});

describe("the camera button", () => {
  const host = (secure: boolean, answer: () => Promise<MediaStream>): CameraHost => ({
    isSecureContext: secure,
    navigator: { mediaDevices: media(answer) },
  });

  it("opens the phone's camera through a file input without a secure context", async () => {
    const shown = await mount(
      <CameraButton
        disabled={false}
        onPicture={() => undefined}
        onPhoto={() => undefined}
        host={host(false, async () => fakeStream().stream)}
      />,
    );
    const input = shown.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.getAttribute("capture")).toBe("environment");
    const picker = vi.spyOn(input, "click").mockImplementation(() => undefined);
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    expect(picker).toHaveBeenCalledTimes(1);
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("turns the camera off when the preview is cancelled", async () => {
    const { stream, stopped } = fakeStream();
    const shown = await mount(
      <CameraButton disabled={false} onPicture={() => undefined} onPhoto={() => undefined} host={host(true, async () => stream)} />,
    );
    // A live preview needs no file input of its own beside the composer's.
    expect(shown.querySelector("input[type=file]")).toBeNull();
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    await settle();
    const cancel = [...document.querySelectorAll("dialog button")].find((button) => button.textContent === "Cancel") as HTMLButtonElement;
    await act(async () => cancel.click());
    expect(document.querySelector("dialog")).toBeNull();
    expect(stopped()).toBe(1);
  });

  it("offers a photo instead once the camera is refused, and the file input from then on", async () => {
    const refused = (): Promise<MediaStream> => Promise.reject(new DOMException("denied", "NotAllowedError"));
    const shown = await mount(
      <CameraButton disabled={false} onPicture={() => undefined} onPhoto={() => undefined} host={host(true, refused)} />,
    );
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    await settle();
    const choose = [...document.querySelectorAll("dialog button")].find((button) => button.textContent === "Choose a photo");
    expect(choose).toBeDefined();
    const input = shown.querySelector("input[type=file]") as HTMLInputElement;
    const picker = vi.spyOn(input, "click").mockImplementation(() => undefined);
    await act(async () => (choose as HTMLButtonElement).click());
    expect(picker).toHaveBeenCalledTimes(1);
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    expect(picker).toHaveBeenCalledTimes(2);
    expect(document.querySelector("dialog")).toBeNull();
  });

  /** The dialog's button named `name`. */
  const button = (name: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find((each) => each.textContent === name);
  /** The preview's first frame: Take is on from here. */
  const loaded = async (): Promise<void> =>
    act(async () => void document.querySelector("dialog video")?.dispatchEvent(new Event("loadedmetadata")));

  it("takes one picture once the preview has a frame, attaches it, and turns the camera off", async () => {
    const { stream, stopped } = fakeStream();
    const pictures: File[] = [];
    const file = picture();
    const shown = await mount(
      <CameraButton
        disabled={false}
        onPicture={(taken) => void pictures.push(taken)}
        onPhoto={() => undefined}
        host={host(true, async () => stream)}
        grab={async () => file}
      />,
    );
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    await settle();
    // No frame yet: nothing to take.
    expect(button("Take")?.getAttribute("aria-disabled") === "true" || button("Take")?.disabled === true).toBe(true);
    await loaded();
    await act(async () => button("Take")?.click());
    await settle();
    expect(pictures).toEqual([file]);
    expect(stopped()).toBe(1);
    expect(document.querySelector("dialog")).toBeNull();
  });

  it("says why when a picture fails, with the camera off and Take with it", async () => {
    const { stream, stopped } = fakeStream();
    const shown = await mount(
      <CameraButton
        disabled={false}
        onPicture={() => undefined}
        onPhoto={() => undefined}
        host={host(true, async () => stream)}
        grab={async () => {
          throw new Error("The camera could not take a picture.");
        }}
      />,
    );
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    await settle();
    await loaded();
    await act(async () => button("Take")?.click());
    await settle();
    expect(document.querySelector("dialog")?.textContent).toContain("could not take a picture");
    expect(stopped()).toBe(1);
    expect(button("Take")?.getAttribute("aria-disabled") === "true" || button("Take")?.disabled === true).toBe(true);
  });

  it("offers a photo where there is no camera", async () => {
    const none = (): Promise<MediaStream> => Promise.reject(new DOMException("none", "NotFoundError"));
    const shown = await mount(
      <CameraButton disabled={false} onPicture={() => undefined} onPhoto={() => undefined} host={host(true, none)} />,
    );
    await act(async () => (shown.querySelector("button") as HTMLButtonElement).click());
    await settle();
    expect(document.querySelector("dialog")?.textContent).toContain("No camera was found");
    expect(button("Choose a photo")).toBeDefined();
  });
});

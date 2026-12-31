// @vitest-environment jsdom
import type { ToolCard } from "@tavi/client/browser";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FolderFileContext, spokenClipOf } from "../../../src/features/transcript/SpokenClip.js";
import { rendererFor } from "../../../src/features/transcript/ToolCards.js";
import { setLocale } from "../../../src/lib/i18n.js";
import { mount, unmountAll } from "../../support/dom.js";

/**
 * A text read aloud, on its call's card: the clip is fetched from the chat's folder when Play is pressed, and played
 * from a `blob:` address by the browser's own player.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (over: Partial<ToolCard> = {}) =>
  ({
    callId: "c1",
    toolName: "audio.speak",
    status: "completed",
    input: { text: "Good morning." },
    output: { output: "audio/good-morning.wav", durationSec: 1.26, language: "en", voice: "en", characters: 13 },
    ...over,
  }) as unknown as ToolCard;

const body = (shown: ToolCard) => rendererFor("audio.speak").body?.(shown);
const buttons = (root: Element) => [...root.querySelectorAll("button")];
const press = async (button: HTMLButtonElement | undefined) => {
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
};

afterEach(async () => {
  unmountAll();
  vi.unstubAllGlobals();
  await setLocale("en");
});

describe("the clip on an audio.speak card", () => {
  it("reads a result's file and length, and nothing of one that names none", () => {
    expect(spokenClipOf(card().output)).toEqual({ path: "audio/good-morning.wav", seconds: 1.26 });
    expect(spokenClipOf({ output: "a.wav" })).toEqual({ path: "a.wav", seconds: undefined });
    expect(spokenClipOf({ output: "" })).toBeUndefined();
    expect(spokenClipOf("refused")).toBeUndefined();
    expect(rendererFor("audio.speak").headline?.(card())).toBe("audio/good-morning.wav");
    // A call that still runs, or failed, is headed by the file it was asked for.
    const running = (input: unknown) =>
      rendererFor("audio.speak").headline?.(card({ status: "running", output: undefined, input } as Partial<ToolCard>));
    expect([running({ path: "notes.md" }), running({ path: "notes.md", output: "out/n.wav" }), running({ text: "Hi." })]).toEqual([
      "notes.md",
      "out/n.wav",
      undefined,
    ]);
  });

  it("fetches the clip when Play is pressed and plays it from a blob, and lets the blob go with the card", async () => {
    const made: Blob[] = [];
    const revoked: string[] = [];
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: (blob: Blob) => `blob:clip-${String(made.push(blob))}`,
      revokeObjectURL: (url: string) => void revoked.push(url),
    });
    const asked: string[] = [];
    const read = async (path: string) => {
      asked.push(path);
      return { ok: true as const, value: { bytes: new Uint8Array([82, 73, 70, 70]) } };
    };
    const shown = await mount(<FolderFileContext.Provider value={read}>{body(card())}</FolderFileContext.Provider>);
    expect(shown.querySelector(".spoken-clip code")?.textContent).toBe("audio/good-morning.wav");
    expect(shown.querySelector(".spoken-clip")?.textContent).toContain("1.3 s");
    // Nothing is fetched until it is asked for.
    expect([asked, shown.querySelector("audio"), buttons(shown).map((button) => button.textContent)]).toEqual([
      [],
      null,
      ["Play", "Download"],
    ]);
    await press(buttons(shown)[0]);
    const player = shown.querySelector("audio");
    expect([made[0]?.type, made[0]?.size]).toEqual(["audio/wav", 4]);
    expect([player?.getAttribute("src"), player?.hasAttribute("controls"), player?.getAttribute("aria-label")]).toEqual([
      "blob:clip-1",
      true,
      "Play audio/good-morning.wav",
    ]);
    // The player takes the Play button's place and its focus; saving uses what was fetched, under the file's own name.
    expect(document.activeElement).toBe(player);
    expect(buttons(shown).map((button) => button.textContent)).toEqual(["Download"]);
    const links: { download: string; href: string }[] = [];
    const saving = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      links.push({ download: this.download, href: this.href });
    });
    await press(buttons(shown)[0]);
    saving.mockRestore();
    expect(links).toEqual([{ download: "good-morning.wav", href: "blob:clip-2" }]);
    expect(asked).toEqual(["audio/good-morning.wav"]);
    unmountAll();
    expect(revoked).toContain("blob:clip-1");
  });

  it("says why a clip could not be fetched, reads again at the next press, and is in Bulgarian too", async () => {
    let asked = 0;
    const read = async () => {
      asked += 1;
      return { ok: false as const, message: "the file is gone" };
    };
    await setLocale("bg");
    const shown = await mount(<FolderFileContext.Provider value={read}>{body(card())}</FolderFileContext.Provider>);
    expect(buttons(shown).map((button) => button.textContent)).toEqual(["Пусни", "Изтегли"]);
    expect(shown.querySelector(".spoken-clip")?.textContent).toContain("1,3 сек");
    await press(buttons(shown)[0]);
    expect(shown.querySelector('[role="alert"]')?.textContent).toBe("the file is gone");
    expect(shown.querySelector("audio")).toBeNull();
    await press(buttons(shown)[1]);
    expect(asked).toBe(2);
  });

  it("makes no address for a card that went away while its clip was read, and takes a second press while the first reads", async () => {
    const made: Blob[] = [];
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: (blob: Blob) => `blob:clip-${String(made.push(blob))}`,
      revokeObjectURL: () => undefined,
    });
    let answer: (bytes: Uint8Array<ArrayBuffer>) => void = () => undefined;
    let asked = 0;
    const read = async () => {
      asked += 1;
      return { ok: true as const, value: { bytes: await new Promise<Uint8Array<ArrayBuffer>>((resolve) => (answer = resolve)) } };
    };
    const links: string[] = [];
    const saving = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      links.push(this.download);
    });
    const shown = await mount(<FolderFileContext.Provider value={read}>{body(card())}</FolderFileContext.Provider>);
    // Both pressed before the clip has come: one read serves them, and each then does its own.
    await press(buttons(shown)[0]);
    expect(buttons(shown).map((button) => [button.textContent, button.getAttribute("aria-busy")])).toEqual([
      ["Loading…", "true"],
      ["Download", "false"],
    ]);
    await press(buttons(shown)[1]);
    await act(async () => {
      answer(new Uint8Array([1, 2]));
      await Promise.resolve();
    });
    expect([asked, made.length, links, shown.querySelector("audio") !== null]).toEqual([1, 2, ["good-morning.wav"], true]);
    // Gone before the clip comes: nothing is made for it.
    const other = await mount(<FolderFileContext.Provider value={read}>{body(card())}</FolderFileContext.Provider>);
    await press(buttons(other)[0]);
    unmountAll();
    await act(async () => {
      answer(new Uint8Array([1, 2]));
      await Promise.resolve();
    });
    saving.mockRestore();
    expect(made.length).toBe(2);
  });

  it("shows no clip for a call that failed or still runs, and no button where no folder can be read", async () => {
    const failed = await mount(body(card({ status: "failed", output: undefined } as Partial<ToolCard>)));
    expect(failed.querySelector(".spoken-clip")).toBeNull();
    const bare = await mount(body(card()));
    expect([bare.querySelector(".spoken-clip code")?.textContent, buttons(bare)]).toEqual(["audio/good-morning.wav", []]);
  });
});

import { LINK_TUNNEL_MAX_BYTES, type LinkServerMessage } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import { limitDials, limitScreens, openScreenTunnel } from "../../src/features/door/screen-tunnel.js";
import type { ScreenSocket } from "../../src/server/display-relay.js";

const HELLO = JSON.stringify({ type: "hello" });

describe("a screen behind a board", () => {
  const tunnel = () => {
    const sent: LinkServerMessage[] = [];
    const log: string[] = [];
    /** Each time the screen came to the owner: its way there, and what the owner heard on it. */
    const came: { readonly screen: ScreenSocket; readonly heard: (string | undefined)[] }[] = [];
    const { line, close } = openScreenTunnel({
      id: "face",
      send: (message) => sent.push(message) > 0,
      relay: (screen) => {
        const heard: (string | undefined)[] = [];
        came.push({ screen, heard });
        screen.onFrame((text) => heard.push(text));
        screen.onClose(() => heard.push("closed"));
      },
      log: (text) => log.push(text),
      againMs: 20,
    });
    return { sent, log, came, line, close };
  };

  it("comes to the owner with its first frame, and again with the next after the owner let it go", () => {
    const { sent, came, line, close } = tunnel();
    expect(came).toEqual([]);
    line(HELLO);
    line("two");
    came[0]?.screen.send("scene");
    expect([came.map(({ heard }) => heard), sent]).toEqual([[[HELLO, "two"]], [{ type: "line", id: "face", text: "scene" }]]);
    came[0]?.screen.close(4_401, "unpaired");
    expect(sent.at(-1)).toEqual({ type: "closed", id: "face" });
    line(HELLO);
    // What is late of the one that was let go is nobody's.
    came[0]?.screen.send("late");
    came[0]?.screen.close(4_401, "unpaired");
    expect([came.map(({ heard }) => heard), sent.length]).toEqual([[[HELLO, "two"], [HELLO]], 2]);
    close();
    expect(came[1]?.heard).toEqual([HELLO, "closed"]);
    came[1]?.screen.close(1_012, "gone");
    expect(sent).toHaveLength(2);
  });

  it("is let go for a frame that the link does not take, and comes back no more often than it may", async () => {
    const { sent, log, came, line } = tunnel();
    line(JSON.stringify({ type: "pair", code: "123456" }));
    came[0]?.screen.send("\u0436".repeat(LINK_TUNNEL_MAX_BYTES / 2));
    came[0]?.screen.send("\u0436".repeat(LINK_TUNNEL_MAX_BYTES / 2) + "x");
    expect(sent.map(({ type }) => type)).toEqual(["line", "closed"]);
    expect([came[0]?.heard.at(-1), log.length]).toEqual(["closed", 1]);
    for (let n = 0; n < 20; n += 1) {
      line(HELLO);
      came.at(-1)?.screen.close(4_401, "unpaired");
    }
    expect(came).toHaveLength(5);
    // The four that came again were closed at once. The sixteen that did not are told so together, and later.
    expect(sent).toHaveLength(6);
    await vi.waitFor(() => expect(sent).toHaveLength(7));
    expect(sent.at(-1)).toEqual({ type: "closed", id: "face" });
  });

  it("is not taken for one that is not paired by a touch that comes after the owner let it go", async () => {
    const { sent, came, line, close } = tunnel();
    line(HELLO);
    came[0]?.screen.close(1_012, "the owner went away");
    line(JSON.stringify({ type: "input" }));
    line("no JSON");
    expect([came.length, sent.length]).toEqual([1, 1]);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    line(HELLO);
    expect(came.map(({ heard }) => heard)).toEqual([[HELLO], [HELLO]]);
    close();
  });

  it("has a place among so many, which it gives back once, whichever end goes first", () => {
    const relayed: ScreenSocket[] = [];
    const gone: (() => void)[] = [];
    const relay = limitScreens((screen) => {
      relayed.push(screen);
      screen.onClose(() => undefined);
    }, 2);
    const closed: string[] = [];
    const come = (): void =>
      relay({
        send: () => undefined,
        close: (_code, reason) => closed.push(reason),
        behind: () => 0,
        onFrame: () => undefined,
        onClose: (listener) => gone.push(listener),
      });
    for (let n = 0; n < 3; n += 1) come();
    expect([relayed.length, closed]).toEqual([2, ["full"]]);
    relayed[0]?.close(4_401, "unpaired");
    gone[0]?.();
    come();
    come();
    expect([relayed.length, closed]).toEqual([3, ["full", "unpaired", "full"]]);
    gone[1]?.();
    come();
    expect(relayed).toHaveLength(4);
  });

  it("is one of so many that go to the owner's own device, however many go to their own", async () => {
    const gone: (() => void)[] = [];
    let there = true;
    const dial = limitDials(async () => (there ? { onClose: (listener: () => void) => gone.push(listener) } : undefined), 2);
    expect((await Promise.all([dial(), dial(), dial()])).map((owner) => owner === "full")).toEqual([false, false, true]);
    gone[0]?.();
    there = false;
    // No owner took that place, so it is free again.
    expect([await dial(), await dial()]).toEqual([undefined, undefined]);
    there = true;
    expect(await dial()).not.toBe("full");
    expect(await dial()).toBe("full");
  });
});

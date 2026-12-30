// @vitest-environment jsdom
import type { ChatIcon } from "@tavi/contracts";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NewChatIcon } from "../../../src/features/chat-icon/ChatIcon.js";
import { hasPeople, People } from "../../../src/features/chat-panel/People.js";
import { Naming, TheirNaming } from "../../../src/features/chat-panel/Naming.js";
import { NewPurposeChat } from "../../../src/features/chat/NewPurposeChat.js";
import type { NewChat } from "../../../src/features/chat/new-chat.js";
import { AtHomeProvider, type AtHome } from "../../../src/features/shell/AtHome.js";
import { button, click, clickSettled, fill, mount, rerender, settle, unmountAll } from "../../support/dom.js";
import { taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const key = async (element: Element | null, name: string) =>
  await act(async () => void element?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));

async function naming(icon?: ChatIcon, renamed = true) {
  const onRename = vi.fn(async (_title: string | null): Promise<string | undefined> => undefined);
  const onIcon = vi.fn(async (_icon: ChatIcon | null): Promise<string | undefined> => undefined);
  const shown = (now: { readonly icon?: ChatIcon | undefined; readonly title?: string } = {}) => (
    <Naming icon={icon} own={<NewChatIcon />} title="Trip" renamed={renamed} onRename={onRename} onIcon={onIcon} {...now} />
  );
  const page = await mount(shown());
  const field = page.querySelector("input")!;
  /** The chat list was read again. */
  const read = async (now: Parameters<typeof shown>[0]) => await rerender(shown(now));
  return { page, field, onRename, onIcon, read };
}

describe("a chat's name and icon in its settings", () => {
  it("saves the name as its field is left or by Enter, gives an empty one back to Tavi, and asks for nothing unchanged", async () => {
    const { field, onRename } = await naming();
    const leave = async () => await act(async () => void field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await leave();
    expect(onRename).not.toHaveBeenCalled();
    await fill(field, "  Lisbon ");
    await leave();
    expect(onRename).toHaveBeenLastCalledWith("Lisbon");
    await fill(field, "");
    await key(field, "Enter");
    expect(onRename).toHaveBeenLastCalledWith(null);
    await fill(field, "Porto");
    await key(field, "Escape");
    expect(field.value).toBe("Trip");
    await leave();
    expect(onRename).toHaveBeenCalledTimes(2);
  });

  it("shows the title Tavi gave again when an unnamed chat's field is emptied, with nothing sent", async () => {
    const { field, onRename } = await naming(undefined, false);
    await fill(field, "");
    await key(field, "Enter");
    expect(field.value).toBe("Trip");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("keeps what is typed when the title changes meanwhile, and saves what was typed while a name was being saved", async () => {
    const { field, onRename, read } = await naming(undefined, false);
    await fill(field, "Lis");
    await read({ title: "A trip to plan" });
    expect(field.value).toBe("Lis");
    let saved = (_answer: undefined): void => undefined;
    onRename.mockImplementationOnce(async () => await new Promise<undefined>((resolve) => (saved = resolve)));
    await key(field, "Enter");
    await fill(field, "Lisbon");
    await key(field, "Enter");
    expect(onRename).toHaveBeenCalledTimes(1);
    await read({ title: "Lis" });
    expect(field.value).toBe("Lisbon");
    await act(async () => saved(undefined));
    expect(onRename.mock.calls).toEqual([["Lis"], ["Lisbon"]]);
    await read({ title: "Lisbon" });
    await read({ title: "Porto" });
    expect(field.value).toBe("Porto");
  });

  it("builds the next pick on the last, read back or not, and shows it at once", async () => {
    const { onIcon, read } = await naming({ name: "travel", color: "blue" });
    await click(named("Icon: Plane. Change it"));
    await click(named("Red"));
    expect(named("Red")?.getAttribute("aria-pressed")).toBe("true");
    await click(named("Gift"));
    expect(onIcon.mock.calls).toEqual([[{ name: "travel", color: "red" }], [{ name: "gift", color: "red" }]]);
    await read({ icon: { name: "gift", color: "red" } });
    await read({ icon: { name: "pet", color: "green" } });
    expect(named("Icon: Paw. Change it")).not.toBeNull();
    // Taken away, the picker goes with it and the focus is back on its button.
    await click(button(document.body, "Use the usual icon"));
    expect(document.querySelector(".icon-picker")).toBeNull();
    expect(document.activeElement).toBe(named("Choose an icon"));
  });

  it("says why a name or an icon was refused", async () => {
    const { page, field, onRename, onIcon } = await naming();
    onRename.mockResolvedValue("Tavi is not running");
    await fill(field, "Lisbon");
    await key(field, "Enter");
    expect(page.textContent).toContain("Tavi is not running");
    expect(field.value).toBe("Lisbon");
    onIcon.mockResolvedValue("The icon was not saved");
    await click(named("Choose an icon"));
    await click(named("Plane"));
    expect(page.textContent).toContain("The icon was not saved");
  });

  it("has an icon of a picture and a colour, each taken as it is pressed, or the one of its kind", async () => {
    const { onIcon } = await naming();
    await click(named("Choose an icon"));
    await click(named("Blue"));
    // A colour alone is no icon yet: the picture pressed next has it.
    expect(onIcon).not.toHaveBeenCalled();
    await click(named("Plane"));
    expect(onIcon).toHaveBeenLastCalledWith({ name: "travel", color: "blue" });
    unmountAll();
    const chosen = await naming({ name: "travel", color: "blue" });
    await click(named("Icon: Plane. Change it"));
    expect(named("Plane")?.getAttribute("aria-pressed")).toBe("true");
    expect(named("Blue")?.getAttribute("aria-pressed")).toBe("true");
    await click(named("Red"));
    expect(chosen.onIcon).toHaveBeenLastCalledWith({ name: "travel", color: "red" });
    await click(button(document.body, "Use the usual icon"));
    expect(chosen.onIcon).toHaveBeenLastCalledWith(null);
  });

  it("is only shown of a chat somebody else shared", async () => {
    const page = await mount(<TheirNaming icon={{ name: "gift", color: "red" }} own={null} title="Birthday" />);
    expect(page.textContent).toBe("Birthday");
    expect(page.querySelector("input, button")).toBeNull();
  });
});

describe("New chat with a purpose", () => {
  it("begins at the name, takes an example, and starts only once something is given", async () => {
    const onStart = vi.fn<(chat: NewChat) => void>();
    const page = await mount(<NewPurposeChat onStart={onStart} onClose={() => undefined} />);
    expect(document.activeElement).toBe(page.querySelector("input"));
    expect(button(page, "Start the chat")?.disabled).toBe(true);
    await fill(page.querySelector("input"), "Lisbon");
    await click(button(page, "Plan a trip"));
    // The picker opens inside the dialog, beyond which nothing can be reached.
    await click(named("Choose an icon"));
    expect(named("Plane")?.closest("dialog")).toBe(page.querySelector("dialog"));
    await click(named("Plane"));
    await click(button(page, "Start the chat"));
    expect(onStart).toHaveBeenCalledWith({
      title: "Lisbon",
      icon: { name: "travel", color: "green" },
      purpose: expect.stringContaining("plans our trip"),
    });
  });

  it("does not start with a purpose longer than Tavi takes", async () => {
    const page = await mount(<NewPurposeChat onStart={() => undefined} onClose={() => undefined} />);
    await fill(page.querySelector("textarea"), "x".repeat(8_001));
    expect(button(page, "Start the chat")?.disabled).toBe(true);
    expect(page.querySelector("textarea")?.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("who is in a chat, in its settings", () => {
  const home: AtHome = {
    me: "operator",
    others: [{ principalId: "p-sam", name: "Sam" }],
    nameOf: (principal: string) => (principal === "p-sam" ? "Sam" : principal),
    reload: () => undefined,
  } as unknown as AtHome;
  const shown = async (chat: ReturnType<typeof row>, admin = true, onApp: (id: string) => void = () => undefined) =>
    await mount(
      <InWorkspace admin={admin}>
        <AtHomeProvider value={home}>
          <People row={chat} onChanged={() => undefined} onLeft={() => undefined} onApp={onApp} />
        </AtHomeProvider>
      </InWorkspace>,
    );
  const room = row("room", "Family", {
    section: "people",
    place: { kind: "conversation", id: "c-1" },
    channel: { kind: "telegram" } as never,
  });

  it("says nobody else is, or who, with the way to change it", async () => {
    const mine = row("mine", "Mine", { principalId: "operator", origin: "web" });
    expect(hasPeople(mine, home)).toBe(true);
    expect(hasPeople(mine, undefined)).toBe(false);
    const page = await shown(mine);
    expect(page.textContent).toBe("Only youShare…");
    unmountAll();
    const shared = await shown(row("with", "With", { principalId: "operator", members: ["p-sam"] }));
    expect(shared.textContent).toBe("SamPeople…");
    await clickSettled(button(shared, "People…"));
    await settle();
    expect(document.querySelector(".share-panel")).not.toBeNull();
  });

  it("leaves who may write in a chat app to that app's page, which an admin can open", async () => {
    expect(hasPeople(room, undefined)).toBe(true);
    const onApp = vi.fn();
    const page = await shown(room, true, onApp);
    await click(page.querySelector("button"));
    expect(onApp).toHaveBeenCalledWith("telegram");
    unmountAll();
    const member = await shown(room, false);
    expect(member.textContent).toContain("An admin sets that.");
    expect(member.querySelector("button")).toBeNull();
  });
});

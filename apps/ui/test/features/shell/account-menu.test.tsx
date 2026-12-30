// @vitest-environment jsdom
import type { SignIn } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { SignedInOn } from "../../../src/features/settings/SignedInOn.js";
import { Bar } from "../../../src/features/shell/Bar.js";
import { AccountMenu } from "../../../src/features/shell/AccountMenu.js";
import { useAction } from "../../../src/hooks/use-action.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, click, clickSettled, mount, mountSettled } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

const device = (id: string, label: string, over: Partial<SignIn> = {}): SignIn => ({
  id,
  principalId: "p1",
  label,
  via: "lan",
  keep: true,
  createdAt: "2026-03-01T08:00:00.000Z",
  lastSeenAt: "2026-03-01T08:00:00.000Z",
  expiresAt: "2026-04-01T08:00:00.000Z",
  endedAt: null,
  ...over,
});

/** The list as Account shows it, with what came of a deed said over it. */
function SignedIn({ account }: { readonly account: Parameters<typeof SignedInOn>[0]["account"] }) {
  const { busy, note, run } = useAction(() => undefined);
  return (
    <>
      {note}
      <SignedInOn account={account} busy={busy} run={run} />
    </>
  );
}

async function devices() {
  let held = [device("s1", "Safari on iPhone"), device("s2", "Chrome on macOS", { via: "loopback" })];
  const asked: unknown[] = [];
  let signedOut = 0;
  const request = async (_command: string, payload?: unknown) => {
    asked.push(payload);
    const { action, signInId } = payload as { action: string; signInId?: string };
    if (action === "end-sign-in") held = held.filter((one) => one.id !== signInId);
    return { ok: true, result: action === "sign-ins" ? { signIns: held, current: "s2" } : {} };
  };
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} timeZone="UTC">
      <SignedIn
        account={{
          signOut: async () => {
            signedOut += 1;
            return { ok: false, message: "tavi ui is not answering" };
          },
        }}
      />
    </InWorkspace>,
  );
  const rows = () => [...view.querySelectorAll(".setting-row")].map((row) => row.textContent);
  const end = async (label: string) => await clickSettled(view.querySelector(`[aria-label="Sign out ${label}"]`));
  return { view, rows, end, asked, signedOut: () => signedOut };
}

describe("where a person is signed in", () => {
  it("lists where the person is signed in, and signs a device out at once", async () => {
    const { view, rows, end, asked } = await devices();
    expect(rows()).toEqual([
      expect.stringMatching(/^Safari on iPhoneLast used .*on the home network/u),
      expect.stringContaining("This device, on Tavi's own computer"),
    ]);
    await end("Safari on iPhone");
    expect(asked).toContainEqual({ action: "end-sign-in", signInId: "s1" });
    expect(rows()).toHaveLength(1);
    expect(view.textContent).toContain("Safari on iPhone is signed out.");
  });

  it("signs this browser out as the account menu does, and says when it could not", async () => {
    const { view, end, asked, signedOut } = await devices();
    await end("Chrome on macOS");
    expect(signedOut()).toBe(1);
    expect(asked).not.toContainEqual({ action: "end-sign-in", signInId: "s2" });
    expect(view.textContent).toContain("tavi ui is not answering");
  });
});

describe("the account button", () => {
  it("says whose page it is, and leads to it and out", async () => {
    const done: string[] = [];
    const view = await mount(
      <AccountMenu
        name="Ana"
        onAccount={() => done.push("account")}
        onAddDevice={() => done.push("add")}
        onSignOut={() => done.push("out")}
      />,
    );
    const menu = view.querySelector('[aria-haspopup="menu"]');
    expect(menu?.getAttribute("aria-label")).toBe("Account: Ana");
    await click(menu);
    await click(button(document, "Your account"));
    await click(menu);
    await click(button(document, "Sign out"));
    expect(done).toEqual(["account", "out"]);
  });

  it("is in the top bar only when there is an account, with why signing out failed under it", async () => {
    const bar = async (extra: object) =>
      await mount(
        <InWorkspace>
          <Bar state={{ connection: "ready" } as never} route="chat" onRoute={() => undefined} needs={0} {...extra} />
        </InWorkspace>,
      );
    expect((await bar({})).querySelector('[aria-haspopup="menu"]')).toBeNull();
    const account = <AccountMenu name="Ana" onAccount={() => undefined} onAddDevice={() => undefined} onSignOut={() => undefined} />;
    const view = await bar({ account, accountFailure: "tavi ui is not answering" });
    expect(view.querySelector(".avatar")?.getAttribute("data-initial")).toBe("A");
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("tavi ui is not answering");
  });
});

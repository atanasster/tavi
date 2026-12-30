// @vitest-environment jsdom
import { IPC_PASSWORD_NEEDED, type HubPayload, type HubStatus } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { Access } from "../../../src/features/settings/Access.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, clickSettled, fill, mountSettled } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOME = "http://192.168.1.20:8790";
const NAMED = "http://study.local:8790";
const TAILNET = "https://study.example-tailnet.ts.net";
const ON: HubStatus = {
  mode: "hub",
  chosen: true,
  port: 8790,
  listen: "auto",
  urls: [HOME, NAMED],
  open: [HOME, NAMED],
  followed: true,
  admin: { name: "Maya", hasPassword: true },
};

/** The page over an owner that serves Tailscale when it is asked to, and refuses with what `refuse` answers. */
async function access(
  over: Partial<HubStatus> = {},
  { origin = HOME, refuse = () => undefined }: { origin?: string; refuse?: (payload: HubPayload) => object | undefined } = {},
) {
  const asked: HubPayload[] = [];
  let status: HubStatus = { ...ON, ...over };
  const request = async (_command: string, given?: unknown) => {
    const payload = given as HubPayload;
    if (payload.action === "status") return { ok: true, result: status };
    asked.push(payload);
    const error = refuse(payload);
    if (error !== undefined) return { ok: false, error };
    const { tailscale: _gone, ...rest } = status;
    if (payload.action === "tailscale")
      status = payload.on
        ? { ...rest, tailscale: TAILNET, urls: [TAILNET, HOME, NAMED], open: [TAILNET, HOME, NAMED] }
        : { ...rest, urls: [HOME, NAMED], open: [HOME, NAMED] };
    return { ok: true, result: status };
  };
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} timeZone="UTC">
      <Access origin={origin} />
    </InWorkspace>,
  );
  const toggle = (label: string): HTMLButtonElement => {
    const found = view.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`);
    if (found === null) throw new Error(`no switch says ${label}`);
    return found;
  };
  const dialog = (): HTMLElement => {
    const open = [...view.querySelectorAll<HTMLElement>("dialog")].at(-1);
    if (open === undefined) throw new Error("no dialog is open");
    return open;
  };
  const steps = () => [...view.querySelectorAll(".access-step")].map((step) => step.textContent);
  return { view, asked, toggle, dialog, steps };
}

describe("Settings → Access", () => {
  it("says where Tavi opens from, a step at a time, and what a plain address costs", async () => {
    const { steps, toggle } = await access({ open: [HOME] });
    expect(steps()).toEqual([
      expect.stringContaining("Always on"),
      expect.stringMatching(/Home network.*192\.168\.1\.20:8790.*study\.local:8790not open now.*microphone and the camera/u),
      expect.stringMatching(/Tailscale.*Install Tailscale/u),
    ]);
    expect(toggle("Home network").getAttribute("aria-checked")).toBe("true");
    expect(toggle("Tailscale").getAttribute("aria-checked")).toBe("false");
  });

  it("says when no page answers, or there is no network to answer on", async () => {
    expect((await access({ open: [], followed: false })).steps()[1]).toContain("start Tavi on its computer");
    expect((await access({ open: [] })).steps()[1]).toContain("Another program may have the port");
    const none = (await access({ open: [], urls: [] })).steps()[1];
    expect(none).toContain("on no home network now");
    expect(none).not.toContain("not encrypted");
  });

  it("shows a code of the address that answers, to scan", async () => {
    const { view, dialog } = await access({ open: [NAMED] });
    await clickSettled(button(view, "Show QR code"));
    expect(dialog().querySelector(".qr-code")?.getAttribute("aria-label")).toBe(`QR code of ${NAMED}`);
    expect(dialog().textContent).toContain("on your home network");
  });

  it("says which address is a number and which a name, and scans the number whatever comes first", async () => {
    const { view, dialog, steps } = await access({ urls: [NAMED, HOME], open: [NAMED, HOME] });
    expect(steps()[1]).toMatch(/192\.168\.1\.20:8790.*By number.*study\.local:8790.*By name/u);
    await clickSettled(button(view, "Show QR code"));
    expect(dialog().querySelector(".qr-code")?.getAttribute("aria-label")).toBe(`QR code of ${HOME}`);
    // Alone, a number needs no explaining, and a name does.
    expect((await access({ urls: [HOME], open: [HOME] })).steps()[1]).not.toContain("By number");
    expect((await access({ urls: [NAMED], open: [NAMED] })).steps()[1]).toContain("cannot find a name like this");
    // Of several numbers it is said once, and never of one that does not open.
    const two = (await access({ urls: [HOME, "http://10.0.0.7:8790", NAMED], open: [HOME, "http://10.0.0.7:8790", NAMED] })).steps()[1];
    expect(two?.split("By number")).toHaveLength(2);
    const closed = (await access({ open: [NAMED] })).steps()[1];
    expect(closed).toContain("not open now");
    expect(closed).not.toContain("By number");
  });

  it("turns Tailscale on, with the password asked for when it is wanted, and off again once that is confirmed", async () => {
    const { view, asked, toggle, dialog, steps } = await access(
      {},
      {
        refuse: (payload) =>
          payload.action === "tailscale" && payload.password === undefined && payload.on
            ? { code: IPC_PASSWORD_NEEDED, message: "Your password again" }
            : undefined,
      },
    );
    await clickSettled(toggle("Tailscale"));
    await fill(dialog().querySelector('input[name="password"]'), "three small green boats");
    await clickSettled(button(dialog(), "Go on"));
    expect(asked).toEqual([
      { action: "tailscale", on: true },
      { action: "tailscale", on: true, password: "three small green boats" },
    ]);
    expect(view.textContent).toContain(`Tavi answers at ${TAILNET} now.`);
    expect(steps()[2]).toContain("home screen work here");
    expect(toggle("Tailscale").getAttribute("aria-checked")).toBe("true");
    await clickSettled(toggle("Tailscale"));
    expect(asked).toHaveLength(2);
    await clickSettled(button(dialog(), "Turn off"));
    expect(asked.at(-1)).toEqual({ action: "tailscale", on: false });
    expect(view.textContent).toContain("no longer answers over Tailscale");
  });

  it("warns whoever is on the address they are about to close", async () => {
    const { toggle, dialog } = await access({ tailscale: TAILNET, urls: [TAILNET, HOME], open: [TAILNET, HOME] }, { origin: TAILNET });
    await clickSettled(toggle("Tailscale"));
    expect(dialog().textContent).toContain("which this page is open at");
  });

  it("says that what it is open at is closed, whose answer never comes, and calls a lost answer elsewhere a failure", async () => {
    const lost = { refuse: () => ({ code: "DISCONNECTED", message: "the connection closed" }) };
    const served = { tailscale: TAILNET, urls: [TAILNET, HOME], open: [TAILNET, HOME] };
    for (const [what, origin, said] of [
      ["Tailscale", TAILNET, "This address is closed now."],
      ["Home network", TAILNET, "The home network is off now."],
      ["Home network", HOME, "The home network is off now."],
    ] as const) {
      const { view, toggle, dialog, steps } = await access(served, { origin, ...lost });
      await clickSettled(toggle(what));
      await clickSettled(button(dialog(), "Turn off"));
      expect(view.textContent).toContain(said);
      expect(steps()).toEqual([]);
    }
    const { view, toggle, dialog, steps } = await access(served, { origin: HOME, ...lost });
    await clickSettled(toggle("Tailscale"));
    await clickSettled(button(dialog(), "Turn off"));
    expect(view.textContent).toContain("the connection closed");
    expect(steps()).toHaveLength(3);
  });

  it("says why Tailscale could not be turned on, and leaves it off", async () => {
    const { view, toggle } = await access({}, { refuse: () => ({ code: "NOT_CONFIGURED", message: "Tailscale is not installed" }) });
    await clickSettled(toggle("Tailscale"));
    expect(view.textContent).toContain("Tailscale is not installed");
    expect(toggle("Tailscale").getAttribute("aria-checked")).toBe("false");
  });

  it("turns the home network off only once somebody has read what that does", async () => {
    const { asked, toggle, dialog } = await access();
    await clickSettled(toggle("Home network"));
    expect(dialog().textContent).toContain("Everyone is signed out on every device");
    await clickSettled(button(dialog(), "Cancel"));
    expect(asked).toEqual([]);
    await clickSettled(toggle("Home network"));
    await clickSettled(button(dialog(), "Turn off"));
    expect(asked).toEqual([{ action: "off" }]);
  });

  it("lists the address of the household's own proxy, a terminal's to change", async () => {
    const own = "https://tavi.example.com";
    const { view, dialog, steps } = await access({ publicUrl: own, urls: [own, HOME], open: [own, HOME] });
    expect(steps()).toHaveLength(4);
    expect(steps()[3]).toMatch(/Your own address.*Set in a terminal.*tavi\.example\.com.*tavi hub on --public-url/u);
    await clickSettled([...view.querySelectorAll("button")].filter((one) => one.textContent === "Show QR code").at(-1));
    expect(dialog().textContent).toContain("that can reach this address");
  });
});

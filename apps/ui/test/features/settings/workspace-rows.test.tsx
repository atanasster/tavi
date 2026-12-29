// @vitest-environment jsdom
import type { ReactNode } from "react";

import type { WorkspaceSettingsAnswer } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HomeDefaults, SoloAccount } from "../../../src/features/settings/HomeDefaults.js";
import { PermissionsSettings } from "../../../src/features/settings/PermissionsSettings.js";
import { currentLocale, setLocale } from "../../../src/lib/i18n.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { click, mountSettled as mount, settle, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";
import { pick, selected } from "../../pick.js";

/** The rows that each save one setting of the workspace as it is changed: language, time zone, and keys in results. */

afterEach(async () => {
  unmountAll();
  await setLocale("en");
});

interface Write {
  readonly action: string;
  readonly key: string;
  readonly value?: string;
  readonly expectedRevision: number;
}

/** An owner that refuses a revision which is not the current one, as the settings store does; `hold` keeps saves waiting. */
function owner() {
  let answer: WorkspaceSettingsAnswer = {
    workspaceId: "default",
    revision: 1,
    settings: {},
    effective: { timezone: "UTC", locale: "en", redactToolResults: true },
    hostTimezone: "UTC",
  };
  const writes: Write[] = [];
  let gate: Promise<void> | undefined;
  let refusal: string | undefined;
  const save = ({ action, key, value, expectedRevision }: Write): unknown => {
    if (refusal !== undefined || expectedRevision !== answer.revision)
      return { ok: false, error: { code: "CONFLICT", message: refusal ?? "stale revision" } };
    const settings = { ...answer.settings, [key]: action === "unset" ? undefined : value };
    const shown = key === "redactToolResults" ? value !== "off" : (value ?? "UTC");
    answer = { ...answer, revision: answer.revision + 1, settings, effective: { ...answer.effective, [key]: shown } };
    return { ok: true, result: answer };
  };
  const client: SettingsClient = {
    request: async (command, payload) => {
      if (command !== "workspace-settings") return { ok: true, result: { rules: [], grants: [] } } as never;
      const body = payload as Write;
      if (body.action === "get") return { ok: true, result: answer } as never;
      writes.push(body);
      await gate;
      return save(body) as never;
    },
  };
  return {
    client,
    writes,
    hold: (): (() => void) => {
      let release = (): void => undefined;
      gate = new Promise((done) => {
        release = done;
      });
      return release;
    },
    refuse: (message: string): void => {
      refusal = message;
    },
  };
}

const inWorkspace = (client: SettingsClient, page: ReactNode) => (
  <InWorkspace client={client} workspaceId="default" admin>
    {page}
  </InWorkspace>
);
const field = (page: HTMLElement, name: string) => page.querySelector(`[aria-label="${name}"]`);

describe("the language and the time zone of a home", () => {
  it("alone, speaks a picked language at once, and says it was saved in it", async () => {
    const { client, writes } = owner();
    const page = await mount(inWorkspace(client, <SoloAccount />));
    await pick(field(page, "Language"), "bg");
    await vi.waitFor(() => expect(currentLocale()).toBe("bg"));
    expect(writes).toEqual([expect.objectContaining({ action: "set", key: "locale", value: "bg", expectedRevision: 1 })]);
  });

  it("where people sign in, leaves the page in the reader's own language", async () => {
    const { client, writes } = owner();
    const page = await mount(inWorkspace(client, <HomeDefaults household />));
    await pick(field(page, "Language"), "bg");
    await settle();
    expect(writes).toHaveLength(1);
    expect(currentLocale()).toBe("en");
    expect(page.querySelector(".setting-saved .icon, .setting-saved svg")).not.toBeNull();
  });

  it("clears the time zone to follow the computer, and sends each change the revision that the last one made", async () => {
    const { client, writes } = owner();
    const page = await mount(inWorkspace(client, <HomeDefaults household />));
    await pick(field(page, "Timezone"), "Europe/Sofia");
    await pick(field(page, "Timezone"), "");
    await settle();
    expect(writes.map(({ action, value, expectedRevision }) => [action, value, expectedRevision])).toEqual([
      ["set", "Europe/Sofia", 1],
      ["unset", undefined, 2],
    ]);
  });

  it("puts the old value back where the change is refused, and says why", async () => {
    const { client, refuse } = owner();
    const page = await mount(inWorkspace(client, <HomeDefaults household />));
    refuse("Not now");
    await pick(field(page, "Timezone"), "Europe/Sofia");
    await settle();
    expect(selected(field(page, "Timezone"))).toBe("");
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Not now");
  });
});

describe("hiding keys and passwords in results", () => {
  it("is turned off and on again before the first change is saved", async () => {
    const { client, writes, hold } = owner();
    const page = await mount(inWorkspace(client, <PermissionsSettings />));
    const toggle = () => field(page, "Hide keys and passwords");
    const release = hold();
    await click(toggle());
    await click(toggle());
    release();
    await settle();
    expect(writes.map(({ action, expectedRevision }) => [action, expectedRevision])).toEqual([
      ["set", 1],
      ["unset", 2],
    ]);
    expect(toggle()?.getAttribute("aria-checked")).toBe("true");
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });
});

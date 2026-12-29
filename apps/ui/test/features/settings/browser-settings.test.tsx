// @vitest-environment jsdom
import { DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS, type WorkspaceSettingsAnswer } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { WebBrowserSettings } from "../../../src/features/settings/BrowserSettings.js";
import { button, clickSettled as click, fill, mountSettled as mount, pageOf } from "../../support/dom.js";
import { rowIn, rowNames } from "../../support/setting-rows.js";
import { settingsOwner } from "../../support/workspace-settings.js";
import { InWorkspace } from "../../support/workspace.js";

/** Settings → Abilities → Web browser: which sites leave no picture, the browser's profile, and the site recipes. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const recipe = (host: string) => ({
  host,
  steps: [
    { kind: "type", role: "combobox", label: "Where from?" },
    { kind: "scroll", value: "down" },
  ],
  results: 9,
  uses: 2,
  updatedAt: "2026-10-08T12:00:00.000Z",
});

/** An owner with recipes for `hosts`; what it was asked of the browser is in `asked`. */
function owner(
  hosts: readonly string[],
  settings: WorkspaceSettingsAnswer["settings"] = {},
  options: Parameters<typeof settingsOwner>[1] = {},
) {
  let kept = [...hosts];
  const asked: Record<string, unknown>[] = [];
  const { client, writes } = settingsOwner(settings, {
    ...options,
    answer: (command, body) => {
      if (command !== "browser") return undefined;
      const { action, host, forget } = body;
      if (action === "propose-site-note") {
        asked.push(body);
        return { proposed: { id: "recipe-google-com", name: host, hosts: [host], file: "recipe-google-com.json", on: false } };
      }
      if (forget !== undefined) {
        asked.push(body);
        kept = forget === true ? [] : kept.filter((one) => one !== forget);
      }
      return { recipes: kept.map(recipe) };
    },
  });
  return { client, writes, asked };
}
const show = (client: ReturnType<typeof owner>["client"], household = false) =>
  mount(
    <InWorkspace client={client} workspaceId="default" timeZone="UTC">
      <WebBrowserSettings household={household} />
    </InWorkspace>,
  );

describe("the sites that leave no picture", () => {
  const NAME = "Sites that leave no picture";

  it("are the usual ones until a list is saved, which is checked first and can be put back", async () => {
    const { client, writes } = owner([]);
    const page = await show(client);
    const field = () => rowIn(page, NAME).querySelector("input");
    expect(field()?.value).toBe(DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS.join(", "));
    expect(rowNames(page)).not.toContain("The usual sites");

    // What is no list of sites is refused here, before the owner is asked, and stays to be put right.
    await fill(field(), "mail.example.com, not a host");
    await click(button(rowIn(page, NAME), "Save"));
    expect(rowIn(page, NAME).querySelector('[role="alert"]')?.textContent).toContain("not a host is not a site or *.domain");
    expect(field()?.value).toBe("mail.example.com, not a host");
    expect(writes).toEqual([]);

    await fill(field(), "mail.example.com, *.Bank");
    await click(button(rowIn(page, NAME), "Save"));
    const key = { workspaceId: "default", key: "browserNoThumbnailHosts" };
    expect(writes).toEqual([{ action: "set", ...key, value: "mail.example.com, *.Bank", expectedRevision: 1 }]);
    expect(field()?.value).toBe("mail.example.com, *.bank");

    expect(rowIn(page, "The usual sites").textContent).toContain(DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS.join(", "));
    await click(button(page, "Go back to them"));
    expect(writes[1]).toEqual({ action: "unset", ...key, expectedRevision: 2 });
    expect(field()?.value).toBe(DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS.join(", "));
    expect(rowNames(page)).not.toContain("The usual sites");
  });

  it("are none when the list says so", async () => {
    const { client, writes } = owner([]);
    const page = await show(client);
    await fill(rowIn(page, NAME).querySelector("input"), "none");
    await click(button(rowIn(page, NAME), "Save"));
    expect(writes.at(-1)).toMatchObject({ key: "browserNoThumbnailHosts", value: "none" });
    expect(rowIn(page, NAME).querySelector("input")?.value).toBe("none");
  });

  it("are left out for an older owner, which does not answer for them", async () => {
    expect(rowNames(await show(owner([], {}, { older: true }).client))).toEqual(["Browser profile"]);
  });
});

describe("Settings → Abilities → Web browser", () => {
  it("clears each person's own browser under Account where people sign in", async () => {
    expect(rowNames(await show(owner([]).client, true))).not.toContain("Browser profile");
  });

  it("shows nothing to set while the browser's plugin is off", async () => {
    const page = await show(owner(["google.com"], {}, { disabledPlugins: ["tavi.browser"] }).client);
    expect(page.textContent).toContain("This is turned off under Plugins.");
    expect(rowNames(page)).toEqual([]);
  });
});

describe("the site recipes", () => {
  it("show how each site was last used, with its steps as the agent is shown them", async () => {
    const page = await show(owner(["google.com"]).client);
    const row = rowIn(page, "google.com");
    expect(row.querySelector(".setting-help")?.textContent).toBe("2 steps, used 2 times, last Thu 8 Oct");
    expect([...row.querySelectorAll("details li")].map((item) => item.textContent)).toEqual([
      "type combobox “Where from?”",
      "scroll the page (down)",
    ]);
  });

  it("are saved as a site note that is off, with how to turn it on", async () => {
    const { client, asked } = owner(["google.com"]);
    const page = await show(client);
    const save = button(page, "Save as a site note");
    // Its name starts with the words it shows, then says which site's.
    expect(save?.getAttribute("aria-label")).toBe("Save as a site note: google.com");
    await click(save);
    expect(asked).toEqual([{ action: "propose-site-note", workspaceId: "default", host: "google.com" }]);
    const said = [...rowIn(page, "google.com").querySelectorAll('[role="status"]')].map((status) => status.textContent).join(" ");
    expect(said).toContain("Saved as the site note recipe-google-com, off");
    const folded = rowIn(page, "google.com").querySelector("details")?.textContent;
    expect(folded).toContain("site-notes/recipe-google-com.json");
    expect(folded).toContain("tavi browser site-notes --on recipe-google-com");
    // Saved once: a second, which the owner would refuse, is not offered.
    expect(button(page, "Save as a site note")).toBeUndefined();
  });

  it("are forgotten one at a time, or all of them after a yes", async () => {
    const { client, asked } = owner(["a.example", "b.example", "c.example"]);
    const page = await show(client);
    const { press, inDialog } = pageOf(page);
    await press("More for a.example");
    await press("Forget");
    expect(asked).toEqual([{ action: "recipes", workspaceId: "default", forget: "a.example" }]);
    expect(page.textContent).toContain("Forgotten: a.example.");
    expect(rowNames(page)).toContain("b.example");
    await press("Forget all…");
    expect(asked).toHaveLength(1);
    await inDialog("Forget all");
    expect(asked[1]).toEqual({ action: "recipes", workspaceId: "default", forget: true });
    expect(page.textContent).toContain("Every site recipe is forgotten.");
    expect(rowNames(page)).not.toContain("b.example");
  });
});

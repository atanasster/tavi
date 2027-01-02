import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import type { SettingsView } from "../../../src/App.js";
import { Settings } from "../../../src/features/settings/SettingsPage.js";
import { SettingsNav, settingsNavReady } from "../../../src/features/settings/SettingsNav.js";
import { CredentialsSettings } from "../../../src/features/settings/CredentialsSettings.js";
import { ModelBrowser } from "../../../src/features/settings/ModelBrowser.js";
import { PasswordInput } from "../../../src/features/settings/PasswordInput.js";
import { InstructionsSettings } from "../../../src/features/settings/InstructionsSettings.js";
import { WebSearchFormModal } from "../../../src/features/settings/WebSearchFormModal.js";
import { WebSearchSettings } from "../../../src/features/settings/WebSearchSettings.js";
import { SETTINGS_SUBS } from "../../../src/features/shell/route.js";
import { WorkspaceProvider } from "../../../src/features/shell/Workspace.js";
import { InWorkspace } from "../../support/workspace.js";

// Its list is a lazy chunk: fetched up front, it renders in one pass.
beforeAll(settingsNavReady);

/**
 * Every `SettingsView`, with the heading its page renders before its data loads.
 *
 * `Record<SettingsView, string>` is the gate: the union gains a member and this
 * does not compile, so a view cannot be added to the type — and reachable through
 * the settings route — while rendering nothing and appearing in no tab.
 */
const SETTINGS_VIEW_HEADING: Readonly<Record<SettingsView, string>> = {
  overview: "Settings",
  account: "Account",
  memory: "Memory",
  people: "People",
  hardware: "Home devices",
  access: "Access",
  models: "Models",
  instructions: "Instructions",
  abilities: "Abilities",
  apps: "Apps",
  permissions: "Permissions",
  advanced: "Advanced",
};

/** The ported views, as first rendered (before their data loads). */

const client = { request: () => new Promise<never>(() => undefined) };
const noop = () => undefined;
const account = { signOut: () => Promise.resolve({ ok: true, value: undefined } as const) };

/** The pages that Settings' nav lists, in order. */
const listed = (nav: Partial<Parameters<typeof SettingsNav>[0]>, admin = true): readonly (string | undefined)[] =>
  [
    ...renderToStaticMarkup(
      <WorkspaceProvider client={client} workspaceId="default" timeZone={undefined} admin={admin}>
        <SettingsNav view="models" onOpen={noop} {...nav} />
      </WorkspaceProvider>,
    ).matchAll(/settings-item-label">([^<]*)/gu),
  ].map(([, label]) => label);

describe("the settings views", () => {
  it("renders the web search form with tavi's four kinds, a masked key and no instance field for a hosted kind", () => {
    const html = renderToStaticMarkup(<WebSearchFormModal taken={["tavily"]} onSave={() => Promise.resolve(undefined)} onClose={noop} />);
    for (const label of ["Tavily", "Brave Search", "Serper", "SearXNG"]) expect(html).toContain(label);
    expect(html).toContain("<dialog");
    // The next free name, since `tavily` is taken.
    expect(html).toContain('value="tavily-2"');
    expect(html).toContain('class="secret"');
    expect(html).toContain("optional: Tavily also runs keyless");
    expect(html).not.toContain("Instance address");
  });

  it("masks a credential's value, and never prefills it", () => {
    const html = renderToStaticMarkup(<PasswordInput id="v" value="" placeholder="Paste the secret" invalid={false} onChange={noop} />);
    // Masked by CSS, not a password field, so password managers offer no saved logins.
    expect(html).not.toContain('type="password"');
    expect(html).toContain('class="secret"');
    expect(html).toContain('autoComplete="off"');
    expect(html).toContain('data-lpignore="true"');
    expect(html).toContain('value=""');
  });

  it("renders each settings page's heading while its data loads", () => {
    expect(
      renderToStaticMarkup(
        <InWorkspace client={client} workspaceId="default">
          <ModelBrowser />
        </InWorkspace>,
      ),
    ).toContain("<h1>Models</h1>");
    expect(
      renderToStaticMarkup(
        <InWorkspace client={client}>
          <WebSearchSettings />
        </InWorkspace>,
      ),
    ).toContain("<h1>Web search</h1>");
    const credentials = renderToStaticMarkup(
      <InWorkspace client={client}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    expect(credentials).toContain("<h1>Stored keys</h1>");
    expect(credentials).toContain("Their values are never shown.");
    // The system prompt editor (step 4): its heading and activation copy render
    // before the load answers, so a slow owner is not a blank page. (The
    // labelled textarea appears once the answer arrives; the DOM suite covers
    // that.)
    const systemPrompt = renderToStaticMarkup(
      <InWorkspace client={client} workspaceId="default">
        <InstructionsSettings />
      </InWorkspace>,
    );
    expect(systemPrompt).toContain("<h1>Instructions</h1>");
    expect(systemPrompt).toContain("A change applies from each chat&#x27;s next message");
    expect(systemPrompt).toContain("Loading system prompt…");
  });

  it("renders every `SettingsView` and every page under one, headed by the name it is listed by, and lists each once", () => {
    const heading = (view: SettingsView, sub?: string) =>
      renderToStaticMarkup(
        <WorkspaceProvider client={client} workspaceId="default" timeZone={undefined}>
          <Settings view={view} sub={sub} ideas account={account} />
        </WorkspaceProvider>,
      ).match(/<h1>([^<]*)</u)?.[1];
    const views = Object.keys(SETTINGS_VIEW_HEADING) as SettingsView[];
    for (const view of views) expect(heading(view), view).toBe(SETTINGS_VIEW_HEADING[view]);
    for (const [view, subs] of Object.entries(SETTINGS_SUBS) as [SettingsView, readonly { value: string; label: string }[]][])
      for (const { value, label } of subs) expect(heading(view, value), `${view}/${value}`).toBe(label);
    expect(listed({ ideas: true, accounts: true })).toEqual(["Overview", ...views.slice(1).map((view) => SETTINGS_VIEW_HEADING[view])]);
  });

  it("shows a member their own pages alone, whichever the address names", () => {
    const shell = renderToStaticMarkup(
      <WorkspaceProvider client={client} workspaceId="default" timeZone={undefined} admin={false}>
        <Settings view="advanced" sub="keys" account={account} />
      </WorkspaceProvider>,
    );
    expect(shell).toContain("<h1>Account</h1>");
    expect(shell).not.toContain("Stored keys");
    const overview = renderToStaticMarkup(
      <WorkspaceProvider client={client} workspaceId="default" timeZone={undefined} admin={false}>
        <Settings view="overview" account={account} />
      </WorkspaceProvider>,
    );
    expect([...overview.matchAll(/setting-name">([^<]*)/gu)].map(([, name]) => name)).toEqual([
      "Account",
      "Memory",
      "Home devices",
      "Permissions",
    ]);
    expect(listed({ accounts: true, view: "advanced" }, false)).toEqual(["Overview", "Account", "Memory", "Home devices", "Permissions"]);
  });

  it("lists nothing until it is known whose page it is, rather than a member's pages to an admin", () => {
    expect(listed({ accounts: true, known: false }, false)).toEqual([]);
  });

  it("offers Ideas, and Access, only where the owner does, and says how signing in begins", () => {
    const page = (view: SettingsView, sub?: string) =>
      renderToStaticMarkup(
        <WorkspaceProvider client={client} workspaceId="default" timeZone={undefined}>
          <Settings view={view} sub={sub} />
        </WorkspaceProvider>,
      );
    expect(page("abilities")).not.toContain("/settings/abilities/ideas");
    expect(page("abilities", "ideas")).toContain("This Tavi does not offer Ideas.");
    expect(listed({})).not.toContain("Access");
    expect(listed({})).toEqual(expect.arrayContaining(["Account", "People"]));
    for (const view of ["access", "account"] as const) expect(page(view)).toContain("Nobody signs in to this Tavi");
  });
});

import { HOUSEHOLD_PRINCIPAL_ID } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { householdOf, SAM, withSam } from "../support/household.js";

/** Whom a Google account's mail and calendar are offered to on a real owner, as its page's choices change. */

const directories = temporaryDirectories({ prefix: "tavi-shared-accounts-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const NOW = "2026-03-01T00:00:00.000Z";
const SEARCH = "gmail.gmail_1.search";
const EVENTS = "gmail.gmail_1.list_events";
const CREATE = "gmail.gmail_1.create_event";

describe("a Google account in a household", { timeout: 60_000 }, () => {
  it("is used by everyone with an account at home once it is shared, for as long as they have one", async () => {
    const { owner, terminal } = await householdOf(directories.create(), running, { prepare: withSam });
    const { runtime } = owner.handle;
    const { messagingConnections, people } = runtime.store.asPort().repositories;
    // Signed out, so nothing here reaches Google: a signed-out account still offers its tools.
    await messagingConnections.save(
      {
        connectionId: "gmail-1",
        providerId: "gmail",
        workspaceId: "default",
        accountIdentity: "home@gmail.example",
        settings: { receive: false },
        credentialRefs: {},
        enabled: true,
        authState: "expired",
      },
      NOW,
    );
    const app = async (payload: Record<string, unknown>) =>
      expect(await terminal.ask("apps", { workspaceId: "default", appId: "gmail", accountId: "gmail-1", ...payload })).toMatchObject({
        ok: true,
      });
    const offeredTo = async (principalId: string) =>
      (await runtime.tools.listOffered({ workspaceId: "default", principalId, operator: principalId === "operator" }))
        .map((tool) => tool.id)
        .filter((id) => [SEARCH, EVENTS, CREATE].includes(id))
        .sort();
    const every = [SEARCH, EVENTS, CREATE].sort();

    await app({ action: "mailbox", mailbox: "read" });
    await app({ action: "calendar", on: true });
    expect(await offeredTo("operator")).toEqual(every);
    expect(await offeredTo(SAM)).toEqual([]);

    await app({ action: "sharing", sharing: "shared" });
    expect(await offeredTo(SAM)).toEqual(every);
    expect(await offeredTo(HOUSEHOLD_PRINCIPAL_ID)).toEqual([EVENTS]);
    expect(await offeredTo("somebody-on-telegram")).toEqual([]);

    await app({ action: "sharing", sharing: "personal" });
    expect(await offeredTo(SAM)).toEqual([]);

    await app({ action: "sharing", sharing: "shared" });
    await people.update({ workspaceId: "default", principalId: SAM }, { state: "removed", removedAt: NOW });
    expect(await offeredTo(SAM)).toEqual([]);
    expect(await offeredTo("operator")).toEqual(every);
  });
});

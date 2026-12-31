import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { SAM } from "../support/household.js";
import { twoPeople } from "../support/two-people.js";

/** What each person decides for themself: their chats' calls, their standing rules, and what their agent may reach. */

const directories = temporaryDirectories({ prefix: "tavi-own-decisions-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const home = async (options?: Parameters<typeof twoPeople>[2]) => await twoPeople(directories.create(), running, options);
type Home = Awaited<ReturnType<typeof home>>;

/** The ids of the stored rules a person's page, or the terminal, lists. */
const rulesOf = async (asker: Home["sam"]): Promise<readonly string[]> => {
  const { rules } = (await asker.ask("permissions", { action: "rules" })).result as {
    readonly rules: readonly { readonly ruleId: string; readonly source: string }[];
  };
  return rules.filter((rule) => rule.source === "operator").map((rule) => rule.ruleId);
};

describe("a person's own decisions", () => {
  it("lets a member allow a call always in their own chats, and nobody else's", async () => {
    const { sam, admin, mine, said, repositories } = await home();
    const verdict = { expectedSteps: 1, verdict: "approve", scope: "always" };
    expect(await admin.ask("approve", { taskId: mine.approving, ...verdict })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await sam.ask("approve", { taskId: mine.approving, ...verdict })).toMatchObject({ ok: true });
    await waitFor(async () => (await repositories.tasks.get(mine.approving))?.status === "completed");
    const made = (await repositories.toolPolicy.listRules("default")).filter((rule) => rule.toolPattern === "browser.*");
    expect(made).toMatchObject([{ principalId: SAM, createdBy: SAM, fromApproval: true }]);
    expect((await said(SAM, "browse once more")).outcome?.status).toBe("completed");
    expect((await said("operator", "browse once more")).outcome?.status).toBe("waiting");
  });

  it("shows and removes a person's own rules on their page, and everybody's on an admin's", async () => {
    const { sam, admin, host, mine, theirs, repositories } = await home();
    const shared = { ruleId: "shared", toolPattern: "web_fetch", argMatcher: "https://news.example/*", decision: "allow" } as const;
    await repositories.toolPolicy.putRule({
      ...shared,
      workspaceId: "default",
      source: "operator",
      createdBy: "operator",
      createdVia: "cli",
      createdAt: "2026-05-01T10:00:00.000Z",
    });
    const seen = [await rulesOf(sam), await rulesOf(admin), await rulesOf(host)];
    for (const rules of seen) expect(rules).toContain("shared");
    expect(seen.map((rules) => [mine.ruleId, theirs.ruleId].map((id) => rules.includes(id)))).toEqual([
      [true, false],
      [false, true],
      [true, true],
    ]);
    const remove = async (asker: Home["sam"], ruleId: string) => await asker.ask("permissions", { action: "remove", ruleId });
    expect(await remove(sam, "shared")).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await remove(sam, theirs.ruleId)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await remove(admin, mine.ruleId)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await remove(sam, mine.ruleId)).toMatchObject({ ok: true });
    expect(await remove(admin, "shared")).toMatchObject({ ok: true });
    expect(await rulesOf(host)).toContain(theirs.ruleId);
  });

  it("keeps the host's screen, camera and motors from a member's chats, until they are an admin", async () => {
    const { host, repositories, runtime, said } = await home();
    const denied = async (principalId: string) =>
      (await runtime.toolRulesInForce("default", principalId))
        .filter((rule) => rule.ruleId.startsWith("profile-member-") && rule.decision === "deny")
        .map(({ toolPattern }) => toolPattern);
    // Who is in, what of the home is open and what it draws are the admins' to ask as well; its lights are everybody's.
    const ofTheHost = ["desktop.*", "camera.*", "display.*", "motion.*", "sensors.*", "devices.*"];
    const [sams, admins, contacts] = [await denied(SAM), await denied("operator"), await denied("p-from-a-channel")];
    expect(sams.filter((pattern) => !pattern.startsWith("home."))).toEqual(ofTheHost);
    const ofTheHome = runtime.tools.list().flatMap(({ id }) => (id.startsWith("home.") ? [id] : []));
    expect(ofTheHome).toEqual(expect.arrayContaining(["home.power", "home.things", "home.set"]));
    expect(sams.filter((pattern) => pattern.startsWith("home."))).toEqual(
      ofTheHome.filter((id) => id !== "home.things" && id !== "home.set"),
    );
    expect(admins).toEqual([]);
    // Somebody who only writes in from a channel lives here no more than their account does.
    expect(contacts).toEqual([...ofTheHost, "home.*"]);
    // Let hear of the faults of one device, they have the tool that tells them, and no other of the devices.
    const faults = { holder: { kind: "person", id: SAM }, device: "car" } as const;
    await repositories.devices.add(
      { id: "car", handle: "car", name: "Car", area: null, about: null, approves: false },
      "2026-05-01T10:00:00.000Z",
    );
    await repositories.permits.set({ ...faults, can: ["see", "read"] }, "2026-05-01T10:00:00.000Z");
    expect(await denied(SAM)).toContain("devices.*");
    await repositories.permits.set({ ...faults, can: ["faults"] }, "2026-05-01T10:00:00.000Z");
    const held = (await denied(SAM)).filter((pattern) => pattern.startsWith("devices."));
    const others = runtime.tools.list().flatMap(({ id }) => (id.startsWith("devices.") && id !== "devices.read" ? [id] : []));
    expect(held).toEqual(others);
    expect(others).toEqual(expect.arrayContaining(["devices.call", "devices.set", "devices.describe"]));
    expect(await denied(SAM)).toEqual(expect.arrayContaining(["home.power"]));
    await repositories.permits.set({ ...faults, can: [] }, "2026-05-01T10:00:00.000Z");
    const shown = await said(SAM, "put it on the countertop");
    expect(shown.outcome).toMatchObject({ status: "completed", finalText: expect.stringContaining("for its admins to use") });
    expect(await host.ask("people", { action: "role", personId: SAM, role: "admin" })).toMatchObject({ ok: true });
    expect(await denied(SAM)).toEqual([]);
  });

  it("opens the host's folders to an admin's chats, and to nobody's who is one no more", async () => {
    const shared = directories.create();
    const { host, runtime, mine } = await home({ fsRoots: [shared] });
    const scope = { workspaceId: "default", principalId: SAM };
    const attach = async () =>
      await runtime.chatFolders.set(scope, mine.approving, { kind: "primary", path: shared }, { frontEnd: "local" });
    const role = async (to: string) =>
      expect(await host.ask("people", { action: "role", personId: SAM, role: to })).toMatchObject({ ok: true });
    await expect(attach()).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await role("admin");
    expect(await attach()).toMatchObject({ primaryKind: "host" });
    await role("member");
    expect(await runtime.chatFolders.resolve(scope, mine.approving)).toMatchObject({ primaryKind: "managed", attachments: [] });
  });

  it("closes a person's own browser sessions with their profile, and everybody's for an admin alone", async () => {
    const { sam, admin, runtime, mine, theirs } = await home();
    const clear = async (asker: Home["sam"], more = {}) => await asker.ask("browser", { action: "clear-profile", ...more });
    expect(await clear(sam, { everyone: true })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await clear(sam)).toEqual(expect.objectContaining({ ok: true, result: { closed: 1 } }));
    await expect(runtime.browser.observe(mine.sessionId)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await runtime.browser.observe(theirs.sessionId);
    expect(await clear(admin, { everyone: true })).toMatchObject({ ok: true, result: { closed: 1 } });
  });
});

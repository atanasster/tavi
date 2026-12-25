import { RESET_INSTANCE_CONFIRMATION, type IpcCaller, type ModelPort } from "@tavi/contracts";
import { sweepSchedules } from "@tavi/agent-host/schedule-scheduler";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { dailyRoutine } from "../support/daily-routine.js";
import { PASSWORD } from "../support/hub-owner.js";
import { householdOf, SAM, withSam, type Asker } from "../support/household.js";

const directories = temporaryDirectories({ prefix: "tavi-caller-acts-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const greeting: ModelPort = {
  stream: async ({ attemptId }) => ({ status: "completed", attemptId, text: "hello", toolCalls: [], usage: {} }),
};

/** A home with Sam in it, and each of the ways in: every answer refused fails the test that asked. */
async function home() {
  const household = await householdOf(directories.create(), running, {
    prepare: withSam,
    runtime: { defaultConnectionId: "fixture-conn" },
    overrides: { modelOverride: greeting },
  });
  const { bridge, terminal } = household;
  const asking =
    (from: Asker, caller?: IpcCaller) =>
    async <T = Record<string, unknown>>(command: string, payload: Record<string, unknown>): Promise<T> => {
      const answer = await from.ask(command, { workspaceId: "default", ...payload }, caller);
      expect(answer, `${command} ${String(payload["action"])}: ${answer.error?.message ?? ""}`).toMatchObject({ ok: true });
      return answer.result as T;
    };
  const [admin, member] = [await household.signIn("Laptop"), await household.join("Sam")];
  return {
    ...household,
    repositories: household.owner.handle.runtime.store.asPort().repositories,
    samCaller: member.caller,
    admin: asking(bridge, admin.caller),
    sam: asking(bridge, member.caller),
    /** A page from the terminal's link. */
    link: asking(bridge),
    host: asking(terminal),
  };
}

const names = (rows: readonly { readonly name: string }[]): string[] => rows.map((row) => row.name).sort();

describe("a second account", () => {
  it("opens a Home of its own with its first message, whoever the page says it is", async () => {
    const { sam, admin, repositories } = await home();
    const first = { target: "home", approval: "client", prompt: "hi", principal: "operator" };
    const mine = await sam<{ taskId: string }>("run", { ...first, operationKey: "sam-1" });
    const theirs = await admin<{ taskId: string }>("run", { ...first, operationKey: "admin-1" });
    expect(mine.taskId).not.toBe(theirs.taskId);
    expect(await repositories.tasks.get(mine.taskId)).toMatchObject({ principalId: SAM, chatKind: "home" });
    expect(await repositories.tasks.get(theirs.taskId)).toMatchObject({ principalId: "operator", chatKind: "home" });
    expect(await repositories.tasks.homeOf("default", SAM)).toBe(mine.taskId);
    await waitFor(async () => (await repositories.tasks.get(mine.taskId))?.status === "completed");

    const said = await sam<{ taskId: string }>("reply", { conversationId: `home:${SAM}`, text: "and again", clientMessageId: "sam-2" });
    expect(said.taskId).toBe(mine.taskId);
  });

  it("keeps what its person had from a channel, once they join by an invite", async () => {
    const { bridge, terminal, owner, repositories } = await home();
    await repositories.messagingIdentityBindings.bind({
      connectionId: "telegram-1",
      externalSenderId: "42",
      workspaceId: "default",
      principalId: "ana",
      approvedBy: "operator",
      createdAt: "2026-03-01T00:00:00.000Z",
      displayName: "Ana",
    });
    await owner.handle.runtime.memory.remember({
      actor: { principalId: "ana", workspaceId: "default", caller: "messaging:telegram-1", authority: "operator" },
      scope: { kind: "personal", principalId: "ana" },
      kind: "fact",
      body: "Ana keeps bees",
    });
    expect(await repositories.people.get("default", "ana")).toMatchObject({ name: "Ana", state: "no-sign-in" });
    const invited = await terminal.ask("people", { action: "invite", name: "Ana", role: "member", personId: "ana" });
    const { token } = invited.result as { token: string };
    const device = { label: "Ana's phone", via: "lan" };
    const joined = await bridge.ask("sign-in", { action: "join", token, name: "Anna", password: PASSWORD, keep: true, device });
    const { personId, signInId } = (joined.result as { signIn: IpcCaller }).signIn;
    expect(personId).toBe("ana");
    const ana = async (command: string, payload: Record<string, unknown>) =>
      (await bridge.ask(command, { workspaceId: "default", ...payload }, { personId, signInId })).result;
    expect(JSON.stringify(await ana("memory", { action: "list" }))).toContain("bees");
    const first = await ana("run", { target: "home", approval: "client", prompt: "hi", principal: "operator", operationKey: "ana-1" });
    expect(await repositories.tasks.homeOf("default", "ana")).toBe((first as { taskId: string }).taskId);
    // The channel calls them as they call themself now.
    expect(await repositories.messagingIdentityBindings.get("telegram-1", "42")).toMatchObject({ principalId: "ana", displayName: "Anna" });
  });

  it("is whom an admin allows a sender as with This is me", async () => {
    const { admin, host, bridge, terminal, signIn } = await home();
    const list = { action: "people" };
    expect(await admin("channels", list)).toMatchObject({ me: "operator" });
    expect(await host("channels", list)).toMatchObject({ me: "operator" });
    expect(await terminal.ask("people", { action: "role", personId: SAM, role: "admin" })).toMatchObject({ ok: true });
    const { caller } = await signIn("Sam's laptop", "Sam");
    expect((await bridge.ask("channels", { ...list, workspaceId: "default" }, caller)).result).toEqual({
      people: [],
      me: SAM,
      household: [{ principalId: SAM, name: "Sam" }],
    });
    // Whoever spoke as the main admin would read their chats.
    for (const payload of [{ action: "allow", sender: "42" }, { action: "pair" }])
      expect(
        await bridge.ask("channels", { ...payload, workspaceId: "default", connectionId: "telegram-1", principalId: "operator" }, caller),
      ).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED", i18n: { key: "error.channels.mainAdminOnly" } } });
  });

  it("remembers, reminds and watches for its own person", async () => {
    const { sam, admin, host } = await home();
    const fact = (body: string) => ({ action: "remember", kind: "fact", scope: "personal", body });
    await admin("memory", fact("The main admin likes tea"));
    await sam("memory", fact("Sam likes coffee"));
    const remembered = async (as: typeof sam) => JSON.stringify(await as("memory", { action: "list" }));
    expect(await remembered(sam)).toContain("coffee");
    expect(await remembered(sam)).not.toContain("tea");
    expect(await remembered(admin)).not.toContain("coffee");

    const reminder = (text: string) => ({
      action: "create",
      text,
      when: { kind: "once", at: new Date(Date.now() + 86_400_000).toISOString() },
    });
    await admin("reminders", reminder("Admin's"));
    await sam("reminders", { ...reminder("Sam's"), principalId: "operator" });
    const reminded = async (as: typeof sam) =>
      (await as<{ reminders: { text: string }[] }>("reminders", { action: "list" })).reminders.map((one) => one.text).sort();
    expect([await reminded(sam), await reminded(admin), await reminded(host)]).toEqual([["Sam's"], ["Admin's"], ["Admin's", "Sam's"]]);

    await sam("heartbeat", { action: "set-instructions", revision: 0, text: "Tell me about rain" });
    expect(JSON.stringify(await sam("heartbeat", { action: "get" }))).toContain("rain");
    expect(JSON.stringify(await admin("heartbeat", { action: "get" }))).not.toContain("rain");
    expect(await sam("heartbeat", { action: "history" })).toMatchObject({ history: [{ author: "person:Sam" }] });
  });

  it("writes its own chats' instructions, and has only their folders", async () => {
    const { sam, samCaller, admin, bridge } = await home();
    const chat = { approval: "client", prompt: "hi", principal: "operator" };
    const mine = await sam<{ taskId: string }>("run", { ...chat, operationKey: "sam-1", chatInstructions: "Be brief" });
    const theirs = await admin<{ taskId: string }>("run", { ...chat, operationKey: "admin-1" });
    expect(await sam("chat-context", { action: "history", taskId: mine.taskId })).toMatchObject({
      revisions: [{ text: "Be brief", author: "person:Sam" }],
    });
    expect(await sam("folder", { action: "show", taskId: mine.taskId })).toBeDefined();
    const folder = { action: "show", workspaceId: "default", taskId: theirs.taskId };
    expect(await bridge.ask("folder", folder, samCaller)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("plans for itself: another person's schedule or routine is not found, by name, by id or in a count", async () => {
    const { sam, samCaller, admin, link, host, bridge } = await home();
    const schedule = (name: string) => ({ action: "add", name, prompt: "go", at: "07:00", timezone: "UTC" });
    const theirs = await admin<{ scheduleId: string }>("schedules", schedule("Admin's news"));
    const mine = await sam<{ scheduleId: string; principalId: string }>("schedules", {
      ...schedule("Sam's news"),
      principalId: "operator",
    });
    expect(mine.principalId).toBe(SAM);
    const scheduled = async (as: typeof sam) =>
      names((await as<{ schedules: { name: string }[] }>("schedules", { action: "list" })).schedules);
    expect([await scheduled(sam), await scheduled(admin), await scheduled(link)]).toEqual([
      ["Sam's news"],
      ["Admin's news"],
      ["Admin's news"],
    ]);
    expect(await scheduled(host)).toEqual(["Admin's news", "Sam's news"]);
    const agenda = await sam<{ items: { title: string }[] }>("schedules", { action: "agenda" });
    expect([...new Set(agenda.items.map((item) => item.title))]).toEqual(["Sam's news"]);
    for (const scheduleId of [theirs.scheduleId, "Admin's news"])
      for (const action of ["show", "history", "disable", "remove", "run"])
        expect(await bridge.ask("schedules", { action, workspaceId: "default", scheduleId }, samCaller), action).toMatchObject({
          ok: false,
          error: { code: "NOT_FOUND" },
        });
    expect(await sam("schedules", { action: "update", scheduleId: "Sam's news", prompt: "go on" })).toMatchObject({ prompt: "go on" });

    const routine = (name: string) => ({ action: "create", create: dailyRoutine(name, "fixture-conn") });
    const made = await admin<{ routine: { routineId: string } }>("routines", routine("Admin's digest"));
    await sam("routines", { ...routine("Sam's digest"), principalId: "operator" });
    const listed = async (as: typeof sam) => names((await as<{ routines: { name: string }[] }>("routines", { action: "list" })).routines);
    expect([await listed(sam), await listed(admin)]).toEqual([["Sam's digest"], ["Admin's digest"]]);
    expect(await listed(host)).toEqual(["Admin's digest", "Sam's digest"]);
    const opened = { action: "get", workspaceId: "default", routineId: made.routine.routineId, principalId: "operator" };
    expect(await bridge.ask("routines", opened, samCaller)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

    const counted = async (as: typeof sam) =>
      (await as<{ counts: Record<string, number>; next: { title: string }[] }>("center", { action: "summary" })).counts["schedules"];
    expect([await counted(sam), await counted(admin), await counted(host)]).toEqual([1, 1, 2]);
  });

  it("acts as nobody once the hub is off, and as itself again when it is back on", async () => {
    const { owner, terminal, sam, repositories } = await home();
    const { access, scheduleDependencies } = owner.handle.runtime;
    expect(access.actsIn("default", SAM)).toBe(true);
    const { scheduleId } = await sam<{ scheduleId: string }>("schedules", {
      action: "add",
      name: "Sam's news",
      prompt: "go",
      at: "07:00",
      timezone: "UTC",
    });
    /** Its time comes. */
    const due = async () => {
      if (scheduleDependencies === undefined) throw new Error("no schedules here");
      const now = new Date().toISOString();
      await repositories.schedules.setEnabled({ scheduleId, enabled: true, nextRunAt: new Date(Date.now() - 1_000).toISOString(), now });
      await sweepSchedules(scheduleDependencies);
      return await repositories.schedules.get(scheduleId);
    };
    const running = { action: "run", workspaceId: "default", scheduleId: "Sam's news" };
    expect(await terminal.ask("hub", { action: "off" })).toMatchObject({ ok: true });
    expect(access.actsIn("default", SAM)).toBe(false);
    // Kept, and run for nobody, however often its time comes: it is not given up as one that fails.
    for (let fire = 0; fire < 4; fire += 1)
      expect(await due()).toMatchObject({ enabled: true, consecutiveFailures: 0, lastRunTaskId: null, nextRunAt: expect.any(String) });
    expect((await repositories.schedules.listFires(scheduleId, 10)).map((fire) => fire.reasonCode)).toContain("missed");
    expect(await terminal.ask("schedules", running)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await terminal.ask("hub", { action: "on" })).toMatchObject({ ok: true });
    expect(access.actsIn("default", SAM)).toBe(true);
    const ran = (await due())?.lastRunTaskId ?? "";
    expect(await repositories.tasks.get(ran)).toMatchObject({ principalId: SAM });

    // Off again, with who may act here not read since: asking once more reads it.
    expect(await terminal.ask("hub", { action: "off" })).toMatchObject({ ok: true });
    access.setPeople("default", [SAM]);
    expect(await terminal.ask("hub", { action: "off" })).toMatchObject({ ok: true });
    expect(access.actsIn("default", SAM)).toBe(false);
  });

  it("runs its own Tavi and changes nothing of the household's, which the main admin and a terminal do", async () => {
    const { bridge, samCaller, sam, admin, host } = await home();
    for (const [command, payload] of [
      ["credentials", { action: "list" }],
      ["browse", {}],
      ["search", { action: "list" }],
      ["models", { action: "set-default", connectionId: "fixture-conn", model: "m" }],
      ["workspace-settings", { action: "set", key: "timezone", value: "UTC", expectedRevision: 0 }],
      ["schedules", { action: "add", name: "photos", cron: "0 9 * * *", prompt: "Sort", timezone: "UTC", folder: "/srv" }],
    ] as const)
      expect(await bridge.ask(command, { workspaceId: "default", ...payload }, samCaller), command).toMatchObject({
        ok: false,
        error: { code: "NOT_AUTHORIZED", message: expect.stringContaining("Only an admin") },
      });
    for (const as of [admin, host])
      for (const command of ["credentials", "search"]) expect(await as(command, { action: "list" }), command).toBeDefined();
    await sam("models", { action: "list" });
    // Everybody's data at once: not even from a terminal's link, while others sign in.
    expect(await bridge.ask("reset-instance", { confirm: RESET_INSTANCE_CONFIRMATION })).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED" },
    });
  });

  it("changes a setting for the whole workspace: a new timezone moves everybody's next check", async () => {
    const { sam, admin, repositories } = await home();
    // An hour that opens in six hours in Tokyo, and three and a half later in Kolkata: open now in neither.
    const tokyo = new Date().getUTCHours() + 6;
    const two = (hour: number): string => String(hour % 24).padStart(2, "0");
    const hours = { enabled: true, activeHours: { start: `${two(tokyo + 9)}:00`, end: `${two(tokyo + 9)}:59` } };
    for (const as of [sam, admin]) await as("heartbeat", { action: "set", changes: hours });
    const next = async (principalId: string) => (await repositories.heartbeats.get("default", principalId))?.nextTickAt?.slice(11, 13);
    for (const [timezone, hour] of [
      ["Asia/Tokyo", two(tokyo)],
      ["Asia/Kolkata", two(tokyo + 3)],
    ] as const) {
      const { revision } = await sam<{ revision: number }>("workspace-settings", { action: "get" });
      await admin("workspace-settings", { action: "set", key: "timezone", value: timezone, expectedRevision: revision });
      expect([await next("operator"), await next(SAM)]).toEqual([hour, hour]);
    }
  });
});

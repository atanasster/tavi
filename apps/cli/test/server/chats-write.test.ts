import {
  ATTENDED_TASK_POLICY,
  CHAT_TURNS_MAX,
  CHAT_UNREAD_MAX,
  untrustedLabel,
  type CallAssessment,
  type ChatPermitName,
  type ChatsAnswer,
  type ContentLabel,
  type ModelOutcome,
  type ModelPort,
  type ModelRequest,
} from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { householdOf, SAM, withSam } from "../support/household.js";

/** One chat's agent leaves another a message: whom it may, when it is read, and where it ends. */

const directories = temporaryDirectories({ prefix: "tavi-write-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/**
 * Passes on what it was last told: "route:garden,trip" is sent to garden as "route:trip", and "query:garden,trip" asked of
 * it as "query:trip". Then says what came of it. Asked "slow", it answers once `slow` lets it.
 */
const passesOn = (requests: ModelRequest[], slow: { until?: Promise<void> }): ModelPort => ({
  stream: async (request): Promise<ModelOutcome> => {
    requests.push(request);
    const { attemptId, messages } = request;
    const asked = messages.findLastIndex(({ role, text }) => role === "user" && !text.startsWith("Runtime facts"));
    const said = JSON.stringify(messages[asked]);
    const done = messages.slice(asked + 1).find(({ role }) => role === "tool");
    const [, how, first, rest] = /(route|query):([a-z]+),?([a-z,]*)/u.exec(said) ?? [];
    const base = { status: "completed", attemptId, usage: {} } as const;
    const answer = (text: string): ModelOutcome => ({ ...base, text, toolCalls: [], finishReason: "stop" });
    if (how === "query" && done !== undefined) return answer(`It said: ${JSON.stringify(done)}`);
    if (said.includes("slow?")) await slow.until;
    if (said.includes("how many beans")) return answer("Forty beans.");
    if (done !== undefined || first === undefined) return answer("Noted.");
    const words = (last: string): string => (rest === "" ? last : `${how ?? ""}:${rest ?? ""}`);
    const [name, input] =
      how === "route"
        ? ["chats.send", { to: first, message: words("the beans want water") }]
        : ["chats.ask", { to: first, question: words("how many beans?") }];
    return { ...base, text: "", toolCalls: [{ id: "call-a", name, input }], finishReason: "tool-calls" };
  },
});

async function home() {
  const requests: ModelRequest[] = [];
  const slow: { until?: Promise<void> } = {};
  const household = await householdOf(directories.create(), running, {
    prepare: withSam,
    runtime: { defaultConnectionId: "fixture-conn", scheduleSweepEnabled: false },
    overrides: { modelOverride: passesOn(requests, slow) },
  });
  const { caller } = await household.signIn("Laptop");
  const { runtime } = household.owner.handle;
  const { repositories } = runtime.store.asPort();
  let turns = 0;
  const says = async (prompt: string, taskId?: string, principalId = "operator") => {
    const admitted = await runtime.workflow?.admit({
      context: { workspaceId: "default", principalId, runId: taskId ?? "pending-admission", caller: "test" },
      operationKey: `turn-${String((turns += 1))}`,
      kind: taskId === undefined ? "start" : "reply",
      prompt,
      origin: "web",
      executionPolicy: ATTENDED_TASK_POLICY,
      ...(taskId === undefined ? {} : { taskId }),
    });
    return admitted?.taskId ?? "";
  };
  const ask = async (command: string, payload: Record<string, unknown>) =>
    await household.bridge.ask(command, { workspaceId: "default", ...payload }, caller);
  const named = async (handle: string, principalId = "operator") => {
    const taskId = await says("hello", undefined, principalId);
    await repositories.chatReach.name({ taskId, handle }, runtime.clock.now());
    return taskId;
  };
  return {
    requests,
    slow,
    runtime,
    repositories,
    says,
    ask,
    named,
    of: (taskId: string) => requests.filter(({ runId }) => runId === taskId),
    let: async (from: string, to: string, can: ChatPermitName[]) =>
      await repositories.chatReach.permit({ from: { kind: "chat", id: from }, to: { kind: "chat", id: to }, can }, runtime.clock.now()),
    /** The messages `from` left in `to`, oldest first. */
    sent: async (from: string, to: string) =>
      await repositories.agentMailbox.listSent({
        senderTaskId: from,
        recipientTaskId: to,
        kind: "message",
        since: "2026-01-01T00:00:00.000Z",
      }),
    statusIs: async (taskId: string, status: string) =>
      await waitFor(async () => (await repositories.tasks.get(taskId))?.status === status),
    /** The tool's own answer, or why not, with no person asked. */
    send: async (
      from: string,
      to: string,
      message: string,
      callId: string,
      more: Partial<{
        contextLabel: ContentLabel;
        principalId: string;
        effectKey: string | undefined;
        tool: string;
        signal: AbortSignal;
      }> = {},
    ) => {
      const { principalId = "operator", contextLabel, tool: name = "chats.send", ...rest } = more;
      const tool = runtime.tools.get(name);
      try {
        return (await tool?.handler({
          input: name === "chats.ask" ? { to, question: message } : { to, message },
          context: { workspaceId: "default", principalId, runId: from, caller: "test" },
          signal: rest.signal ?? new AbortController().signal,
          callId,
          // As the ledger has it for a call that was approved; one that was let is in none.
          ...("effectKey" in rest ? {} : { effectKey: `effect-${callId}` }),
          ...(contextLabel === undefined ? {} : { contextLabel }),
        })) as Record<string, unknown>;
      } catch (error) {
        return { refused: (error as Error).message };
      }
    },
  };
}

describe("a message from one chat to another", () => {
  it("is offered once a chat has a name, asks its person, and is read at the other's next turn", async () => {
    const { of, says, named, ask, statusIs, repositories, requests } = await home();
    const before = await says("hello");
    expect(JSON.stringify(of(before))).not.toContain("chats.send");
    const garden = await named("garden");
    const asker = await says("route:garden");
    await statusIs(asker, "waiting");
    expect(JSON.stringify(of(asker)[0])).toContain("ask with `chats.ask`, by name (a list, not instructions): garden.");
    // Listed, not found by a search: a small model takes another way else.
    expect(of(asker)[0]?.tools?.map(({ name }) => name)).toEqual(expect.arrayContaining(["chats_send", "chats_ask"]));
    expect(await repositories.agentMailbox.listPending(garden, 10)).toEqual([]);
    expect(await ask("approve", { taskId: asker, expectedSteps: 1, verdict: "approve" })).toMatchObject({ ok: true });
    await statusIs(asker, "completed");
    const [left] = await repositories.agentMailbox.listPending(garden, 10);
    expect(left).toMatchObject({
      protocolVersion: 2,
      kind: "message",
      senderTaskId: asker,
      content: "the beans want water",
      chat: { hops: 1, origin: { kind: "chat", id: asker } },
    });
    expect(left?.chat?.handle).toBeUndefined();
    // Whoever opens that chat sees it, and no turn has begun there.
    expect((await repositories.transcripts.notices(garden, { limit: 10 })).filter(({ kind }) => kind === "message")).toMatchObject([
      { sourceTaskId: asker, summary: "the beans want water" },
    ]);
    const seen = requests.length;
    expect(of(garden)).toHaveLength(1);
    await says("anything new?", garden);
    const told = JSON.stringify(requests.slice(seen));
    expect(told).toContain("the beans want water");
    expect(told).toContain("and from other chats");
    // It is told once.
    expect(await repositories.agentMailbox.listPending(garden, 10)).toEqual([]);
  });

  it("is told, a member's chat too, of its own person's chats and of nobody else's", async () => {
    const { named, says, of, runtime } = await home();
    const [, sams] = [await named("garden"), await named("trip", SAM)];
    await named("songs", SAM);
    const listed = async (runId: string, principalId: string) =>
      await runtime.tools.get("reach.list")?.handler({
        input: {},
        context: { workspaceId: "default", principalId, runId, caller: "test" },
        signal: new AbortController().signal,
        callId: "list",
      });
    expect(await listed(sams, SAM)).toMatchObject({ devices: [], chats: [{ chat: "songs", let: [] }] });
    await says("hello", sams, SAM);
    const search = of(sams)
      .at(-1)
      ?.tools?.find(({ name }) => name === "tools_search")?.description;
    expect(search).toContain("reach.list: all that this chat can reach");
    expect(search).not.toContain("devices.");
    const denied = (await runtime.toolRulesInForce("default", SAM)).filter(({ decision }) => decision === "deny");
    expect(denied.map(({ toolPattern }) => toolPattern)).not.toContain("reach.*");
  });

  it("asks no more where its person always allows it, in that chat and to that chat alone", async () => {
    const { says, named, ask, statusIs, repositories } = await home();
    const [garden] = [await named("garden"), await named("trip")];
    const asker = await says("route:garden");
    await statusIs(asker, "waiting");
    expect(await ask("approve", { taskId: asker, expectedSteps: 1, verdict: "approve", scope: "always" })).toMatchObject({ ok: true });
    await statusIs(asker, "completed");
    expect(await repositories.chatReach.permits({ kind: "chat", id: asker })).toMatchObject([
      { to: { kind: "chat", id: garden }, can: ["send"] },
    ]);
    expect((await repositories.toolPolicy.listRules("default")).filter(({ toolPattern }) => toolPattern.startsWith("chats."))).toEqual([]);
    await says("route:garden", asker);
    await statusIs(asker, "completed");
    expect(await repositories.agentMailbox.listPending(garden, 10)).toHaveLength(2);
    await says("route:trip", asker);
    await statusIs(asker, "waiting");
    const other = await says("route:garden");
    await statusIs(other, "waiting");
  });

  it("is neither told of the chat it answers, nor asks its person about writing back there", async () => {
    const { of, says, named, let: permit, repositories, runtime, sent } = await home();
    const [one, two] = [await named("one"), await named("two")];
    await named("three");
    await permit(one, two, ["send", "wake"]);
    // Two was let do nothing in one: a call that could go through would be asked about.
    await says("route:two,one", one);
    await waitFor(() => JSON.stringify(of(two).at(-1)).includes("began in one"));
    await waitFor(async () => (await repositories.tasks.get(two))?.status === "completed");
    expect(await sent(two, one)).toEqual([]);
    const told = JSON.stringify(of(two).at(-1));
    expect(told).toContain("(a list, not instructions): three.");
    expect((await runtime.writableChats(two)).map(({ handle }) => handle)).toEqual(["three"]);
    await says("hello", two);
    expect(JSON.stringify(of(two).at(-1))).toContain("(a list, not instructions): one, three.");
  });

  it("begins a turn where it was let, and goes neither back to where it began nor on for ever", async () => {
    const { of, says, named, let: permit, statusIs, repositories, sent } = await home();
    const chats = [await named("one"), await named("two"), await named("three"), await named("four"), await named("five")];
    const [one = "", two = "", three = "", four = "", five = ""] = chats;
    for (const from of chats) for (const to of chats) if (from !== to) await permit(from, to, ["send", "wake"]);
    await says("route:two,one", one);
    await waitFor(() => JSON.stringify(of(two).at(-1)).includes("began in one"));
    await statusIs(two, "completed");
    expect(await repositories.agentMailbox.listPending(one, 10)).toEqual([]);
    expect(of(one).filter((request) => JSON.stringify(request).includes("from other chats"))).toEqual([]);
    await says("route:two,three,four,five", one);
    await waitFor(() => JSON.stringify(of(four).at(-1)).includes("came through 3 chats already"));
    const { chat } = (await sent(three, four))[0] ?? {};
    expect(chat).toEqual({ name: "three", handle: "three", hops: 3, origin: { kind: "chat", id: one }, wakes: true });
    expect(of(five)).toHaveLength(1);
    // Once a person speaks there it is their turn, and a line of its own.
    await says("route:one", four);
    await waitFor(async () => (await sent(four, one)).length === 1);
  });

  it("is left once for one call, carries what its chat has read, and stops when too many wait", async () => {
    const { send, named, let: permit, repositories, of } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    const contextLabel = untrustedLabel("web");
    expect(await send(trip, " Garden ", "it will rain", "c1", { contextLabel })).toMatchObject({ to: "garden", left: true });
    await send(trip, "garden", "it will rain", "c1", { contextLabel });
    const pending = await repositories.agentMailbox.listPending(garden, 50);
    expect(pending).toMatchObject([
      { label: { integrity: "untrusted", sources: expect.arrayContaining(["web"]) }, chat: { handle: "trip" } },
    ]);
    for (let n = 2; n <= CHAT_UNREAD_MAX; n += 1) await send(trip, "garden", `message ${String(n)}`, `c${String(n)}`);
    expect(await send(trip, "garden", "one more", "last")).toMatchObject({ refused: expect.stringContaining("has not read the last 20") });
    // A chat that may begin turns begins so many, and then leaves its messages.
    const busy = await named("busy");
    await permit(busy, trip, ["send", "wake"]);
    const when: unknown[] = [];
    for (let n = 0; n <= CHAT_TURNS_MAX; n += 1) when.push((await send(busy, "trip", `turn ${String(n)}`, `t${String(n)}`))["readWhen"]);
    expect(when.filter((said) => said === "that chat begins a turn to read it")).toHaveLength(CHAT_TURNS_MAX);
    expect(when.at(-1)).toBe("that chat next takes a turn");
    await waitFor(() => of(trip).length > 1);
  });

  it("reaches no chat but its person's own and those they are in, and says of no other that it is there", async () => {
    const { send, named, says, repositories, let: permit, ask } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    await named("allotment", SAM);
    const absent = await send(trip, "nowhere", "hello", "a");
    const theirs = await send(trip, "allotment", "hello", "b");
    expect(JSON.stringify(theirs).replace("allotment", "nowhere")).toBe(JSON.stringify(absent));
    expect(await send(trip, "trip", "hello", "c")).toHaveProperty("refused");
    // Shared with Sam, it is theirs to write to as well, and what comes from there is another person's words.
    await repositories.tasks.addMember({ taskId: garden, principalId: SAM, addedBy: "operator", addedAt: "2026-05-01T10:00:00.000Z" });
    const sams = await says("hello", undefined, SAM);
    expect(await send(sams, "garden", "from Sam", "d", { principalId: SAM })).toMatchObject({ left: true });
    const [left] = await repositories.agentMailbox.listPending(garden, 10);
    expect(left).toMatchObject({ content: "from Sam", label: { integrity: "untrusted" } });
    // Those in it are told no title and no id of a chat they are not in.
    expect(left?.chat).toEqual({ hops: 1, origin: { kind: "chat", id: sams } });
    const shown = (await repositories.transcripts.notices(garden, { limit: 10 })).filter(({ kind }) => kind === "message");
    expect(shown).toMatchObject([{ title: "A message from another chat" }]);
    expect(shown[0]?.sourceTaskId).toBeUndefined();
    // A chat others are in writes to none, whatever was let; and one is asked about each message to it.
    await permit(garden, trip, ["send"]);
    expect(await send(garden, "trip", "hello", "e")).toHaveProperty("refused");
    await permit(trip, garden, ["send", "wake"]);
    expect(await send(trip, "garden", "hello", "f", { effectKey: undefined })).toHaveProperty("refused");
    expect(await send(trip, "garden", "hello", "g")).toMatchObject({ readWhen: "that chat next takes a turn" });
    const { permits } = (await ask("chats", { action: "list" })).result as ChatsAnswer;
    expect(permits.map(({ inForce }) => inForce)).toEqual([false, false]);
  });

  it("goes by what was let when it is written, not when it was judged", async () => {
    const { send, named, let: permit, runtime, repositories, says } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    const unasked = { effectKey: undefined };
    await permit(trip, garden, ["send"]);
    expect(await send(trip, "garden", "one", "a", unasked)).toMatchObject({ left: true });
    await permit(trip, garden, []);
    for (const callId of ["b", "c"])
      expect(await send(trip, "garden", "two", callId, unasked)).toMatchObject({
        refused: expect.stringContaining("call it again to ask"),
      });
    // Approved for a chat that nobody else was in, it is not written to one that somebody has been let into since.
    const tool = runtime.tools.get("chats.send");
    const context = { workspaceId: "default", principalId: "operator", runId: trip, caller: "test" };
    const input = { to: "garden", message: "private" };
    const judged = tool?.assess?.(input, context) as CallAssessment;
    expect(judged).toMatchObject({ effect: "external" });
    await repositories.tasks.addMember({ taskId: garden, principalId: SAM, addedBy: "operator", addedAt: "2026-05-01T10:00:00.000Z" });
    const { bindingHash: expectedBindingHash = "" } = judged;
    const signal = new AbortController().signal;
    await expect(tool?.handler({ input, context, signal, callId: "d", effectKey: "e-d", expectedBindingHash })).rejects.toMatchObject({
      code: "CONFLICT",
      details: { refused: true },
    });
    await says("hello", trip);
    expect(tool?.assess?.(input, context)).toMatchObject({ effect: "external", onceOnly: true, sink: "reply", groupDestination: true });
  });

  it("is a message for each chat and each text, where a model gives its calls one id", async () => {
    const { send, named, sent } = await home();
    const [garden, trip, busy] = [await named("garden"), await named("trip"), await named("busy")];
    for (const [to, text] of [
      ["garden", "one"],
      ["trip", "one"],
      ["trip", "two"],
      ["trip", "two"],
    ] as const)
      await send(busy, to, text, "call_0");
    expect([(await sent(busy, garden)).length, (await sent(busy, trip)).length]).toEqual([1, 2]);
  });

  it("begins no more turns than it may when many are sent at once, and leaves the chat free to be shared", async () => {
    const { send, named, let: permit, sent, repositories } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    await permit(trip, garden, ["send", "wake"]);
    await Promise.all(Array.from({ length: 10 }, (_, n) => send(trip, "garden", `at once ${String(n)}`, `c${String(n)}`)));
    expect((await sent(trip, garden)).filter(({ chat }) => chat?.wakes === true)).toHaveLength(CHAT_TURNS_MAX);
    const attic = await named("attic");
    await send(trip, "attic", "for later", "z");
    expect(await repositories.tasks.share({ taskId: attic, by: "operator", with: [SAM], now: "2026-05-01T10:00:00.000Z" })).toBe("shared");
  });

  it("is what its own person let begin the turn, whoever else wrote there before", async () => {
    const { send, named, let: permit, says, repositories, of } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    await permit(trip, garden, ["send", "wake"]);
    await repositories.agentMailbox.insertEnvelope({
      messageId: "earlier",
      protocolVersion: 2,
      workspaceId: "default",
      senderAgentId: "sams",
      senderTaskId: await says("hello", undefined, SAM),
      recipientAgentId: garden,
      recipientTaskId: garden,
      kind: "message",
      createdAt: "2026-01-02T00:00:00.000Z",
      deliveryState: "pending",
      retentionState: "active",
      content: "an old word of Sam's",
      chat: { hops: 1, origin: { kind: "chat", id: "sams" } },
    });
    await send(trip, "garden", "now", "a");
    await waitFor(() => of(garden).length === 2);
    await waitFor(async () => (await repositories.tasks.latestAdmission(garden))?.result !== null);
    expect((await repositories.tasks.latestAdmission(garden))?.askedBy).toBe("operator");
  });

  it("is known for the answer to a message when its turn waited for a card in between", async () => {
    const { named, let: permit, statusIs, ask, sent, says } = await home();
    const [one, two, three] = [await named("one"), await named("two"), await named("three")];
    await permit(one, two, ["send", "wake"]);
    await says("route:two,three", one);
    await statusIs(two, "waiting");
    expect(await ask("approve", { taskId: two, expectedSteps: 2, verdict: "approve" })).toMatchObject({ ok: true });
    await waitFor(async () => (await sent(two, three)).length === 1);
    expect((await sent(two, three))[0]?.chat).toMatchObject({ hops: 2, origin: { kind: "chat", id: one } });
  });
});

describe("a question from one chat to another", () => {
  it("is answered in one call, by a turn that is begun for it alone", async () => {
    const { of, says, named, ask, statusIs, let: permit, repositories, send } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    // What waits there for its next turn is not read with the question.
    await send(trip, "garden", "for later", "z");
    const asker = await says("query:garden");
    await statusIs(asker, "waiting");
    expect(await ask("approve", { taskId: asker, expectedSteps: 1, verdict: "approve" })).toMatchObject({ ok: true });
    await statusIs(asker, "completed");
    expect((await repositories.tasks.get(asker))?.finalText).toContain("Forty beans.");
    expect(of(garden)).toHaveLength(2);
    const asked = JSON.stringify(of(garden)[1]);
    expect(asked).toContain("goes back to that chat as the answer");
    expect(asked).not.toContain("for later");
    expect((await repositories.agentMailbox.listPending(garden, 10)).map(({ content }) => content)).toEqual(["for later"]);
    expect(await repositories.agentMailbox.listAsks(garden)).toEqual([]);
    const notices = (await repositories.transcripts.notices(garden, { limit: 10 })).filter(({ kind }) => kind === "message");
    expect(notices.map(({ title }) => title)).toContain("A question from another chat");
    // Let ask, it asks nobody.
    await permit(trip, garden, ["ask"]);
    await says("query:garden", trip);
    expect((await repositories.tasks.get(trip))?.finalText).toContain("Forty beans.");
    // What was read since is not read again, and nothing more was begun.
    expect(of(garden)).toHaveLength(3);
    expect(await repositories.agentMailbox.listPending(trip, 10)).toEqual([]);
  });

  it("goes through no chat twice, and no two chats wait for each other", async () => {
    const { named, says, let: permit, repositories, slow, of } = await home();
    const [one, two, three] = [await named("one"), await named("two"), await named("three")];
    await permit(one, two, ["ask"]);
    await permit(two, one, ["ask"]);
    await permit(two, three, ["ask"]);
    await permit(three, one, ["ask"]);
    await says("query:two,one", one);
    expect((await repositories.tasks.get(one))?.finalText).toContain("began in one");
    await says("query:two,three,one", one);
    expect((await repositories.tasks.get(one))?.finalText).toContain("began in one");
    // Its own person asks two something while one waits for it.
    let go = (): void => undefined;
    slow.until = new Promise((resolve) => (go = resolve));
    const seen = of(two).length;
    const busy = says("slow? query:one", two);
    await waitFor(() => of(two).length > seen);
    const waiting = says("query:two", one);
    await waitFor(async () => (await repositories.agentMailbox.listAsks(two)).length === 1);
    go();
    await busy;
    expect((await repositories.tasks.get(two))?.finalText).toContain("waits for an answer from this one");
    await waiting;
    expect((await repositories.tasks.get(one))?.finalText).toContain("Forty beans.");
  });

  it("does not go over a card that the other chat's turn stopped for while it was asked", async () => {
    const { named, says, ask, let: permit, repositories, runtime, slow, of, statusIs } = await home();
    const [one, two] = [await named("one"), await named("two"), await named("three")];
    await permit(one, two, ["ask"]);
    let go = (): void => undefined;
    slow.until = new Promise((resolve) => (go = resolve));
    const busy = says("slow? route:three", two);
    await waitFor(() => of(two).length > 1);
    const waiting = says("query:two", one);
    await waitFor(async () => (await repositories.agentMailbox.listAsks(two)).length === 1);
    // One that got into the queue before the card was there does not go over it either.
    const context = { workspaceId: "default", principalId: "operator", runId: two, caller: "agent" };
    const queued = runtime.workflow?.admit({ context, operationKey: "wake-1", kind: "reply", taskId: two });
    const refused = expect(queued).rejects.toMatchObject({ code: "CONFLICT" });
    go();
    await busy;
    await refused;
    await statusIs(two, "waiting");
    expect(await ask("approve", { taskId: two, expectedSteps: 2, verdict: "approve" })).toMatchObject({ ok: true });
    await waiting;
    expect((await repositories.tasks.get(one))?.finalText).toContain("Forty beans.");
  });

  it("is shown nowhere when it was refused, and not asked by a call that was stopped", async () => {
    const { named, let: permit, send, repositories } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    await permit(trip, garden, ["ask"]);
    const stopped = new AbortController();
    stopped.abort();
    expect(await send(trip, "garden", "how many beans?", "s", { tool: "chats.ask", signal: stopped.signal })).toMatchObject({
      refused: expect.stringContaining("cancelled"),
    });
    await repositories.tasks.updateStatus(garden, "stopped", "");
    expect(await send(trip, "garden", "how many beans?", "q", { tool: "chats.ask" })).toMatchObject({
      refused: expect.stringContaining("stopped"),
    });
    const notices = await repositories.transcripts.notices(garden, { limit: 10 });
    expect(notices.filter(({ kind }) => kind === "message")).toEqual([]);
    expect(await repositories.agentMailbox.listAsks(garden)).toEqual([]);
  });

  it("taints whoever reads the answer of a chat that was tainted", async () => {
    const { named, says, let: permit, repositories, runtime, send } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    const labelOf = async (taskId: string) => {
      const threadId = (await repositories.tasks.get(taskId))?.threadId ?? "";
      return (await runtime.workflow?.checkpoints.contextLabel?.(threadId))?.integrity;
    };
    await permit(trip, garden, ["ask"]);
    await says("query:garden", trip);
    expect(await labelOf(trip)).toBe("trusted");
    await send(await named("web"), "garden", "read on a page", "w", { contextLabel: untrustedLabel("web") });
    await says("anything new?", garden);
    expect([await labelOf(garden), await labelOf(trip)]).toEqual(["untrusted", "trusted"]);
    await says("query:garden", trip);
    expect(await labelOf(trip)).toBe("untrusted");
  });

  it("is held to as many turns as messages are, and to what fits", async () => {
    const { named, let: permit, send, repositories } = await home();
    const [garden, trip] = [await named("garden"), await named("trip")];
    await permit(trip, garden, ["send", "wake", "ask"]);
    for (let n = 0; n < CHAT_TURNS_MAX; n += 1) await send(trip, "garden", `message ${String(n)}`, `c${String(n)}`);
    expect(await send(trip, "garden", "how many beans?", "q", { tool: "chats.ask" })).toMatchObject({
      refused: expect.stringContaining("asked and told enough"),
    });
    expect(await send(trip, "garden", "ш".repeat(1_500), "r", { tool: "chats.ask" })).toMatchObject({
      refused: expect.stringContaining("chats.send first"),
    });
    expect(await repositories.agentMailbox.listAsks(garden)).toEqual([]);
  });
});

import type { ChatEnd, ChatPermitName, ModelOutcome, ModelPort, ModelRequest } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";

import { homeWith, programOf } from "./device-calls.js";

/**
 * Passes on what it was last told: "route:garden,trip" is sent to garden as "route:trip", and "query:garden,trip" asked of
 * it as "query:trip". Then says what came of it. Asked "slow", it answers once `slow` lets it.
 */
export const passesOn = (
  requests: ModelRequest[],
  slow: { readonly until?: Promise<void>; readonly beans?: Promise<void> | undefined } = {},
): ModelPort => ({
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
    if (said.includes("how many beans")) {
      await slow.beans;
      return answer("Forty beans.");
    }
    if (done !== undefined || first === undefined) return answer("Noted.");
    const words = (last: string): string => (rest === "" ? last : `${how ?? ""}:${rest ?? ""}`);
    const [name, input] =
      how === "route"
        ? ["chats.send", { to: first, message: words("the beans want water") }]
        : ["chats.ask", { to: first, question: words("how many beans?") }];
    return { ...base, text: "", toolCalls: [{ id: "call-a", name, input }], finishReason: "tool-calls" };
  },
});

/** Devices that say what they answer. */
export const SPEAKER = {
  manifest: 1,
  device: { model: "speaker" },
  style: { channel: "speech" },
  capabilities: { speaks: { rateHz: 16_000, duplex: "half" } },
};
export const deviceEnd = (id: string): ChatEnd => ({ kind: "device", id });

/** A home whose main admin has a kitchen speaker and one in the hall of their own, whose chats pass on what they are told, and count beans once `until` lets them. */
export async function homeOfTwo(until?: Promise<void>) {
  const made = await homeWith(
    "kitchen",
    "Kitchen",
    SPEAKER,
    () => ({}),
    (requests) => passesOn(requests, { beans: until }),
    undefined,
    "operator",
  );
  await made.adds("hall", "Hall", SPEAKER);
  const { directory, repositories, runtime, requests } = made;
  const programs = { kitchen: await programOf(directory, "kitchen"), hall: await programOf(directory, "hall") };
  // Each says what it is asked to say, at once and to its end.
  for (const { client } of Object.values(programs))
    client.onEvent(({ event }) => {
      const { kind, id } = event as { readonly kind: string; readonly id?: string };
      if (kind !== "device.say") return;
      void client.request("device", { action: "result", id, outcome: "done" } as never, `done-${String(id)}`);
    });
  let said = 0;
  const says = async (to: "kitchen" | "hall", text: string): Promise<string> => {
    const utteranceId = `u${String((said += 1))}`;
    const { result } = await programs[to].client.request("device", { action: "utterance", text, utteranceId } as never, utteranceId);
    return (result as { readonly taskId: string }).taskId;
  };
  return {
    ...made,
    programs,
    says,
    /** The program of another device. */
    joins: async (id: string) => await programOf(directory, id),
    /** What the chat `from` left in the chat `to`. */
    sentTo: async (to: string, from: string) =>
      await repositories.agentMailbox.listSent({
        senderTaskId: from,
        recipientTaskId: to,
        kind: "message",
        since: "2026-01-01T00:00:00.000Z",
      }),
    /** Says it to the device, and waits until that turn is over. */
    tells: async (to: "kitchen" | "hall", text: string): Promise<string> => {
      const taskId = await says(to, text);
      await waitFor(async () => ((await repositories.tasks.latestAdmission(taskId))?.result ?? null) !== null);
      return taskId;
    },
    lets: async (from: ChatEnd, to: ChatEnd, can: ChatPermitName[]) =>
      await repositories.chatReach.permit({ from, to, can }, runtime.clock.now()),
    toolsOf: (taskId: string) => toolsOf(requests, taskId),
  };
}
const toolsOf = (requests: readonly ModelRequest[], taskId: string): readonly string[] =>
  requests.findLast(({ runId }) => runId === taskId)?.tools.map(({ name }) => name) ?? [];

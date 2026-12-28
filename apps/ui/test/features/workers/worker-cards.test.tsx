// @vitest-environment jsdom
import { act } from "react";
import type { AgentTreeNode, AgentTreeResult } from "@tavi/contracts";
import { afterEach, expect, it, vi } from "vitest";

import { AGENT_TREE_FALLBACK_POLL_MS, orderedTree, useAgentTree, workersByTurn } from "../../../src/features/workers/use-agent-tree.js";
import { WorkerCards } from "../../../src/features/workers/WorkerCards.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, click, mount, rerender, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = "2026-09-20T00:00:00.000Z";
const node = (taskId: string, status = "completed", parentTaskId = "root", more: Partial<AgentTreeNode> = {}): AgentTreeNode => ({
  taskId,
  parentTaskId,
  status,
  depth: parentTaskId === "root" ? 1 : 2,
  createdAt: at,
  updatedAt: at,
  ...more,
});
const result = (nodes: AgentTreeNode[], more: Partial<AgentTreeResult> = {}): AgentTreeResult => ({
  workspaceId: "default",
  taskId: "root",
  nodes: [{ ...node("root", "running"), depth: 0 }, ...nodes],
  ancestors: [],
  truncated: false,
  ancestryUnknown: false,
  ...more,
});

it("groups each parent's subtree, and keeps a row with a cycle once", () => {
  const nodes = [node("a"), node("b"), node("a1", "running", "a"), node("loop", "running", "loop")];
  expect(orderedTree(nodes).map((one) => one.taskId)).toEqual(["a", "a1", "b", "loop"]);
});

it("places a worker under the last turn that began before it, and the workers under it with it", () => {
  const nodes = [
    { ...node("root", "running"), depth: 0 },
    node("early", "completed", "root", { createdAt: "2026-09-20T00:00:30.000Z" }),
    node("late", "running", "root", { createdAt: "2026-09-20T00:05:10.000Z" }),
    // Started under `early`, long after the second turn began: it stays with `early`.
    node("early-child", "running", "early", { createdAt: "2026-09-20T00:06:00.000Z" }),
  ];
  const turns = [
    { id: "one", startedAt: "2026-09-20T00:00:00.000Z" },
    { id: "two", startedAt: "2026-09-20T00:05:00.000Z" },
  ];
  const placed = workersByTurn(nodes, "root", turns);
  expect(placed.get("one")?.map((one) => one.taskId)).toEqual(["early", "early-child"]);
  expect(placed.get("two")?.map((one) => one.taskId)).toEqual(["late"]);
});

it("keeps a worker older than every turn on the page under the earliest, however many turns follow", () => {
  // Its own turn is not loaded: it must not move to each new last turn.
  const nodes = [{ ...node("root"), depth: 0 }, node("old", "completed", "root", { createdAt: "2026-09-19T00:00:00.000Z" })];
  const turns = [
    { id: "one", startedAt: "2026-09-20T00:00:00.000Z" },
    { id: "two", startedAt: "2026-09-20T00:05:00.000Z" },
  ];
  expect([...workersByTurn(nodes, "root", turns).keys()]).toEqual(["one"]);
  expect([...workersByTurn(nodes, "root", [...turns, { id: "three", startedAt: "2026-09-20T00:09:00.000Z" }]).keys()]).toEqual(["one"]);
});

it("leaves no worker out when no turn's start is known", () => {
  const placed = workersByTurn([{ ...node("root"), depth: 0 }, node("a"), node("b")], "root", [{ id: "one" }, { id: "two" }]);
  expect(placed.get("two")?.map((one) => one.taskId)).toEqual(["a", "b"]);
  expect(placed.has("one")).toBe(false);
  expect(workersByTurn([node("a")], "root", []).size).toBe(0);
});

const cards = (
  client: SettingsClient,
  nodes: readonly AgentTreeNode[],
  handlers: { open?: (node: AgentTreeNode) => void; changed?: () => void } = {},
) => (
  <InWorkspace timeZone="UTC" workspaceId="default" client={client}>
    <WorkerCards
      nodes={nodes}
      baseDepth={0}
      onOpenWorker={handlers.open ?? (() => undefined)}
      onChanged={handlers.changed ?? (() => undefined)}
      truncated
    />
  </InWorkspace>
);

it("shows what a running worker does and an ended one's answer, and draws nothing for none", async () => {
  const none = await mount(cards({ request: async () => ({ ok: true }) }, []));
  expect(none.querySelector(".worker-cards")).toBeNull();
  unmountAll();
  const page = await mount(
    cards({ request: async () => ({ ok: true }) }, [
      node("busy", "running", "root", { agentDefinitionId: "researcher", activity: { kind: "tool", text: "web_search" } }),
      node("done", "completed", "root", { finalText: "Three flights found." }),
      node("under", "running", "busy"),
    ]),
  );
  const [busy, done, under] = [...page.querySelectorAll<HTMLElement>(".worker-card")];
  expect(busy?.textContent).toContain("researcher");
  expect(busy?.textContent).toContain("Using web_search");
  expect(busy?.classList.contains("worker-card-going")).toBe(true);
  expect(done?.textContent).toContain("Three flights found.");
  expect(button(done as HTMLElement, "Stop (done)")).toBeUndefined();
  // An agent's own agent is set in under it.
  expect(under?.style.marginInlineStart).toBe("1em");
  expect(page.textContent).toContain("Only the first 200 agents are shown.");
});

it("numbers two workers of one agent, and shows a crowded turn's ended workers in one line each", async () => {
  const twins = await mount(
    cards({ request: async () => ({ ok: true }) }, [
      node("t1", "running", "root", { agentDefinitionId: "researcher" }),
      node("t2", "running", "root", { agentDefinitionId: "researcher" }),
    ]),
  );
  expect([...twins.querySelectorAll(".worker-card-name")].map((name) => name.textContent)).toEqual(["researcher 1", "researcher 2"]);
  expect(button(twins, "Stop (researcher 2)")).toBeDefined();
  unmountAll();
  const many = await mount(
    cards(
      { request: async () => ({ ok: true }) },
      ["a", "b", "c", "d", "e"].map((id) => node(id, "completed", "root", { finalText: `answer ${id}` })),
    ),
  );
  expect(many.querySelectorAll(".worker-card")).toHaveLength(5);
  expect(many.textContent).not.toContain("answer a");
  expect(button(many, "See what it did (a)")).toBeDefined();
});

it("stops a worker through the owner, reads the tree again, and says a refusal", async () => {
  const request = vi.fn(async (_command: string, _payload?: unknown) => ({ ok: true }) as { ok: boolean; error?: { message: string } });
  const changed = vi.fn();
  const opened: string[] = [];
  const page = await mount(
    cards({ request: request as never }, [node("child", "running")], { open: (one) => opened.push(one.taskId), changed }),
  );
  await click(button(page, "See what it did (child)"));
  expect(opened).toEqual(["child"]);
  await click(button(page, "Stop (child)"));
  expect(request).toHaveBeenCalledWith("cancel", { taskId: "child", reason: "Stopped from the chat" });
  expect(changed).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce({ ok: false, error: { message: "not yours to stop" } });
  await click(button(page, "Stop (child)"));
  expect(page.textContent).toContain("not yours to stop");
  expect(changed).toHaveBeenCalledTimes(1);
});

/** The hook's tree, written out. */
function Tree({ watch }: { readonly watch?: number | undefined }) {
  const { tree, error } = useAgentTree("root", "1", watch);
  return <p>{error ?? (tree === undefined ? "none" : tree.nodes.map((one) => one.taskId).join(","))}</p>;
}
const hook = (client: SettingsClient, watch?: number) => (
  <InWorkspace timeZone="UTC" workspaceId="default" client={client}>
    <Tree watch={watch} />
  </InWorkspace>
);

it("reads a chat with no workers once, and one with workers again on the slow poll while the page shows", async () => {
  vi.useFakeTimers();
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const alone = vi.fn(async () => ({ ok: true, result: result([]) }));
  await mount(hook({ request: alone }));
  await act(async () => vi.advanceTimersByTime(AGENT_TREE_FALLBACK_POLL_MS * 2));
  expect(alone).toHaveBeenCalledTimes(1);
  unmountAll();
  const request = vi.fn(async () => ({ ok: true, result: result([node("child", "running")]) }));
  const page = await mount(hook({ request }));
  expect(page.textContent).toBe("root,child");
  // Opening reads once: finding workers starts the slow poll, not a second read.
  expect(request).toHaveBeenCalledTimes(1);
  const before = request.mock.calls.length;
  hidden = true;
  await act(async () => vi.advanceTimersByTime(AGENT_TREE_FALLBACK_POLL_MS));
  expect(request).toHaveBeenCalledTimes(before);
  hidden = false;
  await act(async () => vi.advanceTimersByTime(AGENT_TREE_FALLBACK_POLL_MS));
  expect(request).toHaveBeenCalledTimes(before + 1);
  unmountAll();
  await act(async () => vi.advanceTimersByTime(AGENT_TREE_FALLBACK_POLL_MS));
  expect(request).toHaveBeenCalledTimes(before + 1);
});

it("draws nothing from another workspace's answer", async () => {
  const request = vi.fn(async () => ({ ok: true, result: { ...result([node("child", "running")]), workspaceId: "other" } }));
  const page = await mount(hook({ request }));
  // The read is refused in words; none of the other workspace's tasks is drawn.
  expect(page.textContent).not.toContain("child");
  expect(page.textContent).not.toBe("none");
});

it("follows the change feed while a worker is going, and not once they have all ended", async () => {
  vi.useFakeTimers();
  let status = "running";
  const request = vi.fn(async () => ({ ok: true, result: result([node("child", status)]) }));
  // One client throughout: a new one is a new owner to read.
  const client = { request };
  await mount(hook(client, 1));
  expect(request).toHaveBeenCalledTimes(1);
  // The feed moves: a second's moves are gathered into one read.
  status = "completed";
  await rerender(hook(client, 2));
  await rerender(hook(client, 3));
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(request).toHaveBeenCalledTimes(2);
  // Every worker has ended: the workspace's other moves read nothing, and no slow poll runs.
  await rerender(hook(client, 4));
  await act(async () => vi.advanceTimersByTime(AGENT_TREE_FALLBACK_POLL_MS * 2));
  expect(request).toHaveBeenCalledTimes(2);
});

it("says a read that failed, with no tree held", async () => {
  const page = await mount(
    hook({ request: async () => ({ ok: false, error: { code: "UNAVAILABLE", message: "owner is busy" } }) as never }),
  );
  expect(page.textContent).toContain("owner is busy");
});

// @vitest-environment jsdom
import type { AgentTreeNode, TranscriptEntry } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { WorkerCards } from "../../../src/features/workers/WorkerCards.js";
import { WorkerTranscript } from "../../../src/features/workers/WorkerView.js";
import { mount, settle } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";
import { inBulgarian } from "../../support/bulgarian.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A turn's worker cards and a worker's view-only transcript in Bulgarian. */

inBulgarian();

const at = "2026-09-20T00:00:00.000Z";
const node = (taskId: string, status = "completed"): AgentTreeNode => ({
  taskId,
  parentTaskId: "root",
  status,
  depth: 1,
  createdAt: at,
  updatedAt: at,
});
const cards = (nodes: readonly AgentTreeNode[]) => (
  <InWorkspace timeZone="UTC" workspaceId="default" client={{ request: async () => ({ ok: true, result: {} }) as never }}>
    <WorkerCards nodes={nodes} baseDepth={0} onOpenWorker={() => undefined} onChanged={() => undefined} />
  </InWorkspace>
);
const saved: TranscriptEntry = {
  taskId: "w1",
  seq: 1,
  turn: {
    admissionKind: "start",
    prompt: "Find flights",
    items: [{ kind: "text", text: "Found two." }],
    outcome: { status: "completed", finalText: "Found two." },
  },
  createdAt: "2026-10-04T00:00:00.000Z",
};

describe("workers in Bulgarian", () => {
  it("labels the cards and offers to stop a running agent", async () => {
    const page = await mount(cards([node("child", "running")]));
    await settle();
    const labels = [...page.querySelectorAll("[aria-label]")].map((element) => element.getAttribute("aria-label"));
    expect(labels).toContain("помощници, на които този ход възложи работа");
    expect(page.textContent).toContain("Спри (child)");
    expect(page.textContent).toContain("Виж какво направи");
    for (const word of ["Stop", "See what it did", "agents this turn"]) expect(page.textContent).not.toContain(word);
  });

  it("names a worker's state and what it waits on, not the owner's codes", async () => {
    const page = await mount(cards([{ ...node("child", "waiting"), needs: ["approval", "handoff"] }]));
    await settle();
    expect([...page.querySelectorAll(".badge")].map((badge) => badge.textContent)).toEqual(["чака"]);
    expect(page.textContent).toMatch(/Чака одобрение и\s+действие в браузъра/);
    for (const word of ["waiting", "approval", "handoff"]) expect(page.textContent).not.toContain(word);
  });

  it("titles a worker's transcript as view only and pages back in Bulgarian", async () => {
    const request = async () => ({ ok: true, result: { entries: [saved], nextBefore: 1 } }) as never;
    const page = await mount(
      <InWorkspace workspaceId="default">
        <WorkerTranscript
          client={{ request }}
          worker={{ taskId: "w1", label: "researcher", chatTaskId: "root" }}
          onClose={() => undefined}
        />
      </InWorkspace>,
    );
    await settle();
    expect(page.querySelector("h2")?.textContent).toBe("Помощник researcher — само за преглед");
    expect(page.textContent).toContain("Помощникът не е чат");
    expect(page.textContent).toContain("Зареди по-ранни ходове");
    for (const word of ["Worker researcher", "view only", "A worker is not a chat", "Load earlier turns", "Asked of"])
      expect(page.textContent).not.toContain(word);
  });
});

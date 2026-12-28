// @vitest-environment jsdom
import { initialRunState } from "@tavi/client/browser";
import type { ArtifactListRow } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { filesBadge, filesWaiting } from "../../../src/features/chat-panel/badges.js";
import { Files } from "../../../src/features/chat-panel/Files.js";
import type { CanvasRun } from "../../../src/features/chat/store/types.js";
import type { Session } from "../../../src/features/shell/shell.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, click, flush, mount, rerender, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const file = (artifactId: string, more: Partial<ArtifactListRow> = {}): ArtifactListRow => ({
  artifactId,
  workspaceId: "default",
  runId: "task-1",
  contentType: "text/csv",
  byteSize: 50,
  reviewState: "pending",
  fileName: `${artifactId}.csv`,
  ...more,
});

const turn = (more: Partial<CanvasRun> = {}, review?: { readonly artifactId: string }): CanvasRun => ({
  id: "ui-1",
  prompt: "Fetch the sales",
  run: {
    ...initialRunState(),
    taskId: "task-1",
    status: review === undefined ? "completed" : "review_required",
    ...(review === undefined ? {} : { review: { requests: [{ artifactId: review.artifactId, toolName: "web.download" }], steps: 3 } }),
  } as CanvasRun["run"],
  roundCalls: {},
  deciding: undefined,
  aborting: false,
  // A round begins as the store begins it: no files read yet, and no words of a failure.
  ...(review === undefined ? {} : { artifacts: [], reviewError: "" }),
  ...more,
});
const session = (runs: readonly CanvasRun[] = [turn()]): Session => ({
  key: "task-1",
  taskId: "task-1",
  title: "Sales",
  status: "completed",
  runs,
});

/** An owner that lists `byTask` and records what it is asked. */
function owner(byTask: Readonly<Record<string, readonly ArtifactListRow[]>>, workers: readonly string[] = []) {
  const sent: { command: string; payload: Record<string, unknown> }[] = [];
  const client: SettingsClient = {
    request: async (command, payload) => {
      const asked = payload as Record<string, unknown>;
      sent.push({ command, payload: asked });
      if (command === "artifacts") return { ok: true, result: { rows: byTask[String(asked["taskId"])] ?? [] } };
      if (command === "agents") {
        const at = "2026-09-20T00:00:00.000Z";
        return {
          ok: true,
          result: {
            workspaceId: "default",
            taskId: "task-1",
            ancestors: [],
            truncated: false,
            ancestryUnknown: false,
            nodes: [
              { taskId: "task-1", status: "completed", depth: 0, createdAt: at, updatedAt: at },
              ...workers.map((taskId) => ({
                taskId,
                parentTaskId: "task-1",
                agentDefinitionId: "researcher",
                status: "completed",
                depth: 1,
                createdAt: at,
                updatedAt: at,
              })),
            ],
          },
        };
      }
      if (command === "review") return { ok: true, result: { taskId: "task-1", decisions: [] } };
      return { ok: false, error: { code: "UNAVAILABLE", message: `${command} is unavailable` } };
    },
  };
  return { client, sent };
}

const shown = async (
  client: SettingsClient,
  chat: Session,
  more: { readonly onReview?: () => void; readonly onWaiting?: (count: number) => void; readonly shown?: ArtifactListRow } = {},
) => {
  const page = await mount(
    <InWorkspace client={client} workspaceId="default">
      <Files
        session={chat}
        folder={false}
        canBrowse={false}
        version="1"
        connected
        principal="local-user"
        onReview={more.onReview ?? (() => undefined)}
        onWaiting={more.onWaiting}
        shown={more.shown}
      />
    </InWorkspace>,
  );
  await flush();
  return page;
};

describe("the chat's files", () => {
  it("keeps a file no turn waits on by itself, with no resume, and says so in place", async () => {
    const { client, sent } = owner({ "task-1": [file("art-1"), file("art-2", { reviewState: "approved" })] });
    const waiting = vi.fn();
    const page = await shown(client, session(), { onWaiting: waiting });
    expect(waiting).toHaveBeenLastCalledWith(1);
    // Only the one that waits is decided here.
    expect(button(page, "Keep (art-2.csv)")).toBeUndefined();
    await click(button(page, "Keep (art-1.csv)"));
    await flush();
    expect(sent.find((one) => one.command === "review")?.payload).toEqual({
      workspaceId: "default",
      decisions: [{ artifactId: "art-1", approved: true }],
      reviewedBy: "local-user",
    });
    expect(button(page, "Keep (art-1.csv)")).toBeUndefined();
    expect(page.textContent).not.toContain("Waiting for review");
    expect(waiting).toHaveBeenLastCalledWith(0);
  });

  it("rejects a file the turn waits on through the turn's own review round", async () => {
    const { client, sent } = owner({ "task-1": [file("art-1")] });
    const onReview = vi.fn();
    const page = await shown(client, session([turn({ artifacts: [file("art-1")] }, { artifactId: "art-1" })]), { onReview });
    await click(button(page, "Reject (art-1.csv)"));
    expect(onReview).toHaveBeenCalledWith("ui-1", [{ artifactId: "art-1", approved: false }]);
    expect(sent.some((one) => one.command === "review")).toBe(false);
  });

  it("shows the round's state for a file it decided, and a decision in flight holds the buttons", async () => {
    const { client } = owner({ "task-1": [file("art-1")] });
    const decided = await shown(
      client,
      session([turn({ artifacts: [file("art-1", { reviewState: "approved" })] }, { artifactId: "art-1" })]),
    );
    expect(button(decided, "Keep (art-1.csv)")).toBeUndefined();
    unmountAll();
    const busy = await shown(client, session([turn({ artifacts: [file("art-1")], reviewBusy: true }, { artifactId: "art-1" })]));
    expect(button(busy, "Keep (art-1.csv)")?.disabled).toBe(true);
  });

  it("lists the files the chat's agents saved, each with its agent, and decides one by its id alone", async () => {
    const { client, sent } = owner({ "task-1": [], "worker-1": [file("art-w", { runId: "worker-1" })] }, ["worker-1"]);
    const page = await shown(client, session());
    expect(page.querySelector(".held-file-row")?.textContent).toContain("from researcher");
    await click(button(page, "Keep (art-w.csv)"));
    await flush();
    expect(sent.find((one) => one.command === "review")?.payload).toMatchObject({ decisions: [{ artifactId: "art-w", approved: true }] });
  });

  it("says a refusal, and leaves the file waiting", async () => {
    const { client } = owner({ "task-1": [file("art-1")] });
    const refusing: SettingsClient = {
      request: async (command, payload) =>
        command === "review"
          ? { ok: false, error: { code: "CONFLICT", message: "already decided elsewhere" } }
          : client.request(command, payload),
    };
    const page = await shown(refusing, session());
    await click(button(page, "Keep (art-1.csv)"));
    await flush();
    expect(page.textContent).toContain("already decided elsewhere");
    expect(button(page, "Keep (art-1.csv)")).toBeDefined();
  });

  it("opens a file's facts in place, and shows one the list does not hold opened", async () => {
    const { client } = owner({ "task-1": [file("art-1", { reviewState: "approved" })] });
    const archive = file("art-archive", { reviewState: "approved", fileName: "epoch.json", contentType: "application/json" });
    const page = await shown(client, session(), { shown: archive });
    expect(page.querySelector(".held-file-open")?.textContent).toContain("art-archive");
    const row = [...page.querySelectorAll<HTMLButtonElement>(".held-file")].find((one) => one.textContent?.includes("art-1.csv"));
    expect(row?.getAttribute("aria-expanded")).toBe("false");
    await click(row);
    expect(row?.getAttribute("aria-expanded")).toBe("true");
    expect(page.querySelector(".held-file-open")?.textContent).toContain("art-1");
  });

  it("says an empty chat has nothing saved, and an owner that cannot list them", async () => {
    const empty = await shown(owner({}).client, session());
    expect(empty.textContent).toContain("Nothing saved in this chat yet.");
    unmountAll();
    const failing: SettingsClient = { request: async () => ({ ok: false, error: { code: "UNAVAILABLE", message: "no artifacts" } }) };
    const failed = await shown(failing, session());
    expect(failed.textContent).toContain("no artifacts");
  });
});

describe("a round as the store holds it", () => {
  it("shows no failure for a round that only began, and holds the buttons until it has read its files", async () => {
    const { client } = owner({ "task-1": [file("art-1")] });
    const onReview = vi.fn();
    const page = await shown(client, session([turn({}, { artifactId: "art-1" })]), { onReview });
    expect(page.querySelector(".failure")).toBeNull();
    // The round's files are not read yet: it would take no decision, so none is offered to press.
    expect(button(page, "Keep (art-1.csv)")?.disabled).toBe(true);
    unmountAll();
    const failed = await shown(
      client,
      session([turn({ artifacts: [file("art-1")], reviewError: "review was refused" }, { artifactId: "art-1" })]),
    );
    expect(failed.textContent).toContain("review was refused");
    expect(button(failed, "Keep (art-1.csv)")?.disabled).toBe(true);
  });

  it("says a request that never reached the owner, and keeps focus on the file whose buttons went", async () => {
    const { client } = owner({ "task-1": [file("art-1"), file("art-2")] });
    let drop = true;
    const flaky: SettingsClient = {
      request: async (command, payload) => {
        if (command === "review" && drop) throw new Error("connection lost");
        return client.request(command, payload);
      },
    };
    const page = await shown(flaky, session());
    await click(button(page, "Keep (art-1.csv)"));
    await flush();
    expect(page.textContent).toContain("connection lost");
    expect(button(page, "Keep (art-1.csv)")).toBeDefined();
    drop = false;
    await click(button(page, "Keep (art-1.csv)"));
    await flush();
    expect(button(page, "Keep (art-1.csv)")).toBeUndefined();
    expect((document.activeElement as HTMLElement | null)?.dataset["file"]).toBe("art-1");
  });

  it("starts the list over when the chat moves on with a later page loaded", async () => {
    const sent: Record<string, unknown>[] = [];
    const paged: SettingsClient = {
      request: async (command, payload) => {
        const asked = payload as Record<string, unknown>;
        if (command !== "artifacts") return { ok: false, error: { code: "UNAVAILABLE", message: "none" } };
        sent.push(asked);
        return asked["cursor"] === undefined
          ? { ok: true, result: { rows: [file("art-1")], nextCursor: "next" } }
          : { ok: true, result: { rows: [file("art-2")] } };
      },
    };
    const view = (version: string) => (
      <InWorkspace client={paged} workspaceId="default">
        <Files
          session={session()}
          folder={false}
          canBrowse={false}
          version={version}
          connected
          principal="local-user"
          onReview={() => undefined}
        />
      </InWorkspace>
    );
    const page = await mount(view("1"));
    await flush();
    await click(button(page, "Load more"));
    await flush();
    expect(page.querySelectorAll(".held-file-row")).toHaveLength(2);
    sent.length = 0;
    await rerender(view("2"));
    await flush();
    // The first page again, not the later one alone: its files' states are read afresh.
    expect(sent.map((asked) => asked["cursor"])).toEqual([undefined]);
  });
});

describe("the Files badge before the tab is read", () => {
  it("counts what the chat's turns wait on, and nothing once each is decided", () => {
    expect(filesWaiting(undefined)).toBe(0);
    expect(filesWaiting(session())).toBe(0);
    // Asked for review, its files not read yet: it waits.
    expect(filesWaiting(session([turn({}, { artifactId: "art-1" })]))).toBe(1);
    expect(filesWaiting(session([turn({ artifacts: [file("art-1", { reviewState: "approved" })] }, { artifactId: "art-1" })]))).toBe(0);
  });

  it("moves the tab's own count by what the turns have said since it was taken", () => {
    expect(filesBadge(undefined, 2)).toBe(2);
    // Read with one left-behind file and none a turn waits on; then a turn holds one more.
    expect(filesBadge({ count: 1, turns: 0 }, 1)).toBe(2);
    // Read with one a turn waits on, since decided on the turn's card.
    expect(filesBadge({ count: 1, turns: 1 }, 0)).toBe(0);
    expect(filesBadge({ count: 0, turns: 1 }, 0)).toBe(0);
  });
});

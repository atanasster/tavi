// @vitest-environment jsdom
import type { CenterSummaryAnswer, TaskListRow } from "@tavi/contracts";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { Activity } from "../../../src/features/center/Activity.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { mount, unmountAll } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => unmountAll());

const AT = "2026-09-29T09:00:00.000Z";
const chat = (taskId: string, summaryState: "skipped" | "done", summary: string): TaskListRow => ({
  taskId,
  workspaceId: "default",
  principalId: "operator",
  status: "failed",
  origin: "ipc",
  createdAt: AT,
  updatedAt: AT,
  needs: [],
  counts: { admissions: 2, tools: null },
  title: taskId,
  titleSource: "generated",
  summary,
  summaryState,
});

const SUMMARY: CenterSummaryAnswer = {
  workspaceId: "default",
  timezone: "Europe/Berlin",
  today: "2026-09-29",
  counts: { approvals: 0, reviews: 0, questions: 0, runningTasks: 0, memoryProposals: 0, activeRoutines: 0, schedules: 0 },
  perDay: [{ date: "2026-09-29", tasks: 2 }],
  next: [],
  people: {},
  cursor: "c1",
};

describe("a failed task in Activity", () => {
  it("does not show the summary of an earlier turn, and keeps one that was written of the failure", async () => {
    const rows = [chat("Book the flights", "skipped", "Booked the flights"), chat("Sync the mail", "done", "The mailbox was full")];
    const client: SettingsClient = {
      request: (command) =>
        command === "tasks"
          ? Promise.resolve({ ok: true, result: { action: "list", rows, truncated: false } } as never)
          : new Promise<never>(() => undefined),
    };
    const page = await mount(
      <InWorkspace client={client} workspaceId="default">
        <Activity summary={SUMMARY} revision={0} onOpen={async () => undefined} />
      </InWorkspace>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const [flights, mail] = [...page.querySelectorAll(".center-row")];
    expect(flights?.querySelector(".center-row-title")?.textContent).toBe("Book the flights");
    expect(flights?.querySelector(".center-row-text")).toBeNull();
    expect(mail?.querySelector(".center-row-text")?.textContent).toBe("The mailbox was full");
  });
});

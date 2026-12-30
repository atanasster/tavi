// @vitest-environment jsdom
import type { TaskListRow } from "@tavi/contracts";
import { act, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { CanvasStore } from "../../../src/features/chat/store/types.js";
import { useMarkedRead } from "../../../src/features/shell/use-marked-read.js";
import { mountSettled, unmountAll } from "../../support/dom.js";
import { taskRow } from "../../support/rows.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

const unread = (taskId: string, extra: Partial<TaskListRow> = {}): TaskListRow =>
  taskRow(taskId, taskId, { unread: true, place: { kind: "chat", id: taskId }, ...extra });

async function opened(first: readonly TaskListRow[], taskId: string | undefined) {
  const mark = vi.fn(async () => true);
  const store = { mark } as unknown as CanvasStore;
  let show: (rows: readonly TaskListRow[]) => void = () => undefined;
  function Page() {
    const [rows, setRows] = useState(first);
    show = setRows;
    useMarkedRead(store, { connection: "ready", runs: [], directory: { rows, needs: [], needsTruncated: false, loading: false } }, taskId);
    return null;
  }
  await mountSettled(<Page />);
  return { mark, again: async (rows: readonly TaskListRow[]) => await act(async () => show(rows)) };
}

it("marks the chat on screen as read once for each thing said in it, and no other", async () => {
  const trip = unread("trip");
  const { mark, again } = await opened([trip, unread("other")], "trip");
  expect(mark.mock.calls).toEqual([[[trip.place], { read: true, upTo: trip.updatedAt }]]);
  // Marked unread by hand while it is open: it stays so until something more is said.
  await again([{ ...trip }]);
  expect(mark).toHaveBeenCalledTimes(1);
  const later = { ...trip, updatedAt: "2099-01-01T00:00:00.000Z" };
  await again([later]);
  expect(mark).toHaveBeenCalledTimes(2);
  expect(mark).toHaveBeenLastCalledWith([trip.place], { read: true, upTo: later.updatedAt });
});

it("leaves a chat that was read already, and is marked unread by hand while it is open, as it is", async () => {
  const trip = unread("trip");
  const { mark, again } = await opened([{ ...trip, unread: undefined }], "trip");
  await again([trip]);
  expect(mark).not.toHaveBeenCalled();
});

it("marks nothing with no chat on screen, or one that was read", async () => {
  expect((await opened([unread("trip")], undefined)).mark).not.toHaveBeenCalled();
  expect((await opened([unread("trip", { unread: undefined })], "trip")).mark).not.toHaveBeenCalled();
});

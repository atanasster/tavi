// @vitest-environment jsdom
import type { TaskListRow } from "@tavi/contracts";
import { useState } from "react";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { SessionDirectory } from "../../../src/features/sessions/SessionDirectory.js";
import { clickSettled, mountSettled, unmountAll } from "../../support/dom.js";
import { taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(unmountAll);

async function listed(first: Partial<CanvasState["directory"]> & { readonly rows: readonly TaskListRow[] }, selected?: string) {
  const mark = vi.fn(async (_rows: readonly TaskListRow[], _change: unknown) => true);
  const store = { loadSessions: async () => undefined, mark } as unknown as CanvasStore;
  let show: (rows: readonly TaskListRow[]) => void = () => undefined;
  function Listed() {
    const [rows, setRows] = useState(first.rows);
    show = setRows;
    const directory = { needs: [], needsTruncated: false, loading: false, ...first, rows };
    return (
      <SessionDirectory
        state={{ connection: "ready", runs: [], directory }}
        store={store}
        homeChat
        selected={selected}
        onSelect={() => undefined}
      />
    );
  }
  const page = await mountSettled(
    <InWorkspace client={{ request: async () => ({ ok: true, result: {} }) as never }} workspaceId="default" timeZone="UTC">
      <Listed />
    </InWorkspace>,
  );
  return { page, mark, again: async (rows: readonly TaskListRow[]) => await act(async () => show(rows)) };
}

it("marks the chat on screen as read once for each thing said in it, and no other", async () => {
  const trip = row("trip", "Trip", { unread: true });
  const { mark, again } = await listed({ rows: [trip, row("other", "Other", { unread: true })] }, "trip");
  const changes = () => mark.mock.calls.map(([rows, change]) => [rows.map(({ taskId }) => taskId), change]);
  expect(changes()).toEqual([[["trip"], { read: true, upTo: trip.updatedAt }]]);
  // Marked unread by hand while it is open: it stays so until something more is said.
  await again([{ ...trip }]);
  expect(changes()).toHaveLength(1);
  const later = { ...trip, updatedAt: "2099-01-01T00:00:00.000Z" };
  await again([later]);
  expect(changes().at(-1)).toEqual([["trip"], { read: true, upTo: later.updatedAt }]);
  expect(changes()).toHaveLength(2);
});

it("says that a pin was not saved, until one is", async () => {
  const { page, mark } = await listed({ rows: [row("trip", "Trip")] });
  mark.mockResolvedValueOnce(false);
  await clickSettled(page.querySelector('[aria-label="Pin Trip"]'));
  expect(page.textContent).toContain("That could not be saved.");
  await clickSettled(page.querySelector('[aria-label="Pin Trip"]'));
  expect(page.textContent).not.toContain("That could not be saved.");
});

it("says that every chat is archived, and not that there is none", async () => {
  const { page } = await listed({ rows: [], allArchived: true });
  expect(page.textContent).toContain("Every chat is archived.");
  expect(page.textContent).not.toContain("No chats yet.");
});

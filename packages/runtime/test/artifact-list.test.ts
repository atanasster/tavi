import { expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

it("pages artifact metadata, scopes before limiting, and looks up decided IDs without content", () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  try {
    const insert = store.handle.prepare(
      "INSERT INTO tavi_artifacts(artifact_id,workspace_id,run_id,relative_path,content_type,byte_size,sha256,created_at,review_state) VALUES(?,?,?,'private/path','text/plain',42,'private-hash','2026-01-01T00:00:00.000Z',?)",
    );
    for (let i = 0; i < 105; i++) insert.run(`a${String(i).padStart(3, "0")}`, "default", "task", "pending");
    insert.run("foreign", "other", "task", "pending");
    insert.run("decided", "default", "task", "approved");
    const first = store.listArtifacts({ workspaceId: "default", taskId: "task", limit: 100 });
    const second = store.listArtifacts({ workspaceId: "default", taskId: "task", limit: 100, cursor: first.nextCursor! });
    expect(first.rows).toHaveLength(100);
    expect(second.rows).toHaveLength(5);
    expect(new Set([...first.rows, ...second.rows].map((row) => row.artifactId)).size).toBe(105);
    expect(() => store.listArtifacts({ workspaceId: "other", limit: 100, cursor: first.nextCursor! })).toThrow(/cursor/);
    const lookup = store.listArtifacts({ workspaceId: "default", taskId: "task", artifactIds: ["decided", "foreign"], limit: 100 });
    const all = store.listArtifacts({ workspaceId: "default", taskId: "task", includeDecided: true, limit: 100 });
    expect(() =>
      store.listArtifacts({ workspaceId: "default", taskId: "task", includeDecided: true, limit: 100, cursor: first.nextCursor! }),
    ).toThrow(/cursor/);
    const tail = store.listArtifacts({ workspaceId: "default", taskId: "task", includeDecided: true, limit: 100, cursor: all.nextCursor! });
    expect(tail.rows.some((row) => row.artifactId === "decided")).toBe(true);
    expect(lookup.rows).toEqual([
      { artifactId: "decided", workspaceId: "default", runId: "task", contentType: "text/plain", byteSize: 42, reviewState: "approved" },
    ]);
    // A file's own name, where it has one: what the review card calls it.
    store.handle.prepare("UPDATE tavi_artifacts SET file_name = 'bill-2026-10.pdf' WHERE artifact_id = 'decided'").run();
    expect(store.listArtifacts({ workspaceId: "default", taskId: "task", artifactIds: ["decided"], limit: 100 }).rows[0]).toMatchObject({
      fileName: "bill-2026-10.pdf",
    });
    expect(() => store.listArtifacts({ workspaceId: "default", limit: -1 })).toThrow();
  } finally {
    store.close();
  }
});

it("lists the files of one person's chats and what they sent, and no other file that is in no chat", () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  try {
    const { tasks } = store.asPort().repositories;
    const insert = store.handle.prepare(
      "INSERT INTO tavi_artifacts(artifact_id,workspace_id,run_id,relative_path,content_type,byte_size,sha256,created_at,review_state) VALUES(?,'default',?,'private/path','text/plain',42,'private-hash','2026-01-01T00:00:00.000Z','pending')",
    );
    for (const principalId of ["operator", "p-sam"]) {
      tasks.admit({
        workspaceId: "default",
        principalId,
        operationKey: principalId,
        kind: "start",
        intent: { prompt: "hi" },
        checkpointNamespace: "",
        origin: "ipc",
        now: () => "2026-01-01T00:00:00.000Z",
        newTaskId: () => `task-${principalId}`,
        newThreadId: () => `thread-${principalId}`,
        newAdmissionId: () => `admission-${principalId}`,
      });
      insert.run(`file-${principalId}`, `task-${principalId}`);
    }
    insert.run("uploaded", null);
    const labelled = store.handle.prepare("UPDATE tavi_artifacts SET label_json = ? WHERE artifact_id = ?");
    for (const [artifactId, label] of [
      ["sent-operator", JSON.stringify({ principals: ["operator"] })],
      ["sent-p-sam", JSON.stringify({ principals: ["p-sam"] })],
      ["unreadable", "p-sam"],
    ] as const) {
      insert.run(artifactId, null);
      labelled.run(label, artifactId);
    }
    const ids = (principalId?: string, artifactIds?: string[]) =>
      store
        .listArtifacts({ workspaceId: "default", limit: 10, ...(artifactIds === undefined ? {} : { artifactIds }) }, principalId)
        .rows.map((row) => row.artifactId);
    expect(ids()).toEqual(["file-operator", "file-p-sam", "sent-operator", "sent-p-sam", "unreadable", "uploaded"]);
    expect(ids("p-sam")).toEqual(["file-p-sam", "sent-p-sam"]);
    // Read by its id, a file says whose it is: with nobody of its own, the main admin's.
    const whose = (artifactId: string) => store.getArtifact(artifactId)?.principalId;
    store.handle
      .prepare(
        "INSERT INTO tavi_people(workspace_id,principal_id,name,name_key,role,is_primary,state,created_at) VALUES('default','p-sam','Sam','sam','member',0,'active','2026-01-01T00:00:00.000Z')",
      )
      .run();
    store.asPort().repositories.messagingIdentityBindings.bind({
      workspaceId: "default",
      connectionId: "telegram-main",
      externalSenderId: "42",
      principalId: "p-sam",
      approvedBy: "test",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    for (const sender of ["42", "43"]) {
      insert.run(`arrived-${sender}`, null);
      labelled.run(JSON.stringify({ principals: [`member:telegram-main:${sender}`] }), `arrived-${sender}`);
    }
    expect(["file-p-sam", "sent-p-sam", "arrived-42"].map(whose)).toEqual(Array(3).fill("p-sam"));
    expect(["file-operator", "sent-operator", "unreadable", "uploaded", "arrived-43"].map(whose)).toEqual(Array(5).fill("operator"));
    expect(ids("p-sam", ["file-operator", "file-p-sam", "sent-operator", "sent-p-sam", "uploaded"])).toEqual(["file-p-sam", "sent-p-sam"]);
  } finally {
    store.close();
  }
});

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TaviError } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { DatabaseClient, type PersistenceMode } from "../src/persistence/client.js";
import { acquireDataDirectoryOwnership } from "../src/persistence/ownership-client.js";

const directories = temporaryDirectories({ prefix: "tavi-inproc-" });
afterEach(() => directories.cleanup());

describe("in-process persistence parity", () => {
  for (const mode of ["worker", "in-process"] as const satisfies readonly PersistenceMode[]) {
    it(`supports CRUD, meta, integrityCheck, onWrote, and error semantics (${mode})`, async () => {
      const dir = directories.create();
      const client = await DatabaseClient.open({
        databasePath: join(dir, "tavi.sqlite"),
        artifactsDirectory: join(dir, "artifacts"),
        mode,
      });
      try {
        const writes: string[] = [];
        client.onWrite((op) => writes.push(op));

        await client.setMeta("profile.test", "ok", "2026-12-01T00:00:00.000Z");
        expect(await client.getMeta("profile.test")).toBe("ok");
        expect(writes).toContain("store.setMeta");

        const integrity = await client.integrityCheck("quick");
        expect(integrity.ok).toBe(true);

        const migrations = await client.migrationStatus();
        expect(migrations.applied.length).toBeGreaterThan(0);

        const controller = new AbortController();
        controller.abort();
        await expect(client.call("meta.get", { key: "profile.test" }, { signal: controller.signal })).rejects.toMatchObject({
          code: "ABORTED",
        });
      } finally {
        await client.close();
      }
    });

    it(`refuses a request past the queue bound instead of queueing it (${mode})`, async () => {
      const dir = directories.create();
      const client = await DatabaseClient.open({
        databasePath: join(dir, "tavi.sqlite"),
        artifactsDirectory: join(dir, "artifacts"),
        mode,
        limits: { requests: 2, controlRequests: 1, bytes: 1024 * 1024, controlBytes: 1024 * 1024 },
      });
      try {
        const first = client.call("meta.get", { key: "a" });
        const second = client.call("meta.get", { key: "b" });
        await expect(client.call("meta.get", { key: "c" })).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
        await Promise.all([first, second]);
        // Settled requests free their places.
        await client.call("meta.get", { key: "d" });
      } finally {
        await client.close();
      }
    });
  }

  it("enforces exclusive directory ownership in in-process mode and releases cleanly", async () => {
    const dir = directories.create();
    const first = await acquireDataDirectoryOwnership({
      dataDirectory: dir,
      sessionId: "sess-1",
      mode: "in-process",
      allowPublicDirectory: true,
    });
    try {
      expect(first.released).toBe(false);
      await expect(
        acquireDataDirectoryOwnership({
          dataDirectory: dir,
          sessionId: "sess-2",
          mode: "in-process",
          lockTimeoutMs: 0,
          allowPublicDirectory: true,
        }),
      ).rejects.toBeInstanceOf(TaviError);
    } finally {
      const outcome = await first.release();
      expect(outcome.released).toBe(true);
      expect(first.released).toBe(true);
    }

    const second = await acquireDataDirectoryOwnership({
      dataDirectory: dir,
      sessionId: "sess-3",
      mode: "in-process",
      allowPublicDirectory: true,
    });
    expect(second.released).toBe(false);
    expect((await second.release()).released).toBe(true);
  });

  it("drains queued requests on close(), resolves failed on abort(), handles >512 KiB payloads, and retains owner.process.json on owner abort", async () => {
    const dir = directories.create();
    // 1. Queued requests drain cleanly on close() + >512 KiB payload round-trip via sequence().
    const client = await DatabaseClient.open({
      databasePath: join(dir, "tavi.sqlite"),
      artifactsDirectory: join(dir, "artifacts"),
      mode: "in-process",
    });
    const bigValue = "x".repeat(600 * 1024);
    const p1 = client.setMeta("drain.first", "1", "2026-12-01T00:00:00.000Z");
    const p2 = client.setMeta("drain.big", bigValue, "2026-12-01T00:00:01.000Z");
    const closing = client.close();
    await Promise.all([p1, p2, closing]);

    // 2. Reopen, verify drained writes persisted, and verify abort() resolves client.failed.
    const client2 = await DatabaseClient.open({
      databasePath: join(dir, "tavi.sqlite"),
      artifactsDirectory: join(dir, "artifacts"),
      mode: "in-process",
    });
    expect(await client2.getMeta("drain.first")).toBe("1");
    expect((await client2.getMeta("drain.big"))?.length).toBe(bigValue.length);
    const failedPromise = client2.failed;
    await client2.abort();
    const failure = await failedPromise;
    expect(failure).toBeInstanceOf(Error);

    // 3. In-process owner abort() retains owner.process.json so a live predecessor is still visible.
    const owner = await acquireDataDirectoryOwnership({
      dataDirectory: dir,
      sessionId: "sess-abort",
      mode: "in-process",
      allowPublicDirectory: true,
    });
    await owner.abort();
    expect(owner.released).toBe(true);
    expect(existsSync(join(dir, "owner.process.json"))).toBe(true);
  });
});

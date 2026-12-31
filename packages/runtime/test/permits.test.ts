import type { NewDevice, PermitHolder } from "@tavi/contracts";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";
import { SqliteStore } from "../src/persistence/store.js";
import { SqlitePermitRepository } from "../src/persistence/store/permits.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const AT = "2026-03-01T01:00:00.000Z";
const device = (id: string, by?: string): NewDevice => ({ id, handle: id, name: id, area: null, about: null, approves: false, by });
const ADMIN: PermitHolder = { kind: "person", id: "operator" };
const HALL: PermitHolder = { kind: "device", id: "hall" };

const opened = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  return store.asPort().repositories;
};

describe("whose chats reach which device", () => {
  it("begins with the person who let a device in, who may read it and is not told who is there", async () => {
    const { devices, permits } = opened();
    await devices.add(device("hall", ADMIN.id), AT);
    await devices.add(device("attic"), AT);
    expect(await permits.list()).toEqual([{ holder: ADMIN, device: "hall", can: ["see", "read"] }]);
  });

  it("is what was last said of each, `see` with any other, and nothing for an empty one", async () => {
    const { devices, permits } = opened();
    for (const id of ["hall", "attic"]) await devices.add(device(id), AT);
    expect(await permits.set({ holder: HALL, device: "attic", can: ["presence"] }, AT)).toMatchObject({ can: ["see", "presence"] });
    await permits.set({ holder: ADMIN, device: "attic", can: ["read", "read"] }, AT);
    expect(await permits.list()).toEqual([
      { holder: HALL, device: "attic", can: ["see", "presence"] },
      { holder: ADMIN, device: "attic", can: ["see", "read"] },
    ]);
    expect(await permits.list(ADMIN)).toHaveLength(1);
    await permits.set({ holder: HALL, device: "attic", can: [] }, AT);
    expect(await permits.list(HALL)).toEqual([]);
  });

  it("lets one hear of a device's faults and of nothing else: not even that it is there", async () => {
    const { devices, permits } = opened();
    await devices.add(device("car"), AT);
    const sam: PermitHolder = { kind: "person", id: "sam" };
    expect(await permits.set({ holder: sam, device: "car", can: ["faults"] }, AT)).toMatchObject({ can: ["faults"] });
    expect(await permits.list(sam)).toEqual([{ holder: sam, device: "car", can: ["faults"] }]);
    expect(await permits.set({ holder: ADMIN, device: "car", can: ["operate", "faults"] }, AT)).toMatchObject({
      can: ["see", "faults", "operate"],
    });
  });

  it("lets the main admin alone read the devices a home had before there were permits", () => {
    const db = new Database(":memory:");
    try {
      const upTo = MIGRATIONS.findIndex(({ id }) => id === "0052_permits");
      expect(upTo).toBeGreaterThan(0);
      runMigrations(db, MIGRATIONS.slice(0, upTo));
      const required = (table: string, row: Record<string, unknown>) =>
        db
          .prepare(
            `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
              .map(() => "?")
              .join(", ")})`,
          )
          .run(...Object.values(row));
      for (const id of ["hall", "attic"])
        required("tavi_devices", { id, id_key: id, handle: id, name: id, name_key: id, approves: 0, added_at: AT });
      const ada = { workspace_id: "default", principal_id: "ada", name: "Ada", name_key: "ada", role: "admin" };
      required("tavi_people", { ...ada, is_primary: 0, state: "active", created_at: AT });
      runMigrations(db);
      expect(
        new SqlitePermitRepository(
          () => db,
          (work) => work(),
        ).list(),
      ).toEqual([
        { holder: ADMIN, device: "attic", can: ["see", "read"] },
        { holder: ADMIN, device: "hall", can: ["see", "read"] },
      ]);
    } finally {
      db.close();
    }
  });

  it("is over for an admin who is made a member, and does not come back with the role", async () => {
    const { devices, permits, people } = opened();
    await people.add({ workspaceId: "default", principalId: "ada", name: "Ada", role: "admin", state: "active", now: AT });
    for (const by of [ADMIN.id, "ada"]) await devices.add(device(`of-${by}`, by), AT);
    const ada = { workspaceId: "default", principalId: "ada" };
    for (const role of ["member", "admin"] as const) await people.changeStanding(ada, { role }, AT, ADMIN.id);
    expect((await permits.list()).map(({ holder }) => holder.id)).toEqual([ADMIN.id]);
  });

  it("is of devices that are there, and goes with either", async () => {
    const { devices, permits } = opened();
    for (const id of ["hall", "attic", "cellar"]) await devices.add(device(id), AT);
    await expect(async () => await permits.set({ holder: ADMIN, device: "shed", can: ["see"] }, AT)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      async () => await permits.set({ holder: { kind: "device", id: "shed" }, device: "hall", can: ["see"] }, AT),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const on of ["attic", "cellar"]) await permits.set({ holder: HALL, device: on, can: ["read"] }, AT);
    await permits.set({ holder: ADMIN, device: "hall", can: ["read"] }, AT);
    await devices.remove("attic", AT);
    expect((await permits.list()).map((one) => one.device)).toEqual(["cellar", "hall"]);
    await devices.remove("hall", AT);
    expect(await permits.list()).toEqual([]);
  });
});

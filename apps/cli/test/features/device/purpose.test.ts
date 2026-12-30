import type { DeviceRecord, HardwarePayload, HardwarePurpose } from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";
import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { deviceCliCommand, type DeviceCliHost } from "../../../src/features/device/client.js";
import { hardwareCommand, type HardwareDependencies } from "../../../src/features/device/hardware.js";
import type { DeviceRegistry } from "../../../src/features/device/registry.js";
import type { ChatViewer } from "../../../src/features/tasks/access.js";
import { hostCaller } from "../../../src/features/people/caller.js";
import { addDevices, withDevices } from "../../support/named-devices.js";

/** What a device is for: who may read and say it, and what becomes of it as the device changes hands. */

const directories = temporaryDirectories({ prefix: "tavi-purpose-" });
afterEach(() => directories.cleanup());

type Asks = (payload: HardwarePayload) => ReturnType<typeof hardwareCommand>;

/** A home with accounts and a device of the household's: Ada and Ben are admins, Mia is a member. */
async function home(
  work: (each: { readonly ada: Asks; readonly ben: Asks; readonly mia: Asks; readonly registry: DeviceRegistry }) => Promise<void>,
): Promise<void> {
  const directory = directories.create();
  await withDevices(directory, async (registry, repositories) => {
    for (const [principalId, role] of [
      ["ada", "admin"],
      ["ben", "admin"],
      ["mia", "member"],
    ] as const)
      await repositories.people.add({
        workspaceId: "default",
        principalId,
        name: principalId,
        role,
        state: "active",
        now: nowTimestamp(),
      });
    await registry.add("hall", "Hall");
    await registry.add("shed", "Shed");
    const as =
      (by: string, sees: Pick<ChatViewer, "ownOnly" | "admin">): Asks =>
      async (payload) =>
        await hardwareCommand(
          {
            registry,
            dataDirectory: directory,
            platform: "linux",
            repositories,
            reports: async () => [],
            answers: async () => true,
            hasSidecar: () => false,
            unproven: async () => undefined,
            tools: () => [],
            now: nowTimestamp,
            by,
            sees,
            whose: {
              holderOf: ({ belongsTo }: Pick<DeviceRecord, "belongsTo">) => belongsTo ?? "household",
              accountsOn: async () => true,
              answersNow: async () => false,
              afresh: async () => undefined,
            },
          } as unknown as HardwareDependencies,
          payload,
          hostCaller(true),
        );
    await work({
      registry,
      ada: as("ada", { ownOnly: true, admin: true }),
      ben: as("ben", { ownOnly: true, admin: true }),
      mia: as("mia", { ownOnly: true }),
    });
  });
}
const HALL = { action: "purpose", id: "hall" } as const;
const says = async (answer: ReturnType<typeof hardwareCommand>): Promise<HardwarePurpose> => {
  const said = await answer;
  if (!said.ok) throw new Error(said.error.code);
  return said.result as HardwarePurpose;
};
const refused = (code: string) => ({ ok: false, error: { code } });

describe("what a device is for", () => {
  it("is an admin's to say of the household's, against the revision they read, with what it was before", async () => {
    await home(async ({ ada, ben, mia }) => {
      expect(await says(ada(HALL))).toEqual({ id: "hall", holder: "household", revision: 0, current: null });
      expect(await says(ada({ ...HALL, text: "Short answers.", expectedRevision: 0, expectedHolder: "household" }))).toMatchObject({
        revision: 1,
        current: { text: "Short answers.", author: "operator:ui" },
      });
      expect(await ben({ ...HALL, text: "Long ones.", expectedRevision: 0, expectedHolder: "household" })).toMatchObject(
        refused("CONFLICT"),
      );
      // Nothing but blanks is none.
      expect(await says(ben({ ...HALL, text: "  \n", expectedRevision: 1, expectedHolder: "household" }))).toMatchObject({
        revision: 2,
        current: { text: "" },
      });
      expect((await says(ada({ ...HALL, history: true }))).revisions?.map(({ text }) => text)).toEqual(["", "Short answers."]);
      expect(await says(ada({ action: "purpose", id: "shed" }))).toMatchObject({ current: null });
      expect(await mia(HALL)).toMatchObject(refused("NOT_AUTHORIZED"));
      expect(await mia({ ...HALL, text: "Mine.", expectedRevision: 2, expectedHolder: "household" })).toMatchObject(
        refused("NOT_AUTHORIZED"),
      );
      expect(await ada({ action: "purpose", id: "attic" })).toMatchObject(refused("NOT_FOUND"));
    });
  });

  it("is of a person's own theirs alone, whose name they say too, and nobody else hears a word of it", async () => {
    await home(async ({ registry, ada, mia }) => {
      await registry.belongs("hall", "mia");
      expect(await says(mia({ ...HALL, text: "Call me Mimi.", expectedRevision: 0, expectedHolder: "mia" }))).toMatchObject({
        revision: 1,
      });
      expect(await ada(HALL)).toMatchObject(refused("NOT_AUTHORIZED"));
      expect(await ada({ action: "belongs", id: "hall", to: "household", keepPurpose: true })).toMatchObject(refused("NOT_AUTHORIZED"));
      expect(registry.get("hall")?.belongsTo).toBe("mia");
      // What else is known of it is an admin's.
      expect(await mia({ action: "rename", id: "hall", name: "Mia's lamp" })).toEqual({
        ok: true,
        result: { id: "hall", name: "Mia's lamp" },
      });
      expect(await mia({ action: "rename", id: "shed", name: "Mine" })).toMatchObject(refused("NOT_AUTHORIZED"));
      await registry.belongs("shed", "ada");
      // One of somebody else's is not there for her.
      expect(await mia({ action: "rename", id: "shed", name: "Mine" })).toMatchObject(refused("NOT_FOUND"));
      expect(await mia({ action: "purpose", id: "shed" })).toMatchObject(refused("NOT_FOUND"));
      expect(registry.get("shed")?.name).toBe("Shed");
      // Nor does a name that is taken say by what.
      const taken = await mia({ action: "rename", id: "hall", name: "Shed" });
      expect(taken).toMatchObject(refused("CONFLICT"));
      expect(JSON.stringify(taken)).not.toMatch(/shed/i);
    });
  });

  it("is not saved for whoever has the device by then", async () => {
    await home(async ({ registry, ada, ben }) => {
      await registry.belongs("hall", "ada");
      const { revision: expectedRevision, holder: expectedHolder } = await says(ada(HALL));
      expect(expectedHolder).toBe("ada");
      await registry.belongs("hall", "household");
      expect(await ada({ ...HALL, text: "Ask my doctor.", expectedRevision, expectedHolder })).toMatchObject(refused("CONFLICT"));
      expect(await says(ben(HALL))).toMatchObject({ holder: "household", current: null });
    });
  });

  it("begins empty in other hands, unless whoever gives it keeps it", async () => {
    await home(async ({ ada, mia }) => {
      await says(ada({ ...HALL, text: "The spare key is under the pot.", expectedRevision: 0, expectedHolder: "household" }));
      expect(await ada({ action: "belongs", id: "hall", to: "mia" })).toMatchObject({ ok: true });
      expect(await says(mia(HALL))).toMatchObject({ revision: 0, current: null });
      expect(await ada({ action: "belongs", id: "hall", to: "household" })).toMatchObject({ ok: true });
      expect(await says(ada(HALL))).toMatchObject({ revision: 0, current: null });
      await says(ada({ ...HALL, text: "Short answers.", expectedRevision: 0, expectedHolder: "household" }));
      expect(await ada({ action: "belongs", id: "hall", to: "mia", keepPurpose: true })).toMatchObject({ ok: true });
      expect(await says(mia(HALL))).toMatchObject({ revision: 1, current: { text: "Short answers." } });
    });
  });
});

describe("tavi device purpose", () => {
  const run = async (dataDirectory: string, ...argv: string[]) => {
    const { device } = parseArgs(["device", ...argv]);
    const said = capture();
    const exit = await deviceCliCommand({ ...device, dataDirectory } as never, said.io, { platform: "linux" } as DeviceCliHost);
    return { exit, out: said.stdout(), err: said.stderr() };
  };

  it("says it, saves it, clears it, and hands it on with --keep-purpose", async () => {
    const directory = directories.create();
    await addDevices(directory, [["kitchen", "Kitchen"]]);
    expect((await run(directory, "purpose", "kitchen")).out).toBe("kitchen has no purpose\n");
    expect(await run(directory, "purpose", "kitchen", "Short answers.")).toMatchObject({ exit: EXIT.ok });
    expect((await run(directory, "purpose", "kitchen")).out).toBe("Short answers.\n");
    expect(JSON.parse((await run(directory, "purpose", "kitchen", "--format", "json")).out)).toMatchObject({
      revision: 1,
      current: { text: "Short answers.", author: "operator:cli" },
    });
    expect((await run(directory, "belongs", "kitchen", "household", "--keep-purpose")).exit).toBe(EXIT.ok);
    expect((await run(directory, "purpose", "kitchen")).out).toBe("Short answers.\n");
    expect((await run(directory, "belongs", "kitchen", "operator")).exit).toBe(EXIT.ok);
    expect((await run(directory, "purpose", "kitchen")).out).toBe("kitchen has no purpose\n");
    await run(directory, "purpose", "kitchen", "Again.");
    expect((await run(directory, "purpose", "kitchen", "")).out).toBe("kitchen has no purpose any more\n");
    expect((await run(directory, "purpose", "attic", "Hello")).exit).not.toBe(EXIT.ok);
    expect(() => parseArgs(["device", "about", "kitchen", "A lamp", "--keep-purpose"])).toThrow(/--keep-purpose/);
  });
});

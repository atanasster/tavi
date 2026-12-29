import { Readable } from "node:stream";

import type { AskingUnit, HardwarePayload, HardwareUnit } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { JOIN_UNIT } from "../../../../../packages/contracts/test/fixtures/join-vectors.mjs";
import { askingLines, turnAwayAsking } from "../../../src/features/device/asking-units.js";
import { joinUnitCommand } from "../../../src/features/device/join-unit.js";
import type { DeviceCliOptions } from "../../../src/features/device/parse.js";
import { closeAll, CODE, onCable, onNetwork, simulatedUnit, type Unit } from "../../join/unit.js";

afterEach(closeAll);

const WAITS: HardwareUnit = {
  id: JOIN_UNIT.unit,
  client: "coach",
  board: "esp32-s3",
  kind: "bench",
  store: "open",
  cable: null,
  cameAt: "2026-03-01T08:00:00.000Z",
  seenAt: "2026-03-01T08:00:00.000Z",
  manifest: null,
};
/** Another that is found beside the one that asks. */
const OTHER = { at: "192.168.1.60:80", says: { ...JOIN_UNIT, unit: "ab".repeat(16) }, sameAs: [] };
const TICKET = { type: "ticket", server: "0123456789abcdef", root: "AAAA", client: "board-1", token: "7c".repeat(32) } as const;

/** `tavi device join`, with what a person types, against an owner that hands out tickets and sees the unit once it was given one. */
async function joined(
  unit: Unit,
  typed: readonly string[],
  {
    cable = false,
    running = true,
    comes = true,
    waits = WAITS,
    asks = false,
    ...options
  }: Partial<DeviceCliOptions> & { cable?: boolean; running?: boolean; comes?: boolean; waits?: HardwareUnit; asks?: boolean } = {},
) {
  const { at } = await onNetwork(unit);
  let [out, err] = ["", ""];
  const asked: string[] = [];
  const owner = async <T>(payload: HardwarePayload) => {
    asked.push(payload.action);
    const near = { at, says: unit.about === undefined ? JOIN_UNIT : (unit.about as { tavi: object }).tavi, sameAs: ["hall"] };
    const result =
      payload.action === "asking"
        ? { units: asks ? [{ ...near, since: WAITS.cameAt }] : [] }
        : payload.action === "ticket"
          ? { ticket: TICKET, expiresAt: "", running }
          : payload.action === "nearby"
            ? { units: asks ? [OTHER, near] : [near] }
            : { units: comes && unit.given !== undefined ? [waits] : [] };
    return { result: result as T };
  };
  const exit = await joinUnitCommand(
    { action: "join", ...(cable ? { port: "/dev/cu.unit" } : {}), ...options },
    { stdout: (text) => void (out += text), stderr: (text) => void (err += text), isTty: false },
    owner,
    ({ id }) => [`it waits: ${id}`],
    { input: Readable.from(typed.map((line) => `${line}\n`)), line: async () => onCable(unit).line, comesMs: 100, lookMs: 5 },
  );
  return { exit, out, err, asked };
}

describe("tavi device join", () => {
  it("finds the unit on the network, says what it is, and hands it a ticket once its code is right", async () => {
    const unit = simulatedUnit();
    const { exit, out, err, asked } = await joined(unit, ["123", "0000 0001", "4815 1623"]);
    expect({ exit, err }).toEqual({ exit: 0, err: "" });
    for (const words of [
      `unit ${JOIN_UNIT.unit.slice(0, 8)}`,
      "it says it is what you approved for hall",
      "whoever holds it can read your Wi-Fi's password",
      "a setup code is eight digits",
      "that is not its code: 4 more tries",
      `it waits: ${JOIN_UNIT.unit}`,
    ])
      expect(out).toContain(words);
    expect(unit.given).toMatchObject({ token: TICKET.token });
    expect(asked).toEqual(["ticket", "asking", "nearby", "units"]);
    expect(out).not.toContain("Show a code");
  });

  it("names first the unit whose person picked this Tavi on its screen, and once", async () => {
    const { exit, out } = await joined(simulatedUnit(), ["1", CODE], { asks: true });
    expect(exit).toBe(0);
    expect(out).toMatch(/1\. .+ — 127\.0\.0\.1:\d+, asks to be added/u);
    expect(out).toMatch(/2\. .+ — 192\.168\.1\.60:80/u);
    expect(out).not.toContain("3. ");
    // Its number is found on a page alone.
    expect(out).toContain("choose Show a code on the device");
  });

  it("gives one on a cable the network a person picks, and asks again for a password it did not take", async () => {
    const unit = simulatedUnit();
    unit.about = { ...unit.about, tavi: { ...JOIN_UNIT, network: false } };
    unit.inside = { ...JOIN_UNIT, network: false };
    unit.network = ["wrongPassword", "connected"];
    const { exit, out, asked } = await joined(unit, [CODE, "2", "open sesame", "open sesame"], { cable: true });
    expect(exit).toBe(0);
    expect(out).toContain("1. Кафе — -48 dBm, no password");
    expect(out).toContain("the network did not take that password");
    expect(out).not.toContain("open sesame");
    expect(unit.heard.filter((one) => one === "given")).toHaveLength(2);
    expect(asked).toEqual(["ticket", "asking", "units"]);
  });

  it("has one on a cable make another code when its label is lost, and one that makes none says so", async () => {
    const unit = simulatedUnit();
    const none = await joined(unit, ["new", CODE], { cable: true });
    expect(none).toMatchObject({ exit: 0, out: expect.stringContaining("it makes no other code") });
    unit.label = { type: "label", unit: JOIN_UNIT.unit, code: CODE };
    const { exit, out } = await joined(unit, ["new"], { cable: true });
    expect(exit).toBe(0);
    expect(out).toContain(`Write it down: tavi-unit:${JOIN_UNIT.unit}:${CODE}`);
    // Over the network it is no code, and the unit is not asked.
    unit.asked = [];
    expect((await joined(unit, ["new", CODE])).out).toContain("a setup code is eight digits");
    expect(unit.asked).not.toContain("tavi-label");
    // Nor to one its maker sealed, which has the code it was sold with.
    const sealed = simulatedUnit();
    sealed.about = { ...sealed.about, tavi: { ...JOIN_UNIT, kind: "sealed" } };
    sealed.inside = { ...JOIN_UNIT, kind: "sealed" };
    expect((await joined(sealed, ["new", CODE], { cable: true })).out).not.toContain("or new for another");
    expect(sealed.asked).not.toContain("tavi-label");
    unit.label = { type: "label", unit: "ab".repeat(16), code: CODE };
    await expect(joined(unit, ["new"], { cable: true })).rejects.toThrow(/Another unit/);
  });

  it("gives a unit that lost its network another, and leaves it in the home it is in", async () => {
    const unit = simulatedUnit();
    const lost = { ...JOIN_UNIT, state: "joined", network: false };
    unit.about = { ...unit.about, tavi: lost };
    unit.inside = lost;
    unit.network = ["connected"];
    const { exit, out, err } = await joined(unit, [CODE, "2", "open sesame"], { cable: true });
    expect({ exit, err, given: unit.given }).toEqual({ exit: 0, err: "", given: undefined });
    expect(out).toContain("goes back to it over the network you gave it");
    unit.network = ["connected"];
    const asJson = await joined(unit, [CODE, "2", "open sesame"], { cable: true, format: "json" });
    expect(JSON.parse(asJson.out)).toEqual({ unit: null, back: JOIN_UNIT.unit });
    // It says nothing that can be read: it may be on, or not.
    unit.odd = Buffer.from("ff", "hex");
    const unsure = await joined(unit, [CODE, "2", "open sesame"], { cable: true });
    expect(unsure).toMatchObject({ exit: 8, err: expect.stringContaining("run this again") });
    expect(unsure.out).not.toContain("goes back to it");
    // Its own network came back while the code was typed.
    unit.inside = { ...lost, network: true };
    expect(await joined(unit, [CODE], { cable: true })).toMatchObject({ exit: 8, err: expect.stringContaining("part of a home already") });
  });

  it("takes a unit with no code by its button, once a person says they pressed it", async () => {
    const unit = simulatedUnit();
    unit.about = { ...unit.about, tavi: { ...JOIN_UNIT, proof: "button" } };
    unit.shut = true;
    const { exit, out, err } = await joined(unit, ["y", "n"]);
    expect(out).toContain("anybody near it could join it");
    expect(out).toContain("its button was not pressed");
    expect({ exit, err }).toEqual({ exit: 8, err: "nothing was joined\n" });
  });

  it("says why it is over, and what to do", async () => {
    const wrong = await joined(
      simulatedUnit(),
      Array.from({ length: 5 }, () => "00000001"),
    );
    expect(wrong).toMatchObject({ exit: 8, err: expect.stringContaining("fifth wrong code") });
    const shut = simulatedUnit();
    shut.shut = true;
    expect((await joined(shut, [CODE])).err).toContain("takes no code just now");
    const full = simulatedUnit();
    full.kept = { type: "kept", refused: "store" };
    expect((await joined(full, [CODE])).err).toContain("its store is full or broken");
    const elsewhere = simulatedUnit();
    elsewhere.about = { ...elsewhere.about, tavi: { ...JOIN_UNIT, state: "joined" } };
    expect((await joined(elsewhere, [])).err).toContain("part of a home already");
    expect((await joined(simulatedUnit(), [CODE], { comes: false })).err).toContain("has not come yet");
    expect(await joined(simulatedUnit(), [], { running: false })).toMatchObject({
      asked: ["ticket"],
      err: expect.stringContaining("tavi door serve"),
    });
    // The input ended at the question.
    expect(await joined(simulatedUnit(), [])).toMatchObject({ exit: 130, err: "nothing was joined\n" });
    expect(await joined(simulatedUnit(), [], { unitAddress: "coach.local" })).toMatchObject({ exit: 2 });
  });

  it("shows a unit that came and has not handed over what it says it is", async () => {
    const waits: HardwareUnit = { ...WAITS, manifest: { digest: "ab".repeat(32), at: WAITS.cameAt, held: false } };
    const { exit, out } = await joined(simulatedUnit(), [CODE], { waits });
    expect({ exit, shown: out.includes(`it waits: ${JOIN_UNIT.unit}`) }).toEqual({ exit: 0, shown: true });
  });

  it("gives the unit alone on standard output as JSON", async () => {
    const { out, err } = await joined(simulatedUnit(), [CODE], { format: "json" });
    expect(JSON.parse(out)).toEqual({ unit: WAITS });
    expect(err).toContain("Its setup code");
  });
});

describe("a unit that asks to be added, at the terminal", () => {
  const one = (at: string, unit = JOIN_UNIT.unit): AskingUnit =>
    ({ at, says: { ...JOIN_UNIT, unit }, sameAs: [], since: WAITS.cameAt }) as unknown as AskingUnit;
  const against = (units: AskingUnit[]) => {
    const turned: string[] = [];
    const owner = async <T>(payload: HardwarePayload) => {
      if (payload.action === "turn-away") turned.push(payload.at);
      return { result: { units } as T };
    };
    return { turned, owner };
  };

  it("is printed with how to bring it in and how to turn it away", () => {
    const text = askingLines(one("192.168.1.40:80")).join("\n");
    for (const words of [
      `${JOIN_UNIT.unit.slice(0, 8)}: asks to be added, and says it is `,
      "Show a code",
      "tavi device join 192.168.1.40:80",
      `tavi device decline ${JOIN_UNIT.unit.slice(0, 8)}`,
    ])
      expect(text).toContain(words);
  });

  it("is turned away by the start of its id, with whoever says it is the same one", async () => {
    const { turned, owner } = against([one("192.168.1.40:80"), one("192.168.1.41:80")]);
    expect(await turnAwayAsking(owner, JOIN_UNIT.unit.slice(0, 8))).toEqual({ unit: JOIN_UNIT.unit, several: false });
    expect(turned).toEqual(["192.168.1.40:80", "192.168.1.41:80"]);
    expect(await turnAwayAsking(owner, "00000000")).toEqual({ unit: undefined, several: false });
  });

  it("is not turned away by a start that another has too", async () => {
    const { turned, owner } = against([one("192.168.1.40:80", `ab${"1".repeat(30)}`), one("192.168.1.41:80", `ab${"2".repeat(30)}`)]);
    expect(await turnAwayAsking(owner, "ab")).toEqual({ unit: undefined, several: true });
    expect(turned).toEqual([]);
  });
});

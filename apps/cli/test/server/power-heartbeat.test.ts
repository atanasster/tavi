import { join } from "node:path";

import { HOME_HISTORY_STEP_S, HOUSEHOLD_PRINCIPAL_ID } from "@tavi/contracts";
import { collectHeartbeatSignals } from "@tavi/agent-host/heartbeat-host";
import { DatabaseClient } from "@tavi/runtime";
import { SqliteStore } from "../support/database-fixture.js";
import { capture, fakePlug, fakeThings, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, expect, it } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { serve } from "../../src/server/serve.js";
import { PASSWORD } from "../support/hub-owner.js";
import { addressOf, connectTo, SAM, withSam } from "../support/household.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/** A real owner whose heartbeat is told of a heater that was left on, from the weeks that are in its store. */

const directories = temporaryDirectories({ prefix: "tavi-power-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const HEATER = "fake:home/1";
const HOUR_MS = 3_600_000;

it("finds a heater that was left on in what is remembered of it, for an admin alone, once a person wanted that", async () => {
  const directory = directories.create();
  const databasePath = join(directory, "tavi.sqlite");
  const before = await SqliteStore.open({ databasePath });
  await withSam(before.repositories.people);
  await before.close();
  const fake = fakeThings("fake:home", [fakePlug(HEATER)]);
  const logged: string[] = [];
  const handle = await serve(
    fixtureServeOptions(directory, {
      ...{ logger: { level: "debug", sink: (line) => void logged.push(JSON.stringify(line)) }, thingProviders: [fake.provider] },
    }),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    { stdout: (text) => void logged.push(text), stderr: (text) => void logged.push(text), isTty: false },
  );
  running.push(() => handle.shutdown("test cleanup"));
  const { runtime } = handle;
  const tavi = async (...argv: string[]): Promise<void> => {
    const io = capture();
    expect(await main([...argv, "--data-dir", directory], { io: io.io }), io.err()).toBe(EXIT.ok);
  };
  const told = async (principalId = "operator", workspaceId = "default") => {
    const { signals, errors } = await collectHeartbeatSignals(runtime.heartbeat.signals, {
      ...{ workspaceId, principalId, now: runtime.clock.now(), timezone: "UTC" },
    });
    expect(errors).toEqual([]);
    return signals.filter(({ key }) => key.startsWith("power:"));
  };
  await tavi("home", "place", HEATER, "--room", "Study", "--name", "radiator", "--holds", "heater");
  expect(await told()).toEqual([]);
  fake.says(HEATER, "2", "power", 1_500_000);
  await tavi("home", "place", HEATER, "--remember", "month");

  const step = HOME_HISTORY_STEP_S;
  const end = Math.floor(Date.now() / 1_000 / step) * step - step;
  const leftOnSince = end - 24 * 3_600;
  const stretches = Array.from({ length: 28 * 144 }, (_, back) => end - back * step)
    .toReversed()
    .map((at) => {
      const hour = Math.floor((at * 1_000) / HOUR_MS) % 24;
      const usual = Math.floor((leftOnSince * 1_000) / HOUR_MS) % 24;
      const mean = at >= leftOnSince || hour === usual ? 1_500_000 : 300;
      return { at, low: mean, mean, high: mean, covered: step };
    });
  const store = await DatabaseClient.open({
    ...{ databasePath, artifactsDirectory: join(directory, "artifacts") },
  });
  const { homeHistory } = store.asPort().repositories;
  const batch = { sensor: `${HEATER}/2`, is: "power" as const, until: end + step, habit: { longestMs: 0, secondMs: 0, followedMs: 0 } };
  // Kept once the owner has taken it up that it is to be remembered.
  await waitFor(async () => {
    for (let at = 0; at < stretches.length; at += 1_000)
      await homeHistory.add("default", [{ ...batch, stretches: stretches.slice(at, at + 1_000) }], end + step);
    return (await homeHistory.stretches("default", { sensor: batch.sensor, is: "power" }, step, 0, 5e9)).length >= stretches.length;
  });
  await store.close();

  // Yesterday is told of too, once it is morning.
  const ofThings = (await told()).filter(({ key }) => !key.startsWith("power:day:"));
  expect(ofThings).toEqual([
    expect.objectContaining({
      ...{ key: expect.stringMatching(/^power:thing:[0-9a-f]+$/u), hash: "on", source: "Power" },
      data: expect.objectContaining({
        ...{ thing: "radiator", room: "Study" },
        proposedAction: expect.objectContaining({ toolId: "home.set" }),
      }),
    }),
  ]);
  expect(await told(HOUSEHOLD_PRINCIPAL_ID)).toEqual([]);
  const { ask } = await connectTo(addressOf(directory), running);
  expect(await ask("hub", { action: "on", password: PASSWORD })).toMatchObject({ ok: true });
  expect(await told(SAM)).toEqual([]);
  expect(await told("operator", "another")).toEqual([]);
  expect((await told()).filter(({ key }) => !key.startsWith("power:day:"))).toHaveLength(1);
  expect(logged.join("\n")).not.toMatch(/radiator|Study/u);
});

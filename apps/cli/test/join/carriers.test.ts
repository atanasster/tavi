import type { RequestListener } from "node:http";

import { openUnitJoin as openWith, type UnitCarrier, type UnitJoin } from "@tavi/joining";
import { NODE_JOIN } from "@tavi/joining/node";
import { afterEach, describe, expect, it } from "vitest";

import { JOIN_UNIT } from "../../../../packages/contracts/test/fixtures/join-vectors.mjs";
import { closeAll, onCable, onNetwork, proved, served, simulatedUnit, TICKET, WRONG } from "./unit.js";

const openUnitJoin = async (carrier: UnitCarrier): Promise<UnitJoin> => await openWith(carrier, NODE_JOIN);
afterEach(closeAll);

describe("joining a unit", () => {
  it.each(["network", "cable"])("hands it the household's ticket over a %s, once it took the right code after a wrong one", async (way) => {
    const unit = simulatedUnit();
    const { carrier } = way === "network" ? await onNetwork(unit) : onCable(unit);
    const join = await openUnitJoin(carrier);
    expect(join.says).toEqual(JOIN_UNIT);
    expect(await join.prove(WRONG)).toEqual({ state: "wrong", left: 4 });
    await (await proved(join)).give(TICKET);
    expect(unit.given).toEqual(TICKET);
  });

  it("is the same session to the unit, whichever connection it comes on", async () => {
    const { carrier, cookies } = await onNetwork(simulatedUnit());
    await proved(await openUnitJoin(carrier));
    expect(cookies).toEqual([undefined, "session=4711", "session=4711", "session=4711"]);
  });

  it("is not known to have been taken by a unit that is gone meanwhile", async () => {
    const unit = simulatedUnit();
    const { carrier, unplug } = onCable(unit);
    const held = await proved(await openUnitJoin(carrier));
    const outcome = held.giveNetwork({ name: "Home", password: "open sesame" });
    await expect.poll(() => unit.heard).toContain("applied");
    unplug();
    expect(await outcome).toEqual({ state: "unknown" });
    await expect(held.networks()).rejects.toThrow("is over");
  });
});

describe("what carries it", () => {
  it("lets go of what it was asked when it is closed", async () => {
    const cable = onCable(simulatedUnit(), 100).carrier;
    const network = (await served(() => undefined)).carrier;
    for (const carrier of [cable, network]) {
      const asked = carrier.ask("proto-ver", Buffer.alloc(0));
      const ended = expect(asked).rejects.toMatchObject({ code: "UNAVAILABLE" });
      carrier.close();
      await ended;
    }
  });

  it("takes one question at a time to a console, and gives up on one that says nothing", async () => {
    const { carrier } = onCable(simulatedUnit(), 100, 60);
    const first = expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("the unit did not answer");
    await expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("still at the question before");
    await first;
  });

  it("takes any status but 200 for a no, and no answer that is cut off or too long", async () => {
    const ask = async (listener: RequestListener) => await (await served(listener)).carrier.ask("proto-ver", Buffer.alloc(0));
    expect(await ask((_request, response) => void response.writeHead(503).end("busy"))).toBe("refused");
    await expect(ask((_request, response) => void response.end(Buffer.alloc(20_000)))).rejects.toThrow("not a unit that Tavi can join");
    await expect(
      ask((_request, response) => {
        response.writeHead(200, { "content-length": "100" });
        response.write("half", () => response.destroy());
      }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("asks a board that is restarting again, and says so when it is unplugged", async () => {
    const { carrier, lines, unplug } = onCable(simulatedUnit(), 2);
    await openUnitJoin(carrier);
    // The first was not taken by the port, the second was heard by nobody.
    expect(lines).toHaveLength(3);
    expect(new Set(lines).size).toBe(1);
    unplug();
    await expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow("unplugged");
    await expect(onCable(simulatedUnit()).carrier.ask("tavi-join", Buffer.alloc(4_096))).rejects.toThrow("too much for one line");
  });

  it("gives up on a unit that does not answer", async () => {
    const { carrier } = await onNetwork(simulatedUnit(), true);
    await expect(carrier.ask("proto-ver", Buffer.alloc(0))).rejects.toThrow(/Nothing answered at 127\.0\.0\.1:\d+/u);
  });
});

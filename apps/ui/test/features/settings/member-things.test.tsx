// @vitest-environment jsdom
import type { DeviceTakers, ThingsList } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HomeThings } from "../../../src/features/settings/HomeThings.js";
import { MemberThings } from "../../../src/features/settings/MemberThings.js";
import { clickSettled, mountSettled, pageOf, settle, unmountAll } from "../../support/dom.js";
import { pick } from "../../pick.js";
import { thing, thingsOwner } from "../../support/things.js";
import { InWorkspace } from "../../support/workspace.js";

/** The lights and plugs of a home as a member has them, and whose each room is as an admin says it. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => unmountAll());

const plug = (id: string, over: Parameters<typeof thing>[1]) =>
  thing(id, { kind: "plug", has: [{ part: "1", trait: "onOff", value: false }], ...over });

async function member(given: Parameters<typeof thingsOwner>[0]) {
  const { client, state } = thingsOwner({ ...given, isMember: true });
  const reads: string[] = [];
  const counted: typeof client = {
    request: (command, payload) => {
      reads.push(`${command} ${(payload as { action?: string }).action ?? ""}`);
      return client.request(command, payload);
    },
  };
  const view = await mountSettled(
    <InWorkspace client={counted} admin={false}>
      <MemberThings />
    </InWorkspace>,
  );
  const switchOf = (label: string) => view.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);
  return { view, state, reads, switchOf, ...pageOf(view) };
}

describe("the lights and plugs at home, for a member", () => {
  it("are switched and set, with nothing to add, name or take out", async () => {
    const { dialog, reads, state, switchOf, view } = await member({
      things: [thing("fake:1", { name: "Lamp", room: "Kitchen" }), plug("fake:2", { name: "Screen", room: "Kitchen", holds: "screen" })],
    });
    await clickSettled(switchOf("Lamp"));
    expect(state.asked).toEqual([{ action: "set", id: "fake:1", part: "1", trait: "onOff", value: true }]);
    // What only an admin may ask is not asked.
    expect(new Set(reads)).toEqual(new Set(["things list", "catalogue look", "catalogue read", "catalogue do"]));
    expect(view.textContent).not.toContain("Add");
    // One that is only switched has nothing more to it.
    const more = [...view.querySelectorAll<HTMLElement>('button[aria-haspopup="dialog"]')];
    expect(more.map((one) => one.getAttribute("aria-label"))).toEqual(["Open Lamp"]);
    // One press, and no menu of one line.
    await clickSettled(more[0]);
    expect([...dialog().querySelectorAll("input")].map(({ type }) => type)).toEqual(["range"]);
    expect(dialog().textContent).not.toContain("Take it out");
  });

  it("open where the card has more to set than the list draws, whatever that is", async () => {
    const on = { part: "1", trait: "onOff", value: true } as const;
    const { view } = await member({
      things: [
        thing("fake:1", {
          name: "White",
          room: "Kitchen",
          has: [on, { part: "1", trait: "colorTemp", value: 3000, kelvin: [2700, 6500] }],
        }),
        // How bright it is, nobody has said yet: its slider is on the card all the same.
        thing("fake:2", { name: "Unsaid", room: "Kitchen", has: [on, { part: "1", trait: "level" }] }),
        thing("fake:3", { name: "Switched", room: "Kitchen", has: [on] }),
      ],
    });
    const opens = [...view.querySelectorAll('button[aria-haspopup="dialog"]')].map((one) => one.getAttribute("aria-label"));
    expect(opens).toEqual(["Open White", "Open Unsaid"]);
    // The name of one that does not open is no button.
    expect([...view.querySelectorAll(".home-card-open")].map((name) => name.closest(".home-card-name")?.textContent)).toEqual([
      "White",
      "Unsaid",
    ]);
  });

  it("say which of them only an admin switches, each way by itself", async () => {
    const on = [{ part: "1", trait: "onOff", value: true }] as const;
    const { switchOf, view } = await member({
      things: [
        plug("fake:1", { name: "Heater off", room: "Hall", holds: "heater" }),
        plug("fake:2", { name: "Heater on", room: "Hall", holds: "heater", has: [...on] }),
        plug("fake:3", { name: "Fridge", room: "Hall", holds: "alwaysOn", has: [...on] }),
        plug("fake:4", { name: "Something", room: "Hall" }),
      ],
    });
    expect(["Heater off", "Heater on", "Fridge", "Something"].map((name) => switchOf(name)?.disabled)).toEqual([true, false, true, true]);
    expect(view.textContent?.match(/Only an admin changes it/gu)).toHaveLength(3);
  });

  it("say so where there is none", async () => {
    expect((await member({ things: [] })).view.textContent).toContain("No light or plug is in a room of yours or everybody's yet.");
  });
});

describe("whose a room is", () => {
  const TAKERS: DeviceTakers = {
    accountsOn: true,
    people: [
      { id: "operator", name: "Ana" },
      { id: "p-sam", name: "Sam" },
    ],
  };
  const page = async (takers: DeviceTakers) => {
    const { client } = thingsOwner({ things: [thing("fake:1", { name: "Lamp", room: "Hall" })], rooms: ["Hall"] });
    const asked: unknown[] = [];
    let whose: ThingsList["rooms"][number]["whose"];
    const rooms: typeof client = {
      request: async (command, payload) => {
        const given = payload as { action?: string; whose?: string };
        if (given.action === "room") {
          asked.push(payload);
          whose = takers.people.find(({ id }) => id === given.whose);
        }
        const answer = (await client.request(command, payload)) as { ok: boolean; result?: ThingsList };
        return (
          answer.ok && answer.result?.rooms !== undefined
            ? { ...answer, result: { ...answer.result, rooms: [{ name: "Hall", ...(whose === undefined ? {} : { whose }) }] } }
            : answer
        ) as never;
      },
    };
    const view = await mountSettled(
      <InWorkspace client={rooms}>
        <HomeThings say={() => undefined} takers={takers} />
      </InWorkspace>,
    );
    return { view, asked, ...pageOf(view) };
  };

  it("is said by an admin, and stands on the room", async () => {
    const { asked, dialog, press, view } = await page(TAKERS);
    await press("Open Whose rooms are they?");
    await vi.waitFor(async () => {
      await settle();
      expect(view.querySelector("dialog")).not.toBeNull();
    });
    await pick(dialog().querySelector('[aria-label="Hall"]'), "p-sam");
    await settle();
    expect(asked).toEqual([{ action: "room", room: "Hall", whose: "p-sam" }]);
    expect(view.textContent).toContain("Sam's room: only they and admins switch it.");
  });

  it("is no question where nobody else has an account", async () => {
    expect((await page({ ...TAKERS, accountsOn: false })).view.textContent).not.toContain("Whose rooms");
  });
});

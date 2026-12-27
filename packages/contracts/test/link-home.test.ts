import { describe, expect, it } from "vitest";

import {
  DeviceHomeSchema,
  HOME_ALARMS_MAX,
  HOME_DOORS_MAX,
  HOME_READING_KINDS,
  HOME_ROOMS_MAX,
  LINK_HOME_PIECES_MAX,
  LinkServerMessageSchema,
  linkHomePieces,
} from "../src/index.js";

describe("a home as it is sent to a board", () => {
  it("is in as many pieces as a board takes, however much there is of it", () => {
    const at = 4_294_967_295;
    const name = (which: number): string => "щ".repeat(30) + String(which + 10);
    const home = DeviceHomeSchema.parse({
      kept: HOME_READING_KINDS,
      rooms: Array.from({ length: HOME_ROOMS_MAX }, (_, which) => ({
        name: name(which),
        picture: "room",
        temperature: -21.4,
        humidity: 48.5,
        co2: 30_000,
        noise: 38.2,
        lost: { temperature: at, humidity: at, co2: at, noise: at },
        who: "somebody",
        was: "1".repeat(96),
      })),
      doors: Array.from({ length: HOME_DOORS_MAX }, (_, which) => ({ name: name(which), window: true, open: false, lost: at })),
      alarms: Array.from({ length: HOME_ALARMS_MAX }, (_, which) => ({
        name: name(which),
        is: "smoke",
        state: "alarm",
        heard: at,
        since: at,
        battery: 100,
      })),
    });
    const pieces = linkHomePieces(home);
    expect(pieces.length).toBeLessThanOrEqual(LINK_HOME_PIECES_MAX);
    for (const piece of pieces) expect(LinkServerMessageSchema.safeParse(piece).success).toBe(true);
    expect(pieces.flatMap(({ rooms = [] }) => rooms)).toEqual(home.rooms);
    expect(pieces.flatMap(({ alarms = [] }) => alarms)).toEqual(home.alarms);
  });
});

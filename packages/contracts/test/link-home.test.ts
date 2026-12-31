import { describe, expect, it } from "vitest";

import {
  DeviceHomeSchema,
  HOME_ALARMS_MAX,
  HOME_DOORS_MAX,
  HOME_DRAWS_MAX,
  HOME_LIGHTS_MAX,
  HOME_OTHERS_SHOWN,
  HOME_READING_KINDS,
  HOME_ROOMS_SHOWN,
  HOME_TITLE_MAX,
  HOME_WATTS_MOST,
  LINK_HOME_PIECE_BYTES,
  LINK_HOME_PIECES_MAX,
  LinkServerMessageSchema,
  linkHomePieces,
  utf8Bytes,
  withoutOthers,
  withoutThings,
} from "../src/index.js";

describe("a home as it is sent to a board", () => {
  it.each(["щ", "字", "😀"])(
    "is in as many pieces as a board takes, and each no longer than it takes, however much there is of it: %s",
    (letter) => {
      const at = 4_294_967_295;
      const name = (which: number): string => "щ".repeat(30) + String(which + 10);
      const others = Array.from({ length: HOME_OTHERS_SHOWN }, (_, which) => `of:${"w".repeat(31)}${String(which)}` as const);
      const home = DeviceHomeSchema.parse({
        kept: [...HOME_READING_KINDS, ...others],
        measures: others.map((reading) => ({
          reading,
          title: letter.repeat(HOME_TITLE_MAX / letter.length),
          unit: letter.repeat(32 / letter.length),
        })),
        comfortable: { temperature: [19.5, 24.5], humidity: [30, 60] },
        rooms: Array.from({ length: HOME_ROOMS_SHOWN }, (_, which) => ({
          name: name(which),
          picture: "room",
          temperature: -21.4,
          humidity: 48.5,
          co2: 30_000,
          noise: 38.2,
          lost: { temperature: at, humidity: at, co2: at, noise: at },
          others: others.map((reading) => ({ reading, now: -999_900_000_000, digits: -8, lost: at })),
          comfortable: { temperature: [19.5, 24.5], humidity: [30, 60] },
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
        power: { watts: -HOME_WATTS_MOST, today: -9_999.99, usual: -9_999.99 },
        draws: Array.from({ length: HOME_DRAWS_MAX }, (_, which) => ({ name: name(which), watts: HOME_WATTS_MOST })),
        lightsIn: name(0),
        lights: Array.from({ length: HOME_LIGHTS_MAX }, (_, which) => ({ id: at - which, name: name(which), on: true, level: 100 })),
      });
      const pieces = linkHomePieces(home);
      expect(pieces.length).toBeLessThanOrEqual(LINK_HOME_PIECES_MAX);
      for (const piece of pieces) {
        expect(LinkServerMessageSchema.safeParse(piece).success).toBe(true);
        expect(utf8Bytes(JSON.stringify(piece))).toBeLessThanOrEqual(LINK_HOME_PIECE_BYTES);
      }
      expect(pieces.flatMap(({ measures = [] }) => measures)).toEqual(home.measures);
      expect(pieces.flatMap(({ lights = [] }) => lights)).toEqual(home.lights);
      // A board that says nothing of lights and meters takes twenty, and one from before there were other kinds sixteen.
      expect(linkHomePieces(withoutThings(home)).length).toBeLessThanOrEqual(20);
      expect(linkHomePieces(withoutOthers(withoutThings(home))).length).toBeLessThanOrEqual(16);
      expect(pieces.flatMap(({ rooms = [] }) => rooms)).toEqual(home.rooms);
      expect(pieces.flatMap(({ alarms = [] }) => alarms)).toEqual(home.alarms);
    },
  );
});

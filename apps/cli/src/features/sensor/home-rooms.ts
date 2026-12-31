// The parts of the home that an edit puts together, with nothing of a command line: a device's own page
// (`../device/home-part.ts`) edits by them too, and a device-only install has no plugin catalog for the command's file to reach.
import {
  HOME_ROOMS_MAX,
  HOME_THINGS_MAX,
  HomeNameSchema,
  keyedError,
  newPlace,
  NO_HOME,
  placeCalled,
  placesOf,
  withPlaces,
  type Home,
  type HomeComfortable,
  type HomePlaces,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

/** The room that a person means by `said`, by any of its names, and the home's rooms with it: a new one where there is none. */
export function roomIn({ rooms }: Pick<Home, "rooms">, said: string): { readonly name: string; readonly rooms: Home["rooms"] } {
  const name = said.trim();
  if (!HomeNameSchema.safeParse(name).success) throw keyedError("INVALID_INPUT", "error.home.badRoom");
  const there = placeCalled(rooms, name);
  if (there !== undefined) return { name: there.name, rooms };
  if (rooms.length >= HOME_ROOMS_MAX) throw keyedError("CONFLICT", "error.home.full", { most: String(HOME_ROOMS_MAX) });
  return { name, rooms: [...rooms, newPlace(rooms, name)] };
}

/** The home with its sensors as `edit` has them, and all else that is in it as it was. */
export function sensorsEdited(home: Home | undefined, edit: (places: HomePlaces) => HomePlaces): Home {
  const before = home ?? NO_HOME;
  const places = placesOf(before);
  const after = edit(places);
  if (after === places) return before;
  const next = withPlaces(before, after);
  if (next.things.length > HOME_THINGS_MAX) throw keyedError("CONFLICT", "error.home.manyThings", { most: String(HOME_THINGS_MAX) });
  return next;
}

/** Where nothing of it is said, no word that it was. */
const comfortSaid = (comfortable: HomeComfortable) => (Object.keys(comfortable).length === 0 ? {} : { comfortable });
type Comforts = Pick<Home, "rooms" | "comfortable">;
/**
 * The rooms, and what is comfortable in all of them, once that was said of the home or of one of its rooms. `isRange`: a range
 * was said just now, by which that room is from now on, and not outside.
 */
export function comfortableIn(
  { rooms, comfortable }: Comforts,
  room: string | undefined,
  said: { readonly comfortable: HomeComfortable; readonly outside: boolean | undefined; readonly isRange: boolean },
): Comforts {
  if (room === undefined) return { rooms, ...comfortSaid(said.comfortable) };
  return {
    ...definedOnly({ comfortable }),
    rooms: rooms.map((one) => {
      if (one.name !== room) return one;
      const { comfortable: _before, outside: was, ...rest } = one;
      const outside = said.outside ?? (said.isRange ? false : was === true);
      return { ...rest, ...comfortSaid(said.comfortable), ...(outside ? { outside } : {}) };
    }),
  };
}

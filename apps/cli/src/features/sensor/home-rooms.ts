// The parts of the home's settings that an edit puts together, with nothing of a command line: a device's own page
// (`../device/home-part.ts`) edits by them too, and a device-only install has no plugin catalog for the command's file to reach.
import { deviceKey, HomeNameSchema, keyedError, type HomeComfortable, type HomeSensors } from "@tavi/contracts";

/** Without the rooms that nothing is in any more. */
export const withoutEmpty = ({ rooms, sensors, ...rest }: HomeSensors): HomeSensors => ({
  ...rest,
  rooms: rooms.filter(({ name }) => sensors.some(({ room }) => room === name)),
  sensors,
});

/** The room that a person means by `said`, and the home's rooms with it: "balcony" is the "Balcony" there is, unless there are both. */
export function roomIn({ rooms }: HomeSensors, said: string): { readonly name: string; readonly rooms: HomeSensors["rooms"] } {
  const name = said.trim();
  if (!HomeNameSchema.safeParse(name).success) throw keyedError("INVALID_INPUT", "error.home.badRoom");
  const there = rooms.find((room) => room.name === name) ?? rooms.find((room) => deviceKey(room.name) === deviceKey(name));
  return there === undefined ? { name, rooms: [...rooms, { name }] } : { name: there.name, rooms };
}

/** Where nothing of it is said, no word that it was. */
const comfortSaid = (comfortable: HomeComfortable) => (Object.keys(comfortable).length === 0 ? {} : { comfortable });
/**
 * `home` with what is comfortable in it, or in one of its rooms. `isRange`: a range was said just now, by which that room is
 * from now on, and not outside.
 */
export function comfortableIn(
  home: HomeSensors,
  room: string | undefined,
  said: { readonly comfortable: HomeComfortable; readonly outside: boolean | undefined; readonly isRange: boolean },
): HomeSensors {
  if (room === undefined) {
    const { comfortable: _before, ...rest } = home;
    return { ...rest, ...comfortSaid(said.comfortable) };
  }
  return {
    ...home,
    rooms: home.rooms.map((one) => {
      if (one.name !== room) return one;
      const { comfortable: _before, outside: was, ...rest } = one;
      const outside = said.outside ?? (said.isRange ? false : was === true);
      return { ...rest, ...comfortSaid(said.comfortable), ...(outside ? { outside } : {}) };
    }),
  };
}

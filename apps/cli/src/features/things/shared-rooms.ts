import { isHousehold, type Home, type HomePlace } from "@tavi/contracts";

/**
 * Whose rooms are whose: what stands in a room of everybody's, or in none, is the household's, and what stands in one person's
 * room is there for them and for the admins alone.
 */

/** The rooms that are not `person`'s, who is no admin. One of somebody who `isHere` no more is everybody's again. */
export const closedRooms = ({ rooms }: Home, person: string, isHere: (principalId: string) => boolean): ReadonlySet<string> =>
  new Set(rooms.filter(({ whose }) => whose !== undefined && whose !== person && isHere(whose)).map(({ name }) => name));

export const withoutRooms = (home: Home, closed: ReadonlySet<string>): Home =>
  closed.size === 0
    ? home
    : {
        ...home,
        rooms: home.rooms.filter(({ name }) => !closed.has(name)),
        things: home.things.filter(({ room }) => room === undefined || !closed.has(room)),
      };

/** The home as `person` has it, who is no admin. */
export const homeFor = (home: Home, person: string, isHere: (principalId: string) => boolean): Home =>
  withoutRooms(home, closedRooms(home, person, isHere));

/** The home once its room `place` is `whose`: a person's, or everybody's. */
export const roomGiven = (home: Home, place: HomePlace, whose: string): Home => ({
  ...home,
  rooms: home.rooms.map((room) => {
    if (room.id !== place.id) return room;
    const { whose: _before, ...rest } = room;
    return isHousehold(whose) ? rest : { ...rest, whose };
  }),
});

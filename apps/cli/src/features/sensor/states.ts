import {
  HOME_ALARM_KINDS,
  homeFactOf,
  type HomeAlarmKind,
  type HomeSensorFact,
  type HomeSensors,
  type HomeStateKind,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { HomeLedger } from "@tavi/sensors";

import { statesOf, type KnownBoards } from "./boards.js";

const isOn = (fact: HomeSensorFact): boolean => ("open" in fact ? fact.open : "there" in fact ? fact.there : "on" in fact && fact.on);

/** A door, an alarm or a presence sensor of a device's own, as the home has it now. */
export interface StateNow {
  readonly board: string | null;
  readonly id: string;
  /** The home's sensor that it is (`boardSensorId`). */
  readonly sensor: string;
  readonly is: HomeStateKind;
  /** What a person calls it and where it is, of one they gave a place. */
  readonly name?: string;
  readonly room?: string;
  /** How long it may say nothing before it is not heard any more. */
  readonly silentMs: number;
  /** Its last word; absent where it said none since the owner started. */
  readonly said?: {
    readonly on: boolean;
    readonly sinceMs: number;
    readonly heardMs: number;
    /** It is not heard any more: how it is now is not known. */
    readonly lost: boolean;
  };
}

/** Its alarm sensors, and of these the ones that sound: one that did and then fell silent still does. */
export const isAlarmSensor = <One extends Pick<StateNow, "is">>(one: One): one is One & { readonly is: HomeAlarmKind } =>
  (HOME_ALARM_KINDS as readonly string[]).includes(one.is);
export const soundingOf = (states: readonly StateNow[]) => states.filter(isAlarmSensor).filter(({ said }) => said?.on === true);

/**
 * How each sensor of `deviceId` that says a state is at `nowMs` on the wall clock, by what a person approved of it. What
 * it says of who came and who left is not among them: that is kept with the reports of its board.
 */
export function statesNow(
  deviceId: string,
  boards: Pick<KnownBoards, "approved">,
  home: HomeSensors | undefined,
  ledger: Pick<HomeLedger, "now"> | undefined,
  nowMs: number,
): readonly StateNow[] {
  return statesOf(deviceId, boards).flatMap(({ board, id, sensor, is, silence }): StateNow[] => {
    if (silence === undefined) return [];
    const placed = home?.sensors.find((one) => one.sensor === sensor && homeFactOf(one.is) === homeFactOf(is));
    const now = ledger?.now(sensor, homeFactOf(is));
    const agoMs = (at: number): number => Math.max(0, nowMs - at);
    return [
      {
        board,
        id,
        sensor,
        // A person may say of a door that it is a window.
        is: placed?.is === "door" || placed?.is === "window" ? placed.is : is,
        ...definedOnly({ name: placed?.name, room: placed?.room }),
        silentMs: silence.silentMs,
        ...(now?.heardAt === undefined
          ? {}
          : { said: { on: isOn(now.fact), sinceMs: agoMs(now.sinceAt), heardMs: agoMs(now.heardAt), lost: now.lost } }),
      },
    ];
  });
}

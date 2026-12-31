import { BOARD_SENSOR_SOURCE, type DeviceSensorResult } from "@tavi/contracts";

import { decideSensor } from "./decide.js";
import { alarmKeys, openKey, worldDigest, worldSignals, type WorldSignal } from "./digest.js";
import { createHeldItems, type HeldItems } from "./held.js";
import { createHomeRecorder, type HomeRecorder } from "./history.js";
import { createHomeLedger, type HomeLedger } from "./home.js";
import { createSensorIngress, type SensorIngress } from "./ingress.js";
import { createKindLimiter, hardRuleOf, type HardRuleInput, type KindLimiter } from "./limits.js";
import { createQuietHabits } from "./quiet.js";
import { createWorldState, type StandingState, type WorldState } from "./world-state.js";

export * from "./decide.js";
export * from "./charts.js";
export * from "./digest.js";
export * from "./held.js";
export * from "./history.js";
export * from "./home.js";
export * from "./ingress.js";
export * from "./learn.js";
export * from "./limits.js";
export * from "./os/index.js";
export * from "./power-rules.js";
export * from "./presence-day.js";
export * from "./quiet.js";
export * from "./world-state.js";

/** What a sensor's observation does with no turn: a phrase or words said, and a chime. */
export type SensorEffect = Extract<DeviceSensorResult, { kind: "effect" }>;

/** An observation the decision model held until the person is free: what it would do, and what it was. */
export interface HeldSensor {
  readonly source: string;
  readonly confidence?: number;
  readonly effect: SensorEffect;
}

/**
 * One owner's sensors: the ingress every observation enters by, the world state it builds, how often each kind has
 * started something, and what the decision model holds until the person is free.
 */
export interface SensorHub {
  readonly ingress: SensorIngress;
  readonly world: WorldState;
  /** What each sensor of the home says that it is now, and when it was heard, for a page that shows them. */
  readonly home: HomeLedger;
  /** What its readings are, for the store to remember: of none until it is told which (`follow`). */
  readonly recorder: HomeRecorder;
  readonly limiter: KindLimiter;
  readonly held: HeldItems<HeldSensor>;
  /** The decision model (`decideSensor`), with the prior weights. */
  readonly decide: typeof decideSensor;
  /** The first hard rule that keeps an observation from acting now (`hardRuleOf`), against this hub's limiter. */
  readonly ruleOf: (input: HardRuleInput) => ReturnType<typeof hardRuleOf>;
  /** The world state's one line for Home's step note (`worldDigest`), now. */
  readonly digest: () => string | undefined;
  /** What the heartbeat should hear of the world state now (`worldSignals`). */
  readonly signals: () => readonly WorldSignal[];
  /**
   * How the keys begin of the signals that are not over, though `signals` has them no more: when an alarm began, or how
   * long a door is open, is counted anew once the owner starts again, and of a sensor that is not heard nothing is known.
   */
  readonly unsettled: () => readonly string[];
}

/**
 * How the doors and the alarms of the owner's own devices stand, by what the home has of them. A door that is not heard
 * is neither open nor closed; an alarm that sounded stays one until its sensor says that it is over.
 */
const standingOf = (home: Pick<HomeLedger, "of">): readonly StandingState[] =>
  home.of(BOARD_SENSOR_SOURCE).flatMap(({ sensor: source, fact, lost, sinceMs }): StandingState[] => {
    if (fact.is === "contact") return lost ? [] : [{ source, kind: fact.open ? "contact.opened" : "contact.closed", sinceMs }];
    return "on" in fact && fact.on ? [{ source, kind: `safety.${fact.is}`, sinceMs }] : [];
  });

/** `SensorHub.unsettled`: of an alarm that sounds, of a door that is open, and of the owner's own devices what may be so. */
const unsettledOf = ({ ambient }: ReturnType<WorldState["snapshot"]>, home: Pick<HomeLedger, "of" | "unheard">): readonly string[] => {
  const own = home.of(BOARD_SENSOR_SOURCE);
  const heard = new Set(own.map(({ sensor, fact }) => `${sensor} ${fact.is}`));
  return [
    ...ambient.sounding.map(({ kind, source }) => alarmKeys(kind, source)),
    ...ambient.open.map(openKey),
    // Its last word was that it is open.
    ...own.flatMap(({ sensor, fact, lost }) => (lost && fact.is === "contact" && fact.open ? [openKey(sensor)] : [])),
    ...home
      .unheard(BOARD_SENSOR_SOURCE)
      .filter(({ sensor, is }) => !heard.has(`${sensor} ${is}`))
      .map(({ sensor, is }) => (is === "contact" ? openKey(sensor) : alarmKeys(`safety.${is}`, sensor))),
  ];
};

export function createSensorHub(options: { readonly monotonicMs: () => number; readonly wallMs?: () => number }): SensorHub {
  const limiter = createKindLimiter();
  const quiet = createQuietHabits();
  const recorder = createHomeRecorder({ ...options, quiet });
  const home = createHomeLedger({ ...options, quiet, recorder });
  const world = createWorldState({
    ...options,
    standing: () => standingOf(home),
    unheard: () => home.unheard(BOARD_SENSOR_SOURCE).map(({ sensor: source, is }) => ({ source, is })),
  });
  return {
    ingress: createSensorIngress(options),
    world,
    home,
    recorder,
    limiter,
    held: createHeldItems<HeldSensor>(),
    decide: decideSensor,
    ruleOf: (input) => hardRuleOf(limiter, input),
    digest: () => worldDigest(world.snapshot()),
    signals: () => worldSignals(world.snapshot(), options.monotonicMs()),
    unsettled: () => unsettledOf(world.snapshot(), home),
  };
}

import {
  DISPLAY_CATALOG,
  DISPLAY_COLORS,
  DISPLAY_FACES,
  DISPLAY_POINTERS,
  DISPLAY_SCRIPTS,
  DISPLAY_SHAPES,
  DISPLAY_UPDATES,
} from "./display.js";
import { FAULT_LEVELS } from "./device-faults.js";
import { DEVICE_ARRANGES, DEVICE_LIGHTS, DEVICE_PAGE_HOLDS_MAX, DEVICE_PAGE_ID_MAX } from "./device-pages.js";
import type { SettingLevel } from "./device-settings.js";
import { EMBODIMENT_LIFECYCLES } from "./embodiment.js";
import { HOME_CHART_DAYS } from "./home-charts.js";

/**
 * What a board may say it is made of, in the shape of the standard for home devices: a board is a list of parts, a part is
 * of one or more types, and a type is a set of clusters, each with attributes, commands and events of its own number.
 *
 * Two kinds stand in one table. The standard's own are those of its elements that a board of Tavi's may use, by the names
 * and the numbers of matter.js's model (a test beside the Matter server holds every row to it). Tavi's are what the standard has nothing
 * for, in the range it leaves to a maker, under the vendor id it keeps for tests.
 *
 * A manifest says names and the wire says numbers; this table holds both, and `docs/schemas/clusters.json` is it for the
 * other languages. Nothing here is a word for a person: what a setting or a tool is called is the server's to say.
 */

/** Tavi's clusters are this and a number from `FC00`. On Tavi's own link the number is only a number. */
const TAVI = 0xfff1_0000;
/** The first number of a cluster that a board defines itself, and how many it may define. */
export const OWN_CLUSTER_FIRST = TAVI + 0xfc80;
export const OWN_CLUSTERS_MAX = 4;
/** Fields from this number on are Tavi's own, in a command or an event of the standard's. */
export const TAVI_FIELD_FIRST = 64;

/**
 * How a number of the wire is told: as it is; hundredths, thousandths or millionths of the unit; half percents; a level of
 * 254 steps, as percent; or the standard's logarithmic scale of light, as lux.
 */
export const CLUSTER_SCALES = ["one", "centi", "milli", "micro", "half", "level", "light"] as const;
export type ClusterScale = (typeof CLUSTER_SCALES)[number];

/** What is measured: one of `ENV_QUANTITIES` where one fits; else a name in the same form. */
export const QUANTITY_FORM = "^[a-z][A-Za-z0-9]{0,31}$";
/** A unit as UCUM writes it (`Cel`, `%`, `m/s2`, `[degF]`): its characters, and none that could open a tag. */
export const UNIT_FORM = "^[A-Za-z0-9%'\"*+\\-./()[\\]{}^_#]{1,16}$";

/** A value: what form it has, and what it may be. An `enum` goes over the wire as its place in `values`, but where `numbers` says other ones. */
export interface ClusterValue {
  readonly type: "boolean" | "integer" | "number" | "enum" | "text" | "list";
  readonly values?: readonly string[];
  readonly numbers?: readonly number[];
  /** Of a list: what each of it is. */
  readonly of?: "enum" | "integer" | "entry";
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly scale?: ClusterScale;
  /** Of a text that is a name and no words: its form, as a pattern. */
  readonly form?: string;
}
export interface ClusterAttribute extends ClusterValue {
  readonly id: number;
  /** A manifest says it once and for all, and it is not sent. */
  readonly fixed?: true;
  /** There only where a manifest names it. */
  readonly optional?: true;
  /** Who may set it from afar; absent for what is only read. */
  readonly level?: SettingLevel;
  readonly default?: number | boolean | string;
  /** Its plain name, where people and models set it. */
  readonly word?: string;
}
export interface ClusterField extends ClusterValue {
  readonly id: number;
  readonly optional?: true;
  /** Its plain name, where a model fills it in. */
  readonly word?: string;
  /** Its value is one of what this attribute of the same cluster lists now. */
  readonly from?: string;
}
export interface ClusterCommand {
  readonly id: number;
  readonly optional?: true;
  /** Its plain name, where it is a tool that a chat may call. */
  readonly word?: string;
  readonly does?: "read" | "write" | "gesture" | "move";
  /** Twice is no other than once. */
  readonly again?: true;
  readonly cancel?: true;
  /** How long it may take; with `for`, that long after the seconds which that field gives. */
  readonly maxMs?: number;
  readonly for?: string;
  readonly fields?: Readonly<Record<string, ClusterField>>;
}
export interface ClusterEvent {
  readonly id: number;
  readonly optional?: true;
  readonly fields?: Readonly<Record<string, ClusterField>>;
}
export interface Cluster {
  readonly id: number;
  readonly attributes?: Readonly<Record<string, ClusterAttribute>>;
  readonly commands?: Readonly<Record<string, ClusterCommand>>;
  readonly events?: Readonly<Record<string, ClusterEvent>>;
  /** What the standard wants of whoever has the cluster and no board says: the server does, to another system. */
  readonly supplied?: readonly string[];
}

const measured = (id: number, unit: string, scale: ClusterScale, [min, max]: readonly [number, number]): Cluster => ({
  id,
  attributes: {
    MeasuredValue: { ...{ id: 0, type: "integer", unit, scale }, min, max },
    MinMeasuredValue: { ...{ id: 1, type: "integer", unit, scale, fixed: true, optional: true }, min, max },
    MaxMeasuredValue: { ...{ id: 2, type: "integer", unit, scale, fixed: true, optional: true }, min, max },
  },
});
const hour = { type: "integer", min: 0, max: 23, unit: "h", level: "preference", optional: true } as const;
const hold = { type: "integer", step: 1, unit: "s", level: "behaviour", optional: true } as const;

/** The standard's, by its own names. */
export const STANDARD_CLUSTERS = {
  OnOff: {
    id: 6,
    attributes: { OnOff: { id: 0, type: "boolean" } },
    commands: {
      Off: { id: 0, word: "turn_off", does: "write", again: true, maxMs: 5_000 },
      On: { id: 1, word: "turn_on", does: "write", again: true, maxMs: 5_000 },
    },
    supplied: [
      "Toggle",
      "OffWithEffect",
      "OnWithRecallGlobalScene",
      "OnWithTimedOff",
      "GlobalSceneControl",
      "OnTime",
      "OffWaitTime",
      "StartUpOnOff",
    ],
  },
  // `set` of the level stands for the standard's command that moves to it, which a board need not have.
  LevelControl: {
    id: 8,
    attributes: {
      CurrentLevel: {
        id: 0,
        type: "integer",
        min: 0,
        max: 254,
        unit: "%",
        scale: "level",
        default: 254,
        level: "preference",
        word: "brightness",
      },
    },
    supplied: [
      ...["MoveToLevel", "Move", "Step", "Stop", "MoveToLevelWithOnOff", "MoveWithOnOff", "StepWithOnOff", "StopWithOnOff"],
      ...["OnLevel", "Options"],
    ],
  },
  PowerSource: {
    id: 47,
    attributes: {
      WiredCurrentType: { id: 5, type: "enum", values: ["AC", "DC"], fixed: true, optional: true },
      BatVoltage: { id: 11, type: "integer", min: 0, max: 60_000, unit: "V", scale: "milli", optional: true },
      BatPercentRemaining: { id: 12, type: "integer", min: 0, max: 200, unit: "%", scale: "half", optional: true },
      BatChargeState: {
        ...{ id: 26, type: "enum", optional: true },
        values: ["Unknown", "IsCharging", "IsAtFullCharge", "IsNotCharging"],
      },
    },
    supplied: ["Status", "Order", "Description", "EndpointList"],
  },
  GeneralDiagnostics: {
    id: 51,
    attributes: { UpTime: { id: 2, type: "integer", min: 0, max: 4_294_967_295, unit: "s" } },
    supplied: [
      ...["NetworkInterfaces", "RebootCount", "TestEventTriggersEnabled", "DeviceLoadStatus", "BootReason"],
      ...["TestEventTrigger", "TimeSnapshot", "TimeSnapshotResponse"],
    ],
  },
  TimeSynchronization: {
    id: 56,
    commands: {
      // The standard's time is in microseconds of its own epoch; on Tavi's link it is seconds since 1970, which 32 bits hold.
      SetUtcTime: {
        id: 0,
        fields: {
          UtcTime: { id: 0, type: "integer", min: 0, max: 4_294_967_295, unit: "s" },
          OffsetMin: { id: 64, type: "integer", min: -720, max: 840, unit: "min" },
          Language: { id: 65, type: "text", max: 8, optional: true },
        },
      },
    },
    supplied: ["UtcTime", "Granularity", "TimeFailure"],
  },
  Switch: {
    id: 59,
    events: {
      InitialPress: { id: 1, fields: { NewPosition: { id: 0, type: "integer", min: 0, max: 255 } } },
      ShortRelease: {
        id: 3,
        fields: {
          PreviousPosition: { id: 0, type: "integer", min: 0, max: 255 },
          HeldMs: { id: 64, type: "integer", min: 0, max: 4_294_967_295, unit: "ms" },
        },
      },
    },
    supplied: ["NumberOfPositions", "CurrentPosition"],
  },
  BooleanState: { id: 69, attributes: { StateValue: { id: 0, type: "boolean" } } },
  IcdManagement: {
    id: 70,
    attributes: { IdleModeDuration: { id: 0, type: "integer", min: 1, max: 64_800, unit: "s", fixed: true } },
    supplied: ["ActiveModeDuration", "ActiveModeThreshold"],
  },
  ValveConfigurationAndControl: {
    id: 129,
    commands: {
      Open: {
        ...{ id: 0, word: "water", does: "write", cancel: true, maxMs: 5_000, for: "OpenDuration" },
        fields: { OpenDuration: { id: 0, type: "integer", min: 1, max: 3_600, unit: "s", word: "seconds" } },
      },
    },
    supplied: ["Close", "OpenDuration", "DefaultOpenDuration", "RemainingDuration", "CurrentState", "TargetState"],
  },
  ElectricalPowerMeasurement: {
    id: 144,
    attributes: { ActivePower: { id: 8, type: "integer", unit: "W", scale: "milli" } },
    supplied: ["PowerMode", "NumberOfMeasurementTypes", "Accuracy"],
  },
  ElectricalEnergyMeasurement: {
    id: 145,
    attributes: { CumulativeEnergyImported: { id: 1, type: "integer", unit: "kWh", scale: "micro" } },
    supplied: ["Accuracy"],
  },
  Messages: {
    id: 151,
    commands: {
      PresentMessagesRequest: {
        id: 0,
        fields: {
          MessageId: { id: 0, type: "text", max: 32 },
          Priority: { id: 1, type: "enum", values: ["Low", "Medium", "High", "Critical"], optional: true },
          StartTime: { id: 3, type: "integer", min: 0, max: 4_294_967_295, optional: true },
          Duration: { id: 4, type: "integer", min: 1, max: 600, unit: "s", optional: true },
          MessageText: { id: 5, type: "text", max: 256, optional: true },
          Kind: { id: 64, type: "enum", values: ["ask", "careful", "set", "undone", "app", "remind"] },
          Note: { id: 65, type: "text", max: 80, optional: true },
        },
      },
      CancelMessagesRequest: { id: 1, fields: { MessageIds: { id: 0, type: "text", max: 32 } } },
    },
    events: {
      MessageComplete: {
        id: 2,
        fields: {
          MessageId: { id: 0, type: "text", max: 32 },
          ResponseId: { id: 1, type: "enum", values: ["done", "later", "yes", "no"], numbers: [1, 2, 3, 4] },
        },
      },
    },
    supplied: ["Messages", "ActiveMessageIds", "MessageQueued", "MessagePresented"],
  },
  SmokeCoAlarm: {
    id: 92,
    attributes: {
      SmokeState: { id: 1, type: "enum", values: ["Normal", "Warning", "Critical"], optional: true },
      CoState: { id: 2, type: "enum", values: ["Normal", "Warning", "Critical"], optional: true },
    },
    supplied: [
      ...["ExpressedState", "BatteryAlert", "TestInProgress", "HardwareFaultAlert", "EndOfServiceAlert"],
      ...["LowBattery", "HardwareFault", "EndOfService", "SelfTestComplete", "AllClear"],
    ],
  },
  DoorLock: {
    id: 257,
    commands: {
      UnlockWithTimeout: {
        ...{ id: 3, word: "unlock", does: "write", cancel: true, maxMs: 3_000, for: "Timeout" },
        fields: { Timeout: { id: 0, type: "integer", min: 1, max: 3_600, unit: "s", word: "seconds" } },
      },
    },
    supplied: [
      ...["LockState", "LockType", "ActuatorEnabled", "OperatingMode", "SupportedOperatingModes"],
      ...["LockDoor", "UnlockDoor", "DoorLockAlarm", "LockOperation", "LockOperationError"],
    ],
  },
  IlluminanceMeasurement: measured(0x400, "lx", "light", [0, 0xfffe]),
  TemperatureMeasurement: measured(0x402, "Cel", "centi", [-27_315, 0x7fff]),
  PressureMeasurement: measured(0x403, "hPa", "one", [-0x7fff, 0x7fff]),
  RelativeHumidityMeasurement: measured(0x405, "%", "centi", [0, 10_000]),
  OccupancySensing: {
    id: 0x406,
    attributes: { Occupancy: { id: 0, type: "integer", min: 0, max: 1 } },
    supplied: ["OccupancySensorType", "OccupancySensorTypeBitmap"],
  },
  CarbonDioxideConcentrationMeasurement: {
    id: 0x40d,
    attributes: {
      MeasuredValue: { id: 0, type: "number", min: 0, unit: "[ppm]", scale: "one" },
      MinMeasuredValue: { id: 1, type: "number", min: 0, unit: "[ppm]", scale: "one", fixed: true, optional: true },
      MaxMeasuredValue: { id: 2, type: "number", min: 0, unit: "[ppm]", scale: "one", fixed: true, optional: true },
    },
    supplied: ["MeasurementUnit", "MeasurementMedium"],
  },
  SoilMeasurement: {
    id: 0x430,
    attributes: { SoilMoistureMeasuredValue: { id: 1, type: "integer", min: 0, max: 100, unit: "%", scale: "one" } },
    supplied: ["SoilMoistureMeasurementLimits"],
  },
} as const satisfies Readonly<Record<string, Cluster>>;

/** Those of its values that others check too: apart from the table, which a page that reads no manifest does not carry. */
export const BOARD_CHANNELS = ["speech", "screen", "text", "none"] as const;
export const HEARING_TRIGGERS = ["push", "wake", "open"] as const;
export const SCREEN_OVERFLOWS = ["truncate", "page", "scroll"] as const;
export const MOVE_KINDS = ["head", "base", "arm"] as const;

const fixed = { fixed: true } as const;
const fixedIfAny = { fixed: true, optional: true } as const;
const preference = { level: "preference", optional: true } as const;
/** Tavi's own, each `FC00` and its number. */
export const TAVI_CLUSTERS = {
  /** What every board says of itself, on part 0. */
  Board: {
    id: TAVI + 0xfc01,
    attributes: {
      /** Whether it can be reached at any time, sleeps between two words (`IcdManagement` says how long), or comes and goes, as what is in a car does. */
      Reach: { id: 0, type: "enum", values: ["always", "sleeps", "comes"], default: "always", ...fixed },
      /** How it answers a person: it speaks, it shows, it is typed to, or it has no answer of its own. */
      Channel: { id: 1, type: "enum", values: BOARD_CHANNELS, ...fixedIfAny },
      Rssi: { id: 2, type: "integer", min: -127, max: 0, unit: "dBm" },
      HeapFree: { id: 3, type: "integer", min: 0, max: 4_294_967_295, unit: "By" },
      TempC: { id: 4, type: "number", min: -40, max: 125, unit: "Cel" },
      /** How many boards on a cable it carries the lines of. */
      Carries: { id: 5, type: "integer", min: 1, max: 8, ...fixedIfAny },
    },
    commands: {
      /** Stops everything that moves or sounds. */
      Stop: { id: 0, word: "stop", does: "write", again: true, maxMs: 2_000, optional: true },
      /** What the household calls it, said at each connect and after a rename. */
      Named: {
        id: 1,
        fields: {
          Handle: { id: 0, type: "text", max: 24 },
          Name: { id: 1, type: "text", max: 40, optional: true },
          Area: { id: 2, type: "text", max: 40, optional: true },
        },
      },
    },
    events: {
      /** It is being reset: it erases what the household gave it, and is new again. */
      Leaving: { id: 0 },
    },
  },
  Speech: {
    id: TAVI + 0xfc02,
    attributes: {
      RateHz: { id: 0, type: "integer", min: 16_000, max: 16_000, unit: "Hz", default: 16_000, ...fixed },
      /** `half`: it does not hear while it speaks. */
      Duplex: { id: 1, type: "enum", values: ["half", "full"], ...fixed },
      RoomNoise: { id: 2, type: "enum", values: ["quiet", "normal", "loud"], default: "normal", word: "room_noise", ...preference },
    },
    commands: { Hush: { id: 1 } },
  },
  Hearing: {
    id: TAVI + 0xfc03,
    attributes: {
      Mics: { id: 0, type: "integer", min: 1, max: 16, default: 1, ...fixed },
      RateHz: { id: 1, type: "integer", min: 16_000, max: 16_000, unit: "Hz", default: 16_000, ...fixed },
      /** What opens its microphone: a press, a wake word it hears itself, or nothing (it is always open). */
      Trigger: { id: 2, type: "enum", values: HEARING_TRIGGERS, ...fixed },
      /** Whether the board takes its own speaker's sound out of what it hears. */
      Echo: { id: 3, type: "enum", values: ["board", "none"], ...fixed },
      /** The wake word that it hears itself. */
      Word: { id: 4, type: "text", max: 32, ...fixedIfAny },
      /** Its mute switch, which is moved at the board and nowhere else. */
      Muted: { id: 5, type: "boolean", optional: true },
    },
    commands: { Listen: { id: 0, fields: { On: { id: 0, type: "boolean" } } } },
    events: {
      Woke: { id: 0, optional: true, fields: { Turn: { id: 0, type: "integer", min: 0, max: 4_294_967_295 } } },
      TurnEnded: { id: 1, fields: { Turn: { id: 0, type: "integer", min: 0, max: 4_294_967_295 } } },
      /** Where a sound came from, and what sound it was: of a device with an agent of its own, which tells the owner itself. */
      Direction: { id: 2, optional: true },
      Heard: { id: 3, optional: true },
    },
  },
  Screen: {
    id: TAVI + 0xfc04,
    attributes: {
      Width: { id: 0, type: "integer", min: 1, max: 8_192, ...fixed },
      Height: { id: 1, type: "integer", min: 1, max: 8_192, ...fixed },
      WidthMm: { id: 2, type: "number", min: 0.1, max: 10_000, unit: "mm", ...fixedIfAny },
      Shape: { id: 3, type: "enum", values: DISPLAY_SHAPES, default: "rect", ...fixed },
      Colour: { id: 4, type: "enum", values: DISPLAY_COLORS, ...fixed },
      Update: { id: 5, type: "enum", values: DISPLAY_UPDATES, default: "fast", ...fixed },
      Pointer: { id: 6, type: "enum", values: DISPLAY_POINTERS, default: "none", ...fixed },
      Buttons: { id: 7, type: "integer", min: 0, max: 16, default: 0, ...fixed },
      Face: { id: 8, type: "enum", values: DISPLAY_FACES, default: "none", ...fixed },
      MouthShapes: { id: 9, type: "boolean", ...fixedIfAny },
      Lines: { id: 10, type: "integer", min: 1, max: 32, ...fixed },
      Columns: { id: 11, type: "integer", min: 4, max: 200, ...fixed },
      Scripts: { id: 12, type: "list", of: "enum", values: DISPLAY_SCRIPTS, ...fixed },
      /** Every size it draws text at, smallest first: its height, its lines and its columns, one after another. */
      Sizes: { id: 13, type: "list", of: "integer", min: 1, max: 1_000, ...fixedIfAny },
      Shows: { id: 14, type: "list", of: "enum", values: DISPLAY_CATALOG, ...fixed },
      /** It takes the text size and the night's light that the owner chose. */
      TakesPrefs: { id: 15, type: "boolean", ...fixedIfAny },
      /** It draws for itself: a screen's own frames are carried to it by `line`. */
      Draws: { id: 16, type: "boolean", ...fixedIfAny },
      /** What it does with what it does not hold. */
      Overflow: { id: 17, type: "enum", values: SCREEN_OVERFLOWS, ...fixedIfAny },
      Turned: { id: 20, type: "integer", min: 0, max: 270, step: 90, default: 0, unit: "deg", word: "turned", ...preference },
      NightLevel: { id: 21, type: "integer", min: 3, max: 30, default: 3, unit: "%", word: "brightness_night", ...preference },
      NightFrom: { id: 22, default: 22, word: "night_from", ...hour },
      NightUntil: { id: 23, default: 7, word: "night_until", ...hour },
      DimAfter: { id: 24, type: "integer", min: 1, max: 60, default: 1, unit: "min", word: "dim_after", ...preference },
      DarkAfter: { id: 25, type: "integer", min: 1, max: 120, default: 10, unit: "min", word: "dark_after", ...preference },
    },
  },
  Pages: {
    id: TAVI + 0xfc05,
    attributes: {
      /** What it draws of what it is told: the short form of a reply, numbers kept in view, the home, its lights and what it draws, what Tavi has no word for, and a reply to words typed there. */
      Fills: { id: 0, type: "list", of: "enum", values: ["brief", "live", "home", "things", "any", "replies"], ...fixedIfAny },
      /** How many things one asked-for page of it holds: with none, it has no such pages. */
      Holds: { id: 1, type: "integer", min: 1, max: DEVICE_PAGE_HOLDS_MAX, ...fixedIfAny },
      ShowsAnswers: { id: 2, type: "boolean", default: true, level: "behaviour", optional: true, word: "shows_answers" },
      ShowsPrices: { id: 3, type: "boolean", default: true, word: "shows_prices", ...preference },
      Tenths: { id: 4, type: "boolean", default: false, word: "tenths", ...preference },
      AnswerStays: {
        id: 5,
        type: "enum",
        values: ["s10", "s20", "s60", "until_press"],
        default: "s20",
        word: "answer_stays",
        ...preference,
      },
    },
    events: {
      /** Words that a person typed there, for a turn. */
      Typed: {
        id: 0,
        optional: true,
        fields: {
          Id: { id: 0, type: "integer", min: 0, max: 4_294_967_295 },
          Text: { id: 1, type: "text", max: 512 },
          Language: { id: 2, type: "text", max: 8, optional: true },
        },
      },
      /** The chart of a reading was opened: its pieces say `Id`. */
      Opened: {
        id: 1,
        optional: true,
        fields: {
          Id: { id: 0, type: "integer", min: 0, max: 4_294_967_295 },
          Room: { id: 1, type: "text", max: 64 },
          Reading: { id: 2, type: "text", max: 32 },
          Ago: { id: 3, type: "integer", min: 0, max: HOME_CHART_DAYS - 1, unit: "d" },
        },
      },
      /** What is looked at now. */
      Seen: {
        id: 2,
        optional: true,
        fields: {
          Things: { id: 0, type: "list", of: "integer", min: 1, max: DEVICE_PAGE_ID_MAX },
          Light: { id: 1, type: "enum", values: DEVICE_LIGHTS },
          Home: { id: 2, type: "list", of: "entry", optional: true },
        },
      },
      /** What a person did with the pages there. */
      Arranged: {
        id: 3,
        optional: true,
        fields: {
          Do: { id: 0, type: "enum", values: DEVICE_ARRANGES },
          Page: { id: 1, type: "integer", min: 1, max: DEVICE_PAGE_ID_MAX, optional: true },
          Thing: { id: 2, type: "integer", min: 1, max: DEVICE_PAGE_ID_MAX, optional: true },
          With: { id: 3, type: "integer", min: 1, max: DEVICE_PAGE_ID_MAX, optional: true },
        },
      },
      /** One of the home's lights was switched there. */
      Switched: {
        id: 4,
        optional: true,
        fields: { Light: { id: 0, type: "integer", min: 1, max: 4_294_967_295 }, On: { id: 1, type: "boolean" } },
      },
    },
  },
  /** One part a camera. */
  Look: {
    id: TAVI + 0xfc06,
    attributes: {
      Width: { id: 0, type: "integer", min: 16, max: 4_096, ...fixedIfAny },
      Height: { id: 1, type: "integer", min: 16, max: 4_096, ...fixedIfAny },
      MaxEdge: { id: 2, type: "integer", min: 64, max: 4_096, ...fixedIfAny },
      Fps: { id: 3, type: "integer", min: 1, max: 30, ...fixedIfAny },
      FovDeg: { id: 4, type: "number", min: 1, max: 360, unit: "deg", ...fixedIfAny },
      /** Which way it points on the device. */
      Facing: { id: 5, type: "enum", values: ["front", "back", "up", "down"], ...fixedIfAny },
      /** How its picture is turned before it is sent, clockwise. */
      Rotation: { id: 6, type: "integer", min: 0, max: 270, step: 90, unit: "deg", ...fixedIfAny },
      /** It has a shutter that a person closes by hand. */
      Shutter: { id: 7, type: "boolean", ...fixedIfAny },
    },
    commands: {
      Look: { id: 0, fields: { Look: { id: 0, type: "integer", min: 0, max: 4_294_967_295 } } },
      Stream: { id: 1, fields: { Fps: { id: 0, type: "integer", min: 0, max: 30 } } },
    },
    events: {
      /** What it saw, and that the scene is another: of a device with an agent of its own. */
      Objects: { id: 0, optional: true },
      SceneChanged: { id: 1, optional: true },
    },
  },
  Move: {
    id: TAVI + 0xfc07,
    attributes: {
      Kind: { id: 0, type: "enum", values: MOVE_KINDS, ...fixed },
      /** The goals it takes of itself; an arm has none, and is moved by poses. */
      Goals: { id: 1, type: "list", of: "enum", values: ["look_at", "turn", "move"], ...fixedIfAny },
      /** The time it says it stops within. */
      StopMs: { id: 2, type: "integer", min: 0, max: 60_000, unit: "ms", ...fixedIfAny },
      /** It detects people and animals by itself. */
      DetectsPeople: { id: 3, type: "boolean", ...fixedIfAny },
      /** A motion controller's own lines are carried to it by `line`. */
      Lines: { id: 4, type: "boolean", ...fixedIfAny },
      /** For how many seconds it gives notice itself before it moves, with a light or a sound that nobody there can miss. */
      WarnS: { id: 6, type: "integer", min: 1, max: 60, unit: "s", ...fixedIfAny },
      /** How far it goes at most, from straight ahead or at once. */
      PanDeg: { id: 7, type: "number", min: 0, max: 180, unit: "deg", ...fixedIfAny },
      TiltDeg: { id: 8, type: "number", min: 0, max: 90, unit: "deg", ...fixedIfAny },
      TurnDeg: { id: 9, type: "number", min: 0, max: 180, unit: "deg", ...fixedIfAny },
      MoveCm: { id: 10, type: "number", min: 0, max: 500, unit: "cm", ...fixedIfAny },
      Poses: { id: 5, type: "list", of: "entry", max: 64, optional: true },
    },
    commands: {
      Pose: {
        ...{ id: 0, word: "pose", does: "move", cancel: true, maxMs: 30_000, optional: true },
        fields: { Name: { id: 0, type: "text", max: 32, word: "name", from: "Poses" } },
      },
      Gripper: {
        ...{ id: 1, word: "gripper", does: "move", cancel: true, maxMs: 10_000, optional: true },
        fields: { Open: { id: 0, type: "integer", min: 0, max: 100, unit: "%", word: "open" } },
      },
    },
  },
  /** A number with a unit, for which the standard has no cluster: one part a measurement. */
  Measure: {
    id: TAVI + 0xfc08,
    attributes: {
      Value: { id: 0, type: "number" },
      Quantity: { id: 1, type: "text", max: 32, form: QUANTITY_FORM, ...fixed },
      Unit: { id: 2, type: "text", max: 16, form: UNIT_FORM, ...fixed },
      Min: { id: 3, type: "number", ...fixedIfAny },
      Max: { id: 4, type: "number", ...fixedIfAny },
      Step: { id: 5, type: "number", ...fixedIfAny },
    },
  },
  /** Beside any measurement: how often it is measured. */
  Sampling: {
    id: TAVI + 0xfc09,
    attributes: {
      /** The least and the most time between two reports. */
      Within: { id: 0, type: "list", of: "integer", min: 1, max: 86_400, unit: "s", ...fixedIfAny },
      /** The part whose `Every` is this one's too. */
      With: { id: 1, type: "text", max: 24, ...fixedIfAny },
      Every: { id: 2, type: "integer", min: 1, max: 86_400, default: 600, unit: "s", word: "measure_every", ...preference },
      /** What a person has added to what its sensor says, in its unit. */
      Offset: { id: 3, type: "number", min: -10, max: 10, step: 0.1, default: 0, level: "behaviour", optional: true, word: "offset" },
    },
    commands: { Now: { id: 0, word: "measure_now", does: "read", maxMs: 10_000, optional: true } },
  },
  /** The status light and its like. */
  Cue: {
    id: TAVI + 0xfc0a,
    attributes: {
      /** One of its lights says that a person's yes is waited for. */
      Confirms: { id: 0, type: "boolean", default: false, ...fixed },
      Shown: { id: 1, type: "boolean", default: true, word: "status_light", ...preference },
      Level: { id: 2, type: "integer", min: 10, max: 100, default: 100, unit: "%", word: "light_level", ...preference },
      Colours: { id: 3, type: "enum", values: ["blue", "green", "violet"], default: "blue", word: "colours", ...preference },
      Fade: { id: 4, type: "enum", values: ["off", "slow", "normal", "quick"], default: "normal", word: "fade", ...preference },
      /** It is told what the device is doing. A light with none of that says only how its board is. */
      Follows: { id: 5, type: "boolean", default: true, ...fixed },
    },
    commands: {
      Cue: {
        id: 0,
        fields: { Cue: { id: 0, type: "enum", values: EMBODIMENT_LIFECYCLES }, Confirm: { id: 1, type: "boolean" } },
      },
    },
  },
  SetupButton: {
    id: TAVI + 0xfc0b,
    attributes: {
      TapDoes: {
        id: 0,
        type: "enum",
        values: ["check", "nothing"],
        default: "check",
        level: "behaviour",
        optional: true,
        word: "setup_tap_does",
      },
      HoldDoes: {
        ...{ id: 1, type: "enum", level: "behaviour", optional: true, word: "setup_hold_does" },
        ...{ values: ["new_network", "nothing"], default: "new_network" },
      },
      HoldS: { id: 2, min: 3, max: 10, default: 5, word: "setup_hold", ...hold },
      ResetHoldS: { id: 3, min: 12, max: 30, default: 15, word: "reset_hold", ...hold },
      OffHoldS: { id: 4, min: 3, max: 10, default: 5, word: "off_hold", ...hold },
    },
  },
  /** A radar, a range finder, a floor sensor, a motion unit: its samples go as `sensor`. */
  Sensing: {
    id: TAVI + 0xfc0c,
    attributes: {
      Family: { id: 0, type: "enum", values: ["presence", "range", "floor", "motion"], ...fixed },
      RateHz: { id: 1, type: "number", min: 0.01, max: 100, unit: "Hz", ...fixedIfAny },
      BearingDeg: { id: 2, type: "number", min: -180, max: 180, unit: "deg", ...fixedIfAny },
      PitchDeg: { id: 3, type: "number", min: -180, max: 180, unit: "deg", ...fixedIfAny },
      FieldDeg: { id: 4, type: "number", min: 0, max: 360, unit: "deg", ...fixedIfAny },
    },
  },
  /** A list that a device keeps codes of its faults in: one part a list. */
  Faults: {
    id: TAVI + 0xfc0d,
    attributes: {
      Codes: { id: 0, type: "list", of: "entry" },
      /** How much a new code in it matters, until a person says otherwise. */
      Level: { id: 1, type: "enum", values: FAULT_LEVELS, ...fixed },
      /** What the codes are, such as the standard they come from: a model knows how to read them by it. */
      About: { id: 2, type: "text", max: 240, ...fixedIfAny },
    },
  },
  /** Beside the standard's switch. */
  Button: {
    id: TAVI + 0xfc0e,
    attributes: {
      /** It is held to talk. */
      Talks: { id: 0, type: "boolean", default: false, ...fixed },
      /** It is meant to answer an approval. Whether it may is the server's to say. */
      Approves: { id: 1, type: "boolean", default: false, ...fixed },
    },
  },
} as const satisfies Readonly<Record<string, Cluster>>;

export type StandardClusterName = keyof typeof STANDARD_CLUSTERS;
export type TaviClusterName = keyof typeof TAVI_CLUSTERS;
export type ClusterName = StandardClusterName | TaviClusterName;
export const CLUSTERS: Readonly<Record<ClusterName, Cluster>> = { ...STANDARD_CLUSTERS, ...TAVI_CLUSTERS };
export const isClusterName = (name: string): name is ClusterName => Object.hasOwn(CLUSTERS, name);

/** A type of part: the clusters it must have. One of the standard's has its number there. */
export interface PartType {
  readonly id?: number;
  readonly clusters: readonly ClusterName[];
  /** At least one of these must be there: a type that is only what is optional in it. */
  readonly oneOf?: readonly string[];
  /** Clusters that the standard wants of it and the server supplies. */
  readonly supplied?: readonly string[];
}
/** What the standard wants of every part of these types, and the server supplies to another system. */
export const SUPPLIED_CLUSTERS = ["Descriptor", "Identify", "Groups", "ScenesManagement", "PowerTopology"] as const;
export const STANDARD_TYPES = {
  PowerSource: {
    id: 0x11,
    clusters: ["PowerSource"],
    oneOf: ["PowerSource.WiredCurrentType", "PowerSource.BatPercentRemaining", "PowerSource.BatVoltage"],
  },
  DoorLock: { id: 0x0a, clusters: ["DoorLock"] },
  GenericSwitch: { id: 0x0f, clusters: ["Switch"] },
  ContactSensor: { id: 0x15, clusters: ["BooleanState"] },
  Speaker: { id: 0x22, clusters: ["LevelControl"], supplied: ["OnOff"] },
  WaterValve: { id: 0x42, clusters: ["ValveConfigurationAndControl"] },
  WaterLeakDetector: { id: 0x43, clusters: ["BooleanState"] },
  SoilSensor: { id: 0x45, clusters: ["SoilMeasurement"] },
  SmokeCoAlarm: { id: 0x76, clusters: ["SmokeCoAlarm"], oneOf: ["SmokeCoAlarm.SmokeState", "SmokeCoAlarm.CoState"] },
  OnOffLight: { id: 0x100, clusters: ["OnOff"] },
  DimmableLight: { id: 0x101, clusters: ["OnOff", "LevelControl"] },
  LightSensor: { id: 0x106, clusters: ["IlluminanceMeasurement"] },
  OccupancySensor: { id: 0x107, clusters: ["OccupancySensing"] },
  OnOffPlugInUnit: { id: 0x10a, clusters: ["OnOff"] },
  TemperatureSensor: { id: 0x302, clusters: ["TemperatureMeasurement"] },
  PressureSensor: { id: 0x305, clusters: ["PressureMeasurement"] },
  HumiditySensor: { id: 0x307, clusters: ["RelativeHumidityMeasurement"] },
  ElectricalSensor: {
    ...{ id: 0x510, clusters: [] },
    oneOf: ["ElectricalPowerMeasurement.ActivePower", "ElectricalEnergyMeasurement.CumulativeEnergyImported"],
  },
} as const satisfies Readonly<Record<string, PartType>>;
/** Tavi's, which a manifest writes with `Tavi.` before them. */
export const TAVI_TYPES = {
  Speech: { clusters: ["Speech"] },
  Hearing: { clusters: ["Hearing"] },
  Screen: { clusters: ["Screen"] },
  Pages: { clusters: ["Pages"] },
  Cards: { clusters: ["Messages"] },
  Clock: { clusters: ["TimeSynchronization"] },
  Camera: { clusters: ["Look"] },
  Mover: { clusters: ["Move"] },
  Measure: { clusters: ["Measure"] },
  CarbonDioxideSensor: { clusters: ["CarbonDioxideConcentrationMeasurement"] },
  Sampler: { clusters: ["Sampling"], oneOf: ["Sampling.Within", "Sampling.With", "Sampling.Every", "Sampling.Offset", "Sampling.Now"] },
  Cue: { clusters: ["Cue"] },
  SetupButton: { clusters: ["SetupButton"] },
  Sensing: { clusters: ["Sensing"] },
  Faults: { clusters: ["Faults"] },
  Button: { clusters: ["Switch", "Button"] },
} as const satisfies Readonly<Record<string, PartType>>;
export const TAVI_TYPE_PREFIX = "Tavi.";
/** What a cluster of the board's own is as a type of a part. */
export const OWN_TYPE_PREFIX = "Own.";
export const PART_TYPES: ReadonlyMap<string, PartType> = /* @__PURE__ */ new Map<string, PartType>([
  ...Object.entries(STANDARD_TYPES),
  ...Object.entries(TAVI_TYPES).map(([name, type]) => [`${TAVI_TYPE_PREFIX}${name}`, type] as const),
]);

/** The standard's tags that a manifest may give a part, by the names it has them under. */
export const PART_TAGS = { Window: { namespace: 0x44, tag: 1 }, Door: { namespace: 0x44, tag: 6 } } as const;
export type PartTag = keyof typeof PART_TAGS;

const LEVELS = 254;
const LIGHT_DECADE = 10_000;
/** What a number of the wire is in its unit. */
export function fromScale(scale: ClusterScale | undefined, value: number): number {
  switch (scale) {
    case "centi":
      return value / 100;
    case "milli":
      return value / 1_000;
    case "micro":
      return value / 1_000_000;
    case "half":
      return value / 2;
    case "level":
      // The dimmest there is is on, and so never nothing.
      return value === 0 ? 0 : Math.max(1, Math.round((value / LEVELS) * 100));
    case "light":
      // 0 is too dark to be measured. No more digits than the scale tells apart.
      return value === 0 ? 0 : Number((10 ** ((value - 1) / LIGHT_DECADE)).toPrecision(4));
    default:
      return value;
  }
}
/** The other way round: the nearest whole number there. */
export function toScale(scale: ClusterScale | undefined, value: number): number {
  switch (scale) {
    case "centi":
      return Math.round(value * 100);
    case "milli":
      return Math.round(value * 1_000);
    case "micro":
      return Math.round(value * 1_000_000);
    case "half":
      return Math.round(value * 2);
    case "level":
      return value === 0 ? 0 : Math.max(1, Math.round((value / 100) * LEVELS));
    case "light":
      return value < 1 ? 0 : Math.round(LIGHT_DECADE * Math.log10(value)) + 1;
    default:
      return value;
  }
}

/** Where an element is: part, cluster and element, by their numbers. */
export const clusterPath = (part: number, cluster: number, element: number): string =>
  `${String(part)}/${String(cluster)}/${String(element)}`;

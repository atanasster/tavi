/**
 * Manifests of made-up devices, for the vectors and for the tests: plain data, so the export script reads them without a
 * build.
 */

/** What every manifest begins with. */
export const HEAD = { manifest: 2, model: "matter", revision: "1.6.1" };
export const LEAST = { ...HEAD, device: { model: "x" } };

/** A coach for a room's air: four readings, a button, no words of its own. */
export const COACH = {
  ...HEAD,
  device: { model: "comfort-coach", title: "Comfort coach", maker: "Example Works", board: "seeed.xiao-esp32s3", firmware: "1.2.0" },
  about: "Measures the temperature and humidity of the air around it.",
  is: { "Board.Channel": "none" },
  parts: [
    {
      id: "air",
      types: ["TemperatureSensor", "HumiditySensor", "Tavi.CarbonDioxideSensor", "Tavi.Sampler"],
      has: ["Sampling.Now"],
      is: {
        "TemperatureMeasurement.MinMeasuredValue": -1_000,
        "TemperatureMeasurement.MaxMeasuredValue": 6_000,
        "Sampling.Every": { min: 60, max: 3_600 },
      },
    },
    { id: "light", types: ["LightSensor"] },
    { id: "b1", types: ["GenericSwitch"] },
    { id: "led", types: ["Tavi.Cue"] },
  ],
};

/** A small speaker with a screen, a battery and a camera, whose volume may be set. */
export const SPEAKER = {
  ...HEAD,
  device: { model: "desk-speaker", title: "Говорител за бюро" },
  types: ["PowerSource"],
  has: ["PowerSource.BatPercentRemaining"],
  is: { "Board.Channel": "speech", "Board.Reach": "sleeps", "IcdManagement.IdleModeDuration": 900 },
  parts: [
    { id: "mic", types: ["Tavi.Hearing"], is: { "Hearing.Trigger": "push", "Hearing.Echo": "none" } },
    { id: "speaker", types: ["Speaker", "Tavi.Speech"], is: { "Speech.Duplex": "half" } },
    {
      id: "screen",
      types: ["Tavi.Screen"],
      is: {
        ...{ "Screen.Width": 128, "Screen.Height": 128, "Screen.Colour": "rgb565", "Screen.Buttons": 2 },
        ...{ "Screen.Lines": 6, "Screen.Columns": 22, "Screen.Scripts": ["latin", "cyrillic"], "Screen.Shows": ["caption"] },
        "Screen.Overflow": "page",
        "Screen.NightLevel": { default: 5 },
      },
    },
    { id: "cam0", types: ["Tavi.Camera"], is: { "Look.Facing": "front", "Look.MaxEdge": 1_600 } },
  ],
};

/** A reader in a car: it is heard only while the car stands near the home. */
export const CAR = {
  ...HEAD,
  device: { model: "car-reader", title: "Car reader" },
  types: ["PowerSource"],
  is: { "PowerSource.WiredCurrentType": "DC", "Board.Reach": "comes" },
  parts: [
    { id: "fuel", title: "Fuel", types: ["Tavi.Measure"], is: { "Measure.Quantity": "fuelPct", "Measure.Unit": "%", "Measure.Min": 0, "Measure.Max": 100 } },
    { id: "battery", title: "Battery", types: ["Tavi.Measure"], is: { "Measure.Quantity": "batteryV", "Measure.Unit": "V" } },
  ],
};

/** A probe on a battery: whether water is under it, a door is open and somebody is in the room. */
export const PROBE = {
  ...HEAD,
  device: { model: "cellar-probe", title: "Cellar probe" },
  types: ["PowerSource"],
  has: ["PowerSource.BatPercentRemaining"],
  is: { "Board.Reach": "sleeps", "IcdManagement.IdleModeDuration": 3_600 },
  parts: [
    { id: "sink", types: ["WaterLeakDetector"] },
    { id: "hatch", types: ["ContactSensor"], tags: ["Door"] },
    { id: "room", types: ["OccupancySensor"] },
  ],
};

export const GRIPPING = {
  id: "Gripping",
  commands: [
    {
      id: "Grip",
      says: "Closes the gripper to a width.",
      does: "gesture",
      again: true,
      fields: [
        { id: "WidthMm", type: "integer", min: 0, max: 80, unit: "mm" },
        { id: "Speed", type: "number", min: 0.1, max: 1, optional: true },
        { id: "Gently", type: "boolean", optional: true },
        { id: "Mode", type: "enum", values: ["soft", "firm"], optional: true },
        { id: "Label", type: "text", max: 16, pattern: "^[a-z0-9_-]{1,16}$", optional: true },
      ],
      answers: [{ id: "WidthMm", type: "number", unit: "mm" }, { id: "Held", type: "boolean" }],
    },
    { id: "SortTray", title: "Sort the tray", says: "Sorts the tray in front of it.", does: "move", cancel: true, maxMs: 600_000, stages: ["looking", "sorting"] },
  ],
};
/** An arm on a stand, with commands of its own. */
export const ARM = {
  ...HEAD,
  device: { model: "desk-arm" },
  parts: [
    { id: "arm", types: ["Tavi.Mover", "Own.Gripping"], has: ["Move.Pose", "Move.Poses"], is: { "Move.Kind": "arm", "Move.StopMs": 300 } },
    { id: "load", title: "Load", types: ["Tavi.Measure", "Own.Scale"], is: { "Measure.Quantity": "loadG", "Measure.Unit": "g" } },
    {
      id: "tripped",
      title: "Tripped",
      types: ["Tavi.Faults"],
      is: { "Faults.Level": "critical", "Faults.About": "What its servos say: H is heat, L is load." },
    },
  ],
  clusters: [GRIPPING, { id: "Scale", commands: [{ id: "Tare", says: "Sets the scale to zero.", does: "write", again: true }] }],
};

/** One of everything, for the messages of the link. */
export const BENCH = {
  ...HEAD,
  device: { model: "test-bench", title: "Test bench" },
  types: ["PowerSource", "Tavi.Clock", "Tavi.Cards"],
  has: ["PowerSource.BatPercentRemaining", "PowerSource.BatVoltage", "PowerSource.BatChargeState"],
  is: { "Board.Channel": "speech", "Board.Carries": 2 },
  parts: [
    { id: "mic", types: ["Tavi.Hearing"], has: ["Hearing.Muted", "Hearing.Woke"], is: { "Hearing.Trigger": "wake", "Hearing.Echo": "board", "Hearing.Word": "hey tavi" } },
    { id: "speaker", types: ["Speaker", "Tavi.Speech"], is: { "Speech.Duplex": "full" } },
    { id: "cam0", types: ["Tavi.Camera"], is: { "Look.Width": 1_600, "Look.Height": 1_200, "Look.Fps": 5 } },
    { id: "tof", types: ["Tavi.Sensing"], is: { "Sensing.Family": "range", "Sensing.RateHz": 10, "Sensing.BearingDeg": 0, "Sensing.FieldDeg": 27 } },
    { id: "radar", types: ["Tavi.Sensing"], is: { "Sensing.Family": "presence", "Sensing.RateHz": 5 } },
    { id: "b1", types: ["GenericSwitch"] },
    { id: "talk", types: ["Tavi.Button"], is: { "Button.Talks": true } },
    { id: "led", types: ["Tavi.Cue"], has: ["Cue.Shown"], is: { "Cue.Confirms": true } },
    { id: "soil", types: ["SoilSensor"] },
    { id: "air", types: ["TemperatureSensor"] },
    { id: "gas", title: "Gas", types: ["Tavi.Measure"], is: { "Measure.Quantity": "gasResistance", "Measure.Unit": "kOhm" } },
    { id: "hatch", types: ["ContactSensor"], tags: ["Door"] },
    { id: "sink", types: ["WaterLeakDetector"] },
    { id: "alarm", types: ["SmokeCoAlarm"], has: ["SmokeCoAlarm.SmokeState", "SmokeCoAlarm.CoState"] },
    { id: "hall", types: ["OccupancySensor"] },
    { id: "arm", types: ["Tavi.Mover", "Own.Gripping"], has: ["Move.Pose", "Move.Poses"], is: { "Move.Kind": "arm", "Move.Lines": true } },
    { id: "stored", title: "Stored faults", types: ["Tavi.Faults"], is: { "Faults.Level": "warn", "Faults.About": "OBD-II trouble codes" } },
    {
      id: "face",
      types: ["Tavi.Screen", "Tavi.Pages"],
      has: ["Pages.Typed", "Pages.Opened", "Pages.Seen", "Pages.Arranged", "Pages.Switched", "Pages.AnswerStays", "Pages.ShowsPrices"],
      is: {
        ...{ "Screen.Width": 480, "Screen.Height": 480, "Screen.Colour": "rgb565", "Screen.Draws": true },
        ...{ "Screen.Lines": 8, "Screen.Columns": 28, "Screen.Scripts": ["latin", "cyrillic"], "Screen.Shows": ["caption"] },
        ...{ "Pages.Fills": ["brief", "live", "home", "things", "any", "replies"], "Pages.Holds": 6 },
      },
    },
  ],
  clusters: [GRIPPING],
};

/** A small board on a cable, whose lines are short. */
export const UNO = {
  ...HEAD,
  device: { model: "bench-uno", board: "arduino.uno-r3" },
  parts: [
    { id: "tof", types: ["Tavi.Sensing"], is: { "Sensing.Family": "range", "Sensing.RateHz": 10 } },
    { id: "radar", types: ["Tavi.Sensing"], is: { "Sensing.Family": "presence", "Sensing.RateHz": 5 } },
    { id: "b1", types: ["GenericSwitch"] },
    { id: "led", types: ["Tavi.Cue"] },
  ],
};

/** All of them, by name. */
/** A cluster that no code of Tavi's knows: a yes or no, an amount, a length of time, one of two words, and something to do. No sample: the vectors hold none of it. */
export const AROMA = {
  ...HEAD,
  device: { model: "aroma" },
  parts: [{ id: "mist", title: "Mist", types: ["Own.Aroma"] }],
  clusters: [
    {
      id: "Aroma",
      attributes: [
        { id: "Diffusing", title: "Diffusing", type: "boolean", level: "preference", default: false },
        { id: "Strength", title: "Strength", type: "integer", min: 0, max: 10, default: 3, level: "preference" },
        { id: "Lasts", title: "Lasts", type: "integer", min: 60, max: 3600, unit: "s", default: 600, level: "preference" },
        { id: "Scent", title: "Scent", type: "enum", values: ["pine", "citrus"], default: "pine", level: "behaviour" },
      ],
      commands: [{ id: "Puff", says: "One puff now.", does: "write" }],
    },
  ],
};

export const SAMPLES = { least: LEAST, coach: COACH, speaker: SPEAKER, car: CAR, probe: PROBE, arm: ARM, bench: BENCH, uno: UNO };

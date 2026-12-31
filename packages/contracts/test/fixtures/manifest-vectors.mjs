/**
 * The accept and reject vectors for a device's manifest and the messages about it. `scripts/export-schemas.mjs` writes
 * `docs/schemas/vectors/device-manifest-bytes.json` from `manifestByteVectors` (a manifest as it is sent, read whole:
 * its size, its canonical form, its version, a household's fields, its schema), and the schema-only cases go into
 * `device-manifest.json` and `device-messages.json` with the rest of `SCHEMA_VECTORS`.
 *
 * Plain data, so the export script reads it without a build.
 */

/** A coach for a room's air: four readings, a button, no words of its own. */
const COACH = {
  manifest: 1,
  device: {
    model: "comfort-coach",
    title: "Comfort coach",
    maker: "Example Works",
    board: "seeed.xiao-esp32s3",
    firmware: "1.2.0",
    support: { until: "2029-12" },
  },
  about: "Measures the temperature and humidity of the air around it.",
  style: { channel: "none" },
  capabilities: { inputs: [{ id: "b1", kind: "button", gestures: ["tap", "hold"] }], lights: { confirm: false } },
  readings: [
    { id: "air.temp", quantity: "temperatureC", unit: "Cel", min: -10, max: 60, step: 0.3, everyS: { min: 5, max: 600 } },
    { id: "air.rh", quantity: "humidityPct", unit: "%", min: 0, max: 100, step: 2 },
    { id: "air.co2", quantity: "co2Ppm", unit: "[ppm]" },
    { id: "light", quantity: "illuminanceLux", unit: "lx" },
  ],
  events: [{ id: "b1", kind: "button.pressed" }],
};

/** A small speaker with a screen, a battery and a camera, whose volume may be set. */
const SPEAKER = {
  manifest: 1,
  device: { model: "desk-speaker", title: "Говорител за бюро" },
  style: { channel: "speech" },
  capabilities: {
    hears: { mics: 1, rateHz: 16_000, trigger: "push", echo: "none" },
    speaks: { rateHz: 16_000, duplex: "half", volume: { min: 0, max: 10 } },
    shows: {
      catalog: ["caption"],
      face: "none",
      width: 128,
      height: 128,
      shape: "rect",
      color: "rgb565",
      update: "fast",
      pointer: "none",
      buttons: 2,
      text: { scripts: ["latin", "cyrillic"], lines: 6, columns: 22 },
      overflow: "page",
    },
    sees: [{ id: "cam0", facing: "front", maxEdge: 1_600 }],
    power: { source: "battery", gauge: true },
    reach: { mode: "sleeps", wakes: { everyS: 900 } },
  },
  settings: [
    { id: "volume", title: "Volume", type: "integer", min: 0, max: 10, default: 5, level: "preference", keeps: true, applies: "now" },
    { id: "night_light", type: "boolean", default: false, level: "behaviour" },
    { id: "wake_with", type: "string", values: ["press", "word"], default: "press", level: "private" },
  ],
};

/** A reader in a car: it is heard only while the car stands near the home. */
const CAR = {
  manifest: 1,
  device: { model: "car-reader", title: "Car reader" },
  capabilities: { power: { source: "battery" }, reach: { mode: "comes" } },
  readings: [
    { id: "car.fuel", quantity: "fuelPct", unit: "%", min: 0, max: 100 },
    { id: "car.battery", quantity: "batteryV", unit: "V" },
  ],
};

/** A probe on a battery: whether water is under it, a door is open and somebody is in the room. */
const PROBE = {
  manifest: 1,
  device: { model: "cellar-probe", title: "Cellar probe" },
  capabilities: { power: { source: "battery", gauge: true }, reach: { mode: "sleeps", wakes: { everyS: 3_600 } } },
  events: [
    { id: "sink", kind: "safety.water" },
    { id: "hatch", kind: "contact.door" },
    { id: "room", kind: "presence.room" },
  ],
};

/** How often a thing measures, as a person may choose. */
const every = { id: "measure_every", type: "integer", min: 60, max: 3_600, default: 600, unit: "s", level: "preference" };
/** What puts its thermometer right, and what has it measure now. */
const offset = { id: "temperature_offset", type: "number", min: -10, max: 10, step: 0.1, default: 0, unit: "Cel", level: "behaviour" };
const now = { name: "measure_now", description: "Measures the air now.", inputSchema: { type: "object", properties: {} }, exec: { class: "read" } };
const corrected = { ...COACH.readings[0], correctedBy: "temperature_offset" };
const refreshed = { ...COACH.readings[0], refreshedBy: "measure_now" };

const pose = {
  name: "pose",
  title: "Go to a pose",
  description: "Moves the arm to one of its stored poses.",
  inputSchema: { type: "object", required: ["name"], properties: { name: { type: "string", from: "poses" } } },
  annotations: { readOnlyHint: false, idempotentHint: true },
  exec: { class: "move", part: "arm", maxMs: 8_000, cancel: true, audience: "model" },
};
/** An arm on a stand of two boards, with tools of its own. */
const ARM = {
  manifest: 1,
  device: { model: "desk-arm" },
  capabilities: { moves: { kind: "arm", goals: [], stopMs: 300, onStop: "hold", onLinkLoss: "stop", control: "server", reachMm: 420 } },
  states: [{ id: "gripper", values: ["open", "closed", "holding"] }],
  faults: [{ id: "tripped", title: "Tripped", level: "critical", about: "What its servos say: H is heat, L is load." }],
  catalogs: [{ id: "poses", title: "Poses", max: 32 }],
  questions: [
    { id: "drop_it", title: "Let go of what it holds", answers: ["wait", "let_go"], default: "wait", waitS: 120, audience: "person" },
  ],
  tools: [
    pose,
    {
      name: "grip",
      description: "Closes the gripper to a width.",
      inputSchema: {
        type: "object",
        required: ["width_mm"],
        properties: {
          width_mm: { type: "integer", minimum: 0, maximum: 80, unit: "mm" },
          speed: { type: "number", minimum: 0.1, maximum: 1, default: 0.5 },
          gently: { type: "boolean", default: true },
          mode: { type: "string", enum: ["soft", "firm"], default: "soft" },
          label: { type: "string", maxLength: 16, pattern: "^[a-z0-9_-]{1,16}$" },
          then: { type: "array", items: { type: "string", from: "poses" }, maxItems: 4 },
        },
      },
      exec: { class: "gesture", part: "arm" },
    },
    {
      name: "sort_tray",
      description: "Sorts the tray in front of it.",
      inputSchema: { type: "object", properties: {} },
      exec: {
        class: "move",
        part: "arm",
        stages: ["looking", "sorting"],
        task: { maxS: 1_800, replaces: false, onQuiet: { does: "stop", afterS: 30 } },
      },
    },
  ],
  parts: [
    {
      id: "stand",
      device: { model: "arm-stand", title: "Stand" },
      readings: [{ id: "load", quantity: "loadG", unit: "g" }],
      tools: [
        {
          name: "tare",
          description: "Sets the scale to zero.",
          inputSchema: { type: "object", properties: {} },
          exec: { class: "write" },
        },
      ],
    },
  ],
};
const LEAST = { manifest: 1, device: { model: "x" } };
const lines = (value) => ({ ...ARM, tools: [{ ...pose, ...value }] });
const input = (properties, required) =>
  lines({ inputSchema: { type: "object", properties, ...(required === undefined ? {} : { required }) } });

/** The schema-only cases of `device-manifest.schema.json`. */
export const MANIFEST_VECTORS = [
  { name: "a coach for a room's air", value: COACH, valid: true },
  { name: "a speaker with a screen", value: SPEAKER, valid: true },
  { name: "an arm with tools of its own, on a stand", value: ARM, valid: true },
  { name: "the least a manifest is", value: LEAST, valid: true },
  { name: "a capability this version does not know", value: { ...LEAST, capabilities: { smells: { gases: 4 } } }, valid: true },
  { name: "anything under ext", value: { ...LEAST, ext: { "works.example": { calibration: [1, 2] } } }, valid: true },
  { name: "no model", value: { manifest: 1, device: { title: "A thing" } }, valid: false },
  { name: "a field no manifest has", value: { ...LEAST, firmware: "1.0" }, valid: false },
  { name: "a known capability with a field it has not", value: { ...LEAST, capabilities: { lights: { confirm: true, colour: "red" } } }, valid: false },
  { name: "a title of 41 characters", value: { ...LEAST, device: { model: "x", title: "ж".repeat(41) } }, valid: false },
  { name: "a title of 40, counted as characters", value: { ...LEAST, device: { model: "x", title: "😀".repeat(40) } }, valid: true },
  { name: "a line break in about", value: { ...LEAST, about: "One.\nTwo." }, valid: false },
  { name: "seventeen readings", value: { ...LEAST, readings: Array.from({ length: 17 }, (_, n) => ({ id: `r${String(n)}`, quantity: "co2Ppm", unit: "1" })) }, valid: false },
  { name: "an event that is no kind", value: { ...LEAST, events: [{ id: "b1", kind: "Pressed!" }] }, valid: false },
  { name: "a tool with no description", value: { ...LEAST, tools: [{ name: "tare", inputSchema: { type: "object", properties: {} }, exec: { class: "write" } }] }, valid: false },
  { name: "an input that is an object", value: input({ at: { type: "object", properties: {} } }), valid: false },
  { name: "an input that is a list of strings from nowhere", value: input({ rooms: { type: "array", items: { type: "string" }, maxItems: 4 } }), valid: false },
  { name: "words with no limit", value: input({ note: { type: "string" } }), valid: false },
  { name: "a pattern with a group", value: input({ note: { type: "string", maxLength: 32, pattern: "^(a+)+$" } }), valid: false },
  { name: "nine inputs", value: input(Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`p${String(n)}`, { type: "boolean" }]))), valid: false, rule: "max-keys", bounded: true },
  { name: "two readings of one id", value: { ...LEAST, readings: [COACH.readings[0], COACH.readings[0]] }, valid: false, rule: "manifest.unique" },
  { name: "two tools of one name", value: { ...ARM, tools: [pose, pose] }, valid: false, rule: "manifest.unique" },
  { name: "two parts of one id", value: { ...ARM, parts: [ARM.parts[0], ARM.parts[0]] }, valid: false, rule: "manifest.unique" },
  { name: "a least above the greatest", value: { ...LEAST, readings: [{ id: "t", quantity: "temperatureC", unit: "Cel", min: 60, max: -10 }] }, valid: false, rule: "manifest.range" },
  { name: "a setting's default outside its range", value: { ...LEAST, settings: [{ ...SPEAKER.settings[0], default: 11 }] }, valid: false, rule: "manifest.range" },
  { name: "the faults a car's reader reads", value: { ...CAR, faults: [{ id: "stored", title: "Stored faults", level: "warn", about: "OBD-II trouble codes" }, { id: "pending", title: "Seen once", level: "info" }] }, valid: true },
  { name: "faults named one by one", value: { ...LEAST, faults: ["overheated"] }, valid: false },
  { name: "five lists of faults", value: { ...LEAST, faults: Array.from({ length: 5 }, (_, n) => ({ id: `f${String(n)}`, title: "Faults", level: "warn" })) }, valid: false },
  { name: "a list of faults with no title", value: { ...LEAST, faults: [{ id: "stored", level: "warn" }] }, valid: false },
  { name: "faults of a level there is not", value: { ...LEAST, faults: [{ id: "stored", title: "Stored faults", level: "alarm" }] }, valid: false },
  { name: "two lists of faults of one id", value: { ...LEAST, faults: [{ id: "stored", title: "One", level: "warn" }, { id: "stored", title: "Two", level: "info" }] }, valid: false, rule: "manifest.unique" },
  { name: "a rule it suggests", value: { ...LEAST, suggests: [{ on: "red", do: "stop", to: "mover" }, { on: "b1", do: "ask" }] }, valid: true },
  { name: "a suggestion with words", value: { ...LEAST, suggests: [{ on: "red", do: "say", words: "Hello" }] }, valid: false },
  { name: "a suggestion that names a device", value: { ...LEAST, suggests: [{ on: "red", do: "stop", to: "rover" }] }, valid: false },
  { name: "a question's default that is no answer", value: { ...LEAST, questions: [{ ...ARM.questions[0], default: "run" }] }, valid: false, rule: "manifest.range" },
  { name: "an input's default that is not in its list", value: input({ mode: { type: "string", enum: ["soft"], default: "firm" } }), valid: false, rule: "manifest.range" },
  { name: "a tool that requires what it does not take", value: input({ a: { type: "boolean" } }, ["b"]), valid: false, rule: "manifest.tool.required" },
  { name: "an id from a catalog there is not", value: input({ room: { type: "string", from: "rooms" } }), valid: false, rule: "manifest.tool.from" },
  { name: "units as UCUM writes them", value: { ...LEAST, readings: ["[degF]", "m/s2", "{beat}/min", "10*3/uL", "%"].map((unit, n) => ({ id: `u${String(n)}`, quantity: "other", unit })) }, valid: true },
  { name: "a unit that is a chat template's token", value: { ...LEAST, readings: [{ id: "t", quantity: "temperatureC", unit: "<|im_start|>" }] }, valid: false },
  { name: "a pattern of a hyphen alone", value: input({ note: { type: "string", maxLength: 4, pattern: "^[-]+$" } }), valid: true },
  { name: "a pattern of no characters", value: input({ note: { type: "string", maxLength: 4, pattern: "^[]+$" } }), valid: false },
  { name: "a pattern whose least is above its most", value: input({ note: { type: "string", maxLength: 9, pattern: "^[a-z]{9,1}$" } }), valid: false, rule: "manifest.range" },
  { name: "an input required twice", value: input({ a: { type: "boolean" } }, ["a", "a"]), valid: false, rule: "manifest.unique" },
  { name: "a value twice in an input's list", value: input({ a: { type: "string", enum: ["x", "x"] } }), valid: false, rule: "manifest.unique" },
  { name: "a stage twice", value: lines({ exec: { class: "move", stages: ["a", "a"] } }), valid: false, rule: "manifest.unique" },
  { name: "a setting's value twice", value: { ...LEAST, settings: [{ ...SPEAKER.settings[2], values: ["press", "press"] }] }, valid: false, rule: "manifest.unique" },
  { name: "a gesture twice", value: { ...LEAST, capabilities: { inputs: [{ id: "b1", kind: "button", gestures: ["tap", "tap"] }] } }, valid: false, rule: "manifest.unique" },
  { name: "a goal twice", value: { ...LEAST, capabilities: { moves: { kind: "head", goals: ["turn", "turn"] } } }, valid: false, rule: "manifest.unique" },
  { name: "a tool of the device's and of a part's under one name", value: { ...ARM, parts: [{ ...ARM.parts[0], tools: [{ ...ARM.parts[0].tools[0], name: "pose" }] }] }, valid: false, rule: "manifest.unique" },
  { name: "a reading of two parts under one id", value: { ...LEAST, parts: [{ id: "a", readings: ARM.parts[0].readings }, { id: "b", readings: ARM.parts[0].readings }] }, valid: false, rule: "manifest.unique" },
  { name: "a reading as often as a setting says", value: { ...LEAST, readings: [{ ...COACH.readings[1], everyS: { min: 60, max: 3_600, setting: "measure_every" } }], settings: [every] }, valid: true },
  { name: "a reading as often as no setting says", value: { ...LEAST, readings: [{ ...COACH.readings[1], everyS: { min: 60, max: 3_600, setting: "measure_every" } }] }, valid: false, rule: "manifest.every" },
  { name: "a part's reading as often as a setting in minutes says", value: { ...LEAST, parts: [{ id: "a", readings: [{ ...COACH.readings[1], everyS: { min: 60, max: 3_600, setting: "measure_every" } }] }], settings: [{ ...every, unit: "min" }] }, valid: false, rule: "manifest.every" },
  { name: "a reading that a setting corrects and a tool measures now", value: { ...LEAST, readings: [{ ...corrected, refreshedBy: "measure_now" }], settings: [offset], tools: [now] }, valid: true },
  { name: "a part's reading that the device's setting corrects", value: { ...LEAST, parts: [{ id: "a", readings: [corrected] }], settings: [{ ...offset, type: "integer", step: 1 }] }, valid: true },
  { name: "a reading that no setting corrects", value: { ...LEAST, readings: [corrected] }, valid: false, rule: "manifest.corrected" },
  { name: "a reading corrected in another unit", value: { ...LEAST, readings: [corrected], settings: [{ ...offset, unit: "K" }] }, valid: false, rule: "manifest.corrected" },
  { name: "a reading corrected by a switch", value: { ...LEAST, readings: [corrected], settings: [{ id: "temperature_offset", type: "boolean", default: false, level: "behaviour" }] }, valid: false, rule: "manifest.corrected" },
  { name: "a reading that no tool measures now", value: { ...LEAST, readings: [refreshed] }, valid: false, rule: "manifest.refreshed" },
  { name: "a reading measured now by what writes", value: { ...LEAST, readings: [refreshed], tools: [{ ...now, exec: { class: "write" } }] }, valid: false, rule: "manifest.refreshed" },
  { name: "a reading measured now by what asks for something", value: { ...LEAST, parts: [{ id: "a", readings: [refreshed], tools: [{ ...now, inputSchema: { type: "object", properties: { times: { type: "integer", minimum: 1, maximum: 9 } }, required: ["times"] } }] }] }, valid: false, rule: "manifest.refreshed" },
  { name: "a sensor of a leak, a door and a room", value: PROBE, valid: true },
  { name: "a leak under the id of a reading", value: { ...LEAST, readings: [COACH.readings[0]], events: [{ id: "air.temp", kind: "safety.water" }] }, valid: false, rule: "manifest.state" },
  { name: "a door under the id of a part's reading", value: { ...LEAST, events: [{ id: "light", kind: "contact.door" }], parts: [{ id: "a", readings: [COACH.readings[3]] }] }, valid: false, rule: "manifest.state" },
  { name: "a press under the id of a reading, which is no sensor's state", value: { ...LEAST, readings: [COACH.readings[0]], events: [{ id: "air.temp", kind: "button.pressed" }] }, valid: true },
  { name: "a car's reader, which comes and goes", value: CAR, valid: true },
  { name: "a way to be reached that there is not", value: { ...LEAST, capabilities: { reach: { mode: "seldom" } } }, valid: false },
  { name: "a leak sensor on what comes and goes", value: { ...CAR, events: [{ id: "boot", kind: "safety.water" }] }, valid: false, rule: "manifest.comes" },
  { name: "a smoke alarm in a part of what comes and goes", value: { ...CAR, parts: [{ id: "a", events: [{ id: "alarm", kind: "safety.smoke" }] }] }, valid: false, rule: "manifest.comes" },
  { name: "a carbon monoxide alarm beside a part that comes and goes", value: { ...LEAST, events: [{ id: "alarm", kind: "safety.co" }], parts: [{ id: "a", capabilities: { reach: { mode: "comes" } } }] }, valid: false, rule: "manifest.comes" },
  { name: "a door and a seat on what comes and goes", value: { ...CAR, events: [{ id: "boot", kind: "contact.door" }, { id: "seat", kind: "presence.room" }] }, valid: true },
  { name: "a move that says it only reads", value: lines({ annotations: { readOnlyHint: true } }), valid: false, rule: "manifest.tool.read-only" },
].map((vector) => ({ ...vector, schema: "DeviceManifest" }));

const digest = "3f".repeat(32);
const unit = {
  type: "unit",
  join: 1,
  unit: "0123456789abcdef0123456789abcdef",
  device: { model: "comfort-coach", title: "Comfort coach", firmware: "1.2.0" },
  manifest: { digest, bytes: 812 },
  kind: "bench",
  store: "open",
  channels: ["console", "http"],
  suites: ["esp-security2"],
  proof: "code",
  state: "new",
  network: false,
};
const ticket = {
  type: "ticket",
  server: "0f1e2d3c4b5a6978",
  hint: "192.168.1.20:8443",
  root: "MIIBszCCAVmgAwIBAgIUQ2F0cyBhcmUgbmljZQ==",
  client: "comfort-coach",
  token: digest,
};
const taken = (schema, name, value) => ({ schema, name, value, valid: true });
const refused = (schema, name, value) => ({ schema, name, value, valid: false });

/** The cases of `device-messages.schema.json`: each message once as it is sent, and what each refuses. */
export const MESSAGE_VECTORS = [
  taken("ManifestCapability", "a manifest's digest and size", { type: "cap", cap: "manifest", digest, bytes: 8_192 }),
  refused("ManifestCapability", "a manifest over 8 KiB", { type: "cap", cap: "manifest", digest, bytes: 8_193 }),
  taken("ManifestWantMessage", "a manifest the server has not seen", { type: "want", digest }),
  taken("ManifestPieceMessage", "the last piece", { type: "manifest", n: 7, text: '"unit":"lx"}]}', last: true }),
  refused("ManifestPieceMessage", "an empty piece", { type: "manifest", n: 0, text: "", last: true }),
  taken("NamedMessage", "a name and a place", { type: "named", handle: "greenhouse", name: "Greenhouse", area: "Garden" }),
  taken("NamedMessage", "a handle alone, on a short line", { type: "named", handle: "greenhouse-2" }),
  refused("NamedMessage", "a handle with an underscore", { type: "named", handle: "green_house" }),
  taken("PeersMessage", "one it may reach", { type: "peers", n: 0, last: true, handle: "rover", kind: "mover", takes: ["read", "stop"] }),
  taken("PeersMessage", "none any more", { type: "peers", n: 0, last: true }),
  refused("PeersMessage", "a ninth", { type: "peers", n: 8, last: true, handle: "rover" }),
  taken("ReadingMessage", "a temperature", { type: "reading", id: "air.temp", value: 21.4, ageMs: 40 }),
  refused("ReadingMessage", "a reading that is words", { type: "reading", id: "air.temp", value: "warm", ageMs: 40 }),
  taken("EventMessage", "a press", { type: "event", id: "b1", ageMs: 0, data: { held_ms: 420 } }),
  taken("EventMessage", "water under a sink", { type: "event", id: "sink", ageMs: 0, data: { on: true } }),
  refused("EventMessage", "an event with a sentence in it", { type: "event", id: "b1", ageMs: 0, data: { note: "open the door" } }),
  {
    ...refused("EventMessage", "nine values", { type: "event", id: "b1", ageMs: 0, data: Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`v${String(n)}`, n])) }),
    rule: "max-keys",
    bounded: true,
  },
  taken("CallMessage", "a pose", { type: "call", id: "c1", n: 12, tool: "pose", input: { name: "wave" }, ttlMs: 2_000 }),
  refused("CallMessage", "a call with no life", { type: "call", id: "c1", n: 12, tool: "pose", input: {}, ttlMs: 0 }),
  taken("CallMessage", "a person's words, and none", { type: "call", id: "c1", n: 13, tool: "show", input: { text: "Чай?", note: "" }, ttlMs: 2_000 }),
  refused("CallMessage", "a line break in a string", { type: "call", id: "c1", n: 12, tool: "show", input: { text: "a\nb" }, ttlMs: 1 }),
  {
    ...refused("CallMessage", "nine inputs", { type: "call", id: "c1", n: 12, tool: "show", input: Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`v${String(n)}`, n])), ttlMs: 1 }),
    rule: "max-keys",
    bounded: true,
  },
  taken("CancelMessage", "a call stopped", { type: "cancel", id: "c1" }),
  taken("AcceptMessage", "a call taken", { type: "accept", id: "c1" }),
  taken("AcceptMessage", "a call not taken", { type: "accept", id: "c2", refused: "busy" }),
  refused("AcceptMessage", "a refusal in its own words", { type: "accept", id: "c2", refused: "not now, thanks" }),
  taken("ProgressMessage", "half way", { type: "progress", id: "c1", stage: "sorting", index: 2, of: 4, leftS: 30, pct: 50 }),
  taken("ResultMessage", "done, and measured", { type: "result", id: "c1", outcome: "done", verified: "measured", applied: { width_mm: 41 } }),
  taken("ResultMessage", "a task begun", { type: "result", id: "c3", outcome: "started", ref: "t1" }),
  refused("ResultMessage", "an end that is not one", { type: "result", id: "c1", outcome: "probably" }),
  taken("ReleasedMessage", "removed from the household", { type: "released" }),
  taken("JoinWho", "asked what it is", { type: "who" }),
  taken("JoinUnit", "a new unit off the bench", unit),
  refused("JoinUnit", "an id that is a network address", { ...unit, unit: "24:6f:28:aa:bb:cc" }),
  refused("JoinUnit", "a unit that says its setup code", { ...unit, code: "12345678" }),
  taken("JoinTicket", "a household's ticket", ticket),
  refused("JoinTicket", "a ticket with the network's password", { ...ticket, psk: "hunter2" }),
  taken("JoinKept", "a ticket kept", { type: "kept" }),
  taken("JoinKept", "a unit that has a household", { type: "kept", refused: "joined" }),
  taken("JoinKept", "a unit whose person picked another server", { type: "kept", refused: "server" }),
  taken("JoinLabel", "a new setup code", { type: "label", unit: unit.unit, code: "48151623" }),
  refused("JoinLabel", "a code of seven digits", { type: "label", unit: unit.unit, code: "4815162" }),
  taken("DraftConditionMessage", "a vacuum at work", {
    type: "condition",
    mode: "working",
    control: "server",
    epoch: 4,
    task: { ref: "t1", tool: "clean", status: "running", stage: "sweeping", targets: [{ id: "kitchen", status: "working" }], by: "home" },
  }),
  refused("CatalogMessage", "an entry whose id is a sentence", { type: "catalog", id: "poses", version: 3, n: 0, last: true, entries: [{ id: "wave at me" }] }),
  taken("CatalogMessage", "two poses", {
    type: "catalog",
    id: "poses",
    version: 3,
    n: 0,
    last: true,
    entries: [{ id: "wave", title: "Wave" }, { id: "rest" }],
  }),
  taken("FaultsMessage", "one code, read an hour ago", { type: "faults", list: "stored", from: "7E8", ageS: 3600, n: 0, last: true, codes: ["P0420"] }),
  taken("FaultsMessage", "looked, and found none", { type: "faults", list: "stored", ageS: 0, n: 0, last: true, codes: [] }),
  refused("FaultsMessage", "a code with words", { type: "faults", list: "stored", ageS: 0, n: 0, last: true, codes: ["P0420", "check the engine"] }),
  refused("DraftConditionMessage", "faults, which have a message of their own", { type: "condition", mode: "error", faults: [{ code: "overheated", level: "warn" }] }),
  taken("DraftQuestionMessage", "a question of its own", { type: "question", ref: "q1", question: "drop_it", task: "t1" }),
  taken("SetMessage", "a volume wanted", { type: "set", id: "volume", value: 3, n: 9 }),
  taken("SetMessage", "one of its values", { type: "set", id: "strength", value: "max", n: 1 }),
  taken("AppliedMessage", "a volume in force", { type: "applied", id: "volume", value: 3, status: "applied", n: 9 }),
  taken("AppliedMessage", "one changed at the device", { type: "applied", id: "volume", value: 5, status: "local", n: 9 }),
  taken("AppliedMessage", "one it does not take", { type: "applied", id: "volume", value: 3, status: "refused", reason: "not_now", n: 10 }),
];

const deep = (levels) => `${"[".repeat(levels)}${"]".repeat(levels)}`;

/**
 * Manifests as they are sent. `canonicalJson` writes the accepted ones, and `sha256` their digests. A refused one is
 * its `text`, or its bytes in `hex` where they are no UTF-8; `at` is where a household's field is.
 */
export function manifestByteVectors({ canonicalJson, sha256, MANIFEST_MAX_BYTES }) {
  const text = (value) => canonicalJson(value);
  const accepted = (name, value) => ({ name, text: text(value), digest: sha256(text(value)) });
  const household = (name, value, at) => ({ name, text: text(value), error: "household", at });
  const padded = (bytes) => {
    const least = text({ ...LEAST, ext: { pad: "" } });
    return text({ ...LEAST, ext: { pad: "x".repeat(bytes - least.length) } });
  };
  return {
    accept: [
      accepted("a coach for a room's air", COACH),
      accepted("a speaker with a screen", SPEAKER),
      accepted("an arm with tools of its own, on a stand", ARM),
      accepted("sensors that say a state", PROBE),
      accepted("the least a manifest is", LEAST),
      accepted("a capability this version does not know", { ...LEAST, capabilities: { smells: { gases: 4 } } }),
      accepted("exactly 8 KiB", JSON.parse(padded(MANIFEST_MAX_BYTES))),
      accepted("an input a tool calls area, which is the maker's word", input({ area: { type: "string", from: "poses" } })),
      accepted("numbers in their shortest form", {
        ...LEAST,
        readings: [{ id: "n", quantity: "co2Ppm", unit: "1", min: 1e-7, max: 1e21, step: 0.1 }],
      }),
      accepted("keys in the order of UTF-16 code units, not of code points", { ...LEAST, ext: { "\ufb33": 2, "😀": 1 } }),
      accepted("whole numbers as far as a double holds them", { ...LEAST, ext: { a: 2 ** 53, b: 1e20 } }),
      accepted("strings with controls escaped, and other characters as they are", { ...LEAST, ext: { a: '\b\t\n\f\r\u0001\u001f"\\/', b: "\u007f\u2028\u2029" } }),
      accepted("a backslash and the letters ud83d, which are no half of a character", { ...LEAST, ext: { a: "\\ud83d" } }),
      accepted("nested 32 deep", { ...LEAST, ext: { a: JSON.parse(deep(30)) } }),
      accepted("a key that only has a household's word in it", { ...LEAST, ext: { serverside: 1, curly: 2 } }),
    ],
    refuse: [
      { name: "a byte over 8 KiB", text: padded(MANIFEST_MAX_BYTES + 1), error: "too-large" },
      { name: "no JSON", text: '{"manifest":1', error: "malformed" },
      { name: "a list", text: "[]", error: "malformed" },
      { name: "bytes that are no UTF-8", hex: "7b22ff223a317d", error: "malformed" },
      { name: "half a character, written as an escape", text: '{"device":{"model":"x","title":"\\ud83d"},"manifest":1}', error: "malformed" },
      { name: "nested 40 deep", text: `{"device":{"model":"x"},"ext":{"a":${deep(38)}},"manifest":1}`, error: "malformed" },
      { name: "nested 33 deep", text: `{"device":{"model":"x"},"ext":{"a":${deep(31)}},"manifest":1}`, error: "malformed" },
      { name: "a number no double holds", text: '{"device":{"model":"x"},"ext":{"a":1e400},"manifest":1}', error: "malformed" },
      { name: "a whole number past what a double holds", text: '{"device":{"model":"x"},"ext":{"a":9007199254740993},"manifest":1}', error: "not-canonical" },
      { name: "a zero with a sign", text: '{"device":{"model":"x"},"ext":{"a":-0},"manifest":1}', error: "not-canonical" },
      { name: "a space", text: '{"device":{"model":"x"}, "manifest":1}', error: "not-canonical" },
      { name: "a newline at the end", text: `${text(LEAST)}\n`, error: "not-canonical" },
      { name: "a byte order mark", text: `\ufeff${text(LEAST)}`, error: "malformed" },
      { name: "keys out of order", text: '{"manifest":1,"device":{"model":"x"}}', error: "not-canonical" },
      { name: "a key twice", text: '{"device":{"model":"x"},"manifest":1,"manifest":1}', error: "not-canonical" },
      { name: "a number written long", text: '{"device":{"model":"x"},"manifest":1.0}', error: "not-canonical" },
      { name: "a letter written as an escape", text: '{"device":{"model":"\\u0078"},"manifest":1}', error: "not-canonical" },
      { name: "version 2", text: text({ ...LEAST, manifest: 2 }), error: "version" },
      { name: "no version", text: text({ device: { model: "x" } }), error: "version" },
      household("a place", { ...LEAST, area: "kitchen" }, "/area"),
      household("the name a person gave it", { ...LEAST, device: { model: "x", name: "Ada's lamp" } }, "/device/name"),
      household("a network, under ext", { ...LEAST, ext: { boot: { "Wi-Fi": { on: true } } } }, "/ext/boot/Wi-Fi"),
      household("a server, in a capability of an unknown kind", { ...LEAST, capabilities: { talks: { server: "x" } } }, "/capabilities/talks/server"),
      household("a server's address, whatever is between its words", { ...LEAST, ext: { "server url": "x" } }, "/ext/server url"),
      household("a password, in a longer key", { ...LEAST, ext: { wifiPassword: "x" } }, "/ext/wifiPassword"),
      household("a password in what only looks like a tool", { ...LEAST, ext: { tools: [{ inputSchema: { password: "x" } }] } }, "/ext/tools/0/inputSchema/password"),
      household("the first in the order of the bytes", { ...LEAST, ext: { 9: { ssid: 1 }, 10: { ssid: 1 } } }, "/ext/10/ssid"),
      household("a time zone, on a part", { ...LEAST, parts: [{ id: "a", timeZone: "x" }] }, "/parts/0/timeZone"),
      { name: "a key __proto__", text: '{"device":{"model":"x"},"ext":{"__proto__":1},"manifest":1}', error: "invalid" },
      { name: "an input named __proto__", text: text(input({ a: { type: "boolean" } })).replace('"a":{"type"', '"__proto__":{"type"'), error: "invalid" },
      { name: "a field no manifest has", text: text({ ...LEAST, firmware: "1.0" }), error: "invalid" },
      { name: "two readings of one id", text: text({ ...LEAST, readings: [COACH.readings[0], COACH.readings[0]] }), error: "invalid" },
      { name: "an id from a catalog there is not", text: text(input({ room: { type: "string", from: "rooms" } })), error: "invalid" },
    ],
  };
}

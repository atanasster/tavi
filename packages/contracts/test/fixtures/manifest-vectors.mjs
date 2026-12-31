/**
 * The accept and reject vectors for a device's manifest and the messages about it. `scripts/export-schemas.mjs` writes
 * `docs/schemas/vectors/device-manifest-bytes.json` from `manifestByteVectors` (a manifest as it is sent, read whole:
 * its size, its canonical form, its version, a household's fields, its schema), and the schema-only cases go into
 * `device-manifest.json` and `device-messages.json` with the rest of `SCHEMA_VECTORS`.
 *
 * Plain data, so the export script reads it without a build.
 */

import { ARM, CAR, COACH, GRIPPING, HEAD, LEAST, PROBE, SPEAKER } from "./sample-manifests.mjs";

const parts = (...all) => ({ ...LEAST, parts: all });
const [AIR, LIGHT] = COACH.parts;
const [GRIP] = GRIPPING.commands;
/** A device with one cluster of its own, that has these. */
const own = (elements) => ({ ...LEAST, parts: [{ id: "a", types: ["Own.Thing"] }], clusters: [{ id: "Thing", ...elements }] });
const command = (value) => own({ commands: [{ id: "Do", says: "It does.", does: "write", ...value }] });
const field = (value) => command({ fields: [{ id: "A", ...value }] });
const setting = (value) => own({ attributes: [{ id: "Pace", title: "Pace", level: "preference", ...value }] });
const VALUES = { type: "enum", values: ["slow", "quick"], default: "slow" };
/** A setting that needs a restart, one of each other kind, and a list that the device fills. */
const SETTINGS = own({
  attributes: [
    { id: "Pace", title: "Pace", level: "preference", applies: "restart", ...VALUES },
    { id: "Steps", title: "Steps", level: "behaviour", type: "integer", min: 1, max: 9, step: 2, default: 3, unit: "1" },
    { id: "Slack", title: "Slack", level: "safety", type: "number", min: 0, max: 1, default: 0.5 },
    { id: "Loud", title: "Loud", level: "private", type: "boolean", default: false },
    { id: "Bins", type: "list", max: 8 },
  ],
  commands: [{ id: "Sort", says: "Sorts into a bin.", does: "move", fields: [{ id: "Bin", type: "text", max: 32, from: "Bins" }] }],
});
const measure = (id, unit) => ({ id, types: ["Tavi.Measure"], is: { "Measure.Quantity": "other", "Measure.Unit": unit } });
const faults = (id, level = "warn") => ({ id, title: "Stored faults", types: ["Tavi.Faults"], is: { "Faults.Level": level } });
const clusters = (name, value) => ({ name, value, valid: false, rule: "manifest.clusters" });

/** The schema-only cases of `device-manifest.schema.json`. */
export const MANIFEST_VECTORS = [
  { name: "a coach for a room's air", value: COACH, valid: true },
  { name: "a speaker with a screen", value: SPEAKER, valid: true },
  { name: "an arm with commands of its own, on a stand", value: ARM, valid: true },
  { name: "a sensor of a leak, a door and a room", value: PROBE, valid: true },
  { name: "a car's reader, which comes and goes", value: CAR, valid: true },
  { name: "the least a manifest is", value: LEAST, valid: true },
  { name: "anything under ext", value: { ...LEAST, ext: { "works.example": { calibration: [1, 2] } } }, valid: true },
  { name: "no model", value: { ...HEAD, device: { title: "A thing" } }, valid: false },
  { name: "another model than the standard's", value: { ...LEAST, model: "mine" }, valid: false },
  { name: "a version of the standard that this is not", value: { ...LEAST, revision: "1.0" }, valid: false },
  { name: "a field no manifest has", value: { ...LEAST, firmware: "1.0" }, valid: false },
  { name: "a title of 41 characters", value: { ...LEAST, device: { model: "x", title: "ж".repeat(41) } }, valid: false },
  { name: "a title of 40, counted as characters", value: { ...LEAST, device: { model: "x", title: "😀".repeat(40) } }, valid: true },
  { name: "a line break in about", value: { ...LEAST, about: "One.\nTwo." }, valid: false },
  { name: "a part with no type", value: parts({ id: "a" }), valid: false },
  { name: "a part whose id is a sentence", value: parts({ ...LIGHT, id: "the light" }), valid: false },
  { name: "thirty-three parts", value: parts(...Array.from({ length: 33 }, (_, n) => ({ ...LIGHT, id: `l${String(n)}` }))), valid: false },
  { name: "units as UCUM writes them", value: parts(...["[degF]", "m/s2", "{beat}/min", "10*3/uL", "%"].map((unit, n) => measure(`u${String(n)}`, unit))), valid: true },
  clusters("a unit that is a chat template's token", parts(measure("t", "<|im_start|>"))),
  clusters("a quantity that is a sentence", parts({ ...measure("t", "%"), is: { "Measure.Quantity": "how wet it is", "Measure.Unit": "%" } })),
  clusters("a type that there is not", parts({ id: "a", types: ["Tavi.Smell"] })),
  clusters("a type twice", parts({ id: "a", types: ["LightSensor", "LightSensor"] })),
  clusters("a cluster of its own that it has not", parts({ id: "a", types: ["Own.Smell"] })),
  clusters("a cluster of its own that no part has", { ...LEAST, clusters: [{ id: "Smell", commands: [{ id: "Sniff", says: "Sniffs.", does: "read" }] }] }),
  clusters("a cluster of its own by the name of another", { ...parts({ id: "a", types: ["Own.Screen"] }), clusters: [{ id: "Screen", commands: [{ id: "Wipe", says: "Wipes.", does: "write" }] }] }),
  clusters("two parts of one id", parts(LIGHT, LIGHT)),
  { name: "two readings of one name, which their parts tell apart", value: parts(measure("temperature", "Cel"), { id: "air", types: ["TemperatureSensor"] }), valid: true },
  clusters("a line break in what its faults are", parts({ ...faults("stored"), is: { "Faults.Level": "warn", "Faults.About": "One.\nTwo." } })),
  clusters("an element that there is not", parts({ ...LIGHT, has: ["IlluminanceMeasurement.Colour"] })),
  clusters("an element twice", parts({ ...AIR, has: ["Sampling.Now", "Sampling.Now"] })),
  clusters("a value of an element that there is not", parts({ ...LIGHT, is: { "Tavi.Colour": 1 } })),
  clusters("what it measures now, written in its manifest", parts({ ...LIGHT, is: { "IlluminanceMeasurement.MeasuredValue": 5 } })),
  clusters("a value of another form", { ...LEAST, is: { "Board.Reach": true } }),
  clusters("a way to be reached that there is not", { ...LEAST, is: { "Board.Reach": "seldom" } }),
  clusters("a microphone that does not say what opens it", parts({ id: "mic", types: ["Tavi.Hearing"], is: { "Hearing.Echo": "none" } })),
  clusters("a power source of no kind", { ...LEAST, types: ["PowerSource"] }),
  clusters("a contact sensor that does not say of what", parts({ id: "a", types: ["ContactSensor"] })),
  clusters("a light sensor on a door", parts({ ...LIGHT, tags: ["Door"] })),
  clusters("a goal twice", parts({ id: "a", types: ["Tavi.Mover"], is: { "Move.Kind": "head", "Move.Goals": ["turn", "turn"] } })),
  { name: "a part's reading as often as a setting says", value: parts(AIR), valid: true },
  { name: "one that is measured with another", value: parts(AIR, { ...LIGHT, types: ["LightSensor", "Tavi.Sampler"], is: { "Sampling.With": "air" } }), valid: true },
  clusters("one measured with a part that has no times", parts(LIGHT, { ...measure("b", "%"), types: ["Tavi.Measure", "Tavi.Sampler"], is: { "Measure.Quantity": "other", "Measure.Unit": "%", "Sampling.With": "light" } })),
  clusters("a sampler of nothing", parts({ id: "a", types: ["Tavi.Sampler"], is: { "Sampling.Every": { default: 60 } } })),
  { name: "a reading that a setting corrects", value: parts({ id: "a", types: ["TemperatureSensor", "Tavi.Sampler"], has: ["Sampling.Offset"] }), valid: true },
  clusters("a correction of two", parts({ id: "a", types: ["TemperatureSensor", "HumiditySensor", "Tavi.Sampler"], has: ["Sampling.Offset"] })),
  clusters("a setting whose least is above its greatest", parts({ ...AIR, is: { "Sampling.Every": { min: 600, max: 60 } } })),
  clusters("a setting's default outside its range", parts({ ...AIR, is: { "Sampling.Every": { min: 60, max: 3_600, default: 30 } } })),
  clusters("a setting that goes further than its cluster lets it", parts({ ...AIR, is: { "Sampling.Every": { min: 0 } } })),
  { name: "settings of its own, and a list that it fills", value: SETTINGS, valid: true },
  { name: "a setting of its own that is free text", value: setting({ type: "text", max: 32, default: "x" }), valid: false },
  { name: "a setting of its own with no title", value: own({ attributes: [{ id: "Pace", level: "preference", ...VALUES }] }), valid: false },
  clusters("its default that is no value", setting({ ...VALUES, default: "fast" })),
  clusters("its value twice", setting({ ...VALUES, values: ["slow", "slow"] })),
  clusters("a setting and a command of one name", own({ attributes: [{ id: "Pace", title: "Pace", level: "preference", ...VALUES }], commands: [{ id: "Pace", says: "Paces.", does: "move" }] })),
  { name: "a command that does not say what it does", value: own({ commands: [{ id: "Do", does: "write" }] }), valid: false },
  { name: "a command named as a tool is", value: own({ commands: [{ id: "do_it", says: "It does.", does: "write" }] }), valid: false },
  { name: "a field that is an object", value: field({ type: "object" }), valid: false },
  { name: "words with no limit", value: field({ type: "text" }), valid: false },
  { name: "words of 129", value: field({ type: "text", max: 129 }), valid: false },
  { name: "a pattern with a group", value: field({ type: "text", max: 32, pattern: "^(a+)+$" }), valid: false },
  { name: "a pattern of a hyphen alone", value: field({ type: "text", max: 4, pattern: "^[-]+$" }), valid: true },
  { name: "a pattern of no characters", value: field({ type: "text", max: 4, pattern: "^[]+$" }), valid: false },
  { name: "nine fields", value: command({ fields: Array.from({ length: 9 }, (_, n) => ({ id: `P${String(n)}`, type: "boolean" })) }), valid: false },
  clusters("a pattern whose least is above its most", field({ type: "text", max: 9, pattern: "^[a-z]{9,1}$" })),
  clusters("a field whose least is above its greatest", field({ type: "integer", min: 9, max: 1 })),
  clusters("two fields of one name", command({ fields: [GRIP.fields[0], GRIP.fields[0]] })),
  clusters("a stage twice", command({ stages: ["a", "a"] })),
  clusters("an id from a list that there is not", field({ type: "text", max: 32, from: "Bins" })),
  { name: "the faults a car's reader reads", value: { ...CAR, parts: [faults("stored"), faults("pending", "info")] }, valid: true },
  clusters("five lists of faults", parts(...Array.from({ length: 5 }, (_, n) => faults(`f${String(n)}`)))),
  clusters("faults of a level there is not", parts(faults("stored", "alarm"))),
  { name: "a rule it suggests", value: { ...LEAST, suggests: [{ on: "red", do: "stop", to: "mover" }, { on: "b1", do: "ask" }] }, valid: true },
  { name: "a suggestion with words", value: { ...LEAST, suggests: [{ on: "red", do: "say", words: "Hello" }] }, valid: false },
  { name: "a suggestion that names a device", value: { ...LEAST, suggests: [{ on: "red", do: "stop", to: "rover" }] }, valid: false },
  clusters("a leak sensor on what comes and goes", { ...CAR, parts: [PROBE.parts[0]] }),
  clusters("a smoke alarm on what comes and goes", { ...CAR, parts: [{ id: "alarm", types: ["SmokeCoAlarm"], has: ["SmokeCoAlarm.SmokeState"] }] }),
  { name: "a door and a seat on what comes and goes", value: { ...CAR, parts: PROBE.parts.slice(1) }, valid: true },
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
  taken("HasMessage", "a manifest's digest and size", { type: "has", digest, bytes: 8_192 }),
  refused("HasMessage", "a manifest over 8 KiB", { type: "has", digest, bytes: 8_193 }),
  taken("ManifestWantMessage", "a manifest the server has not seen", { type: "want", digest }),
  taken("ManifestPieceMessage", "the last piece", { type: "manifest", n: 7, text: '"unit":"lx"}]}', last: true }),
  refused("ManifestPieceMessage", "an empty piece", { type: "manifest", n: 0, text: "", last: true }),
  taken("ReportMessage", "a temperature and a humidity", { type: "report", v: { "1/1026/0": 2_140, "1/1029/0": 4_800 }, ageMs: 40 }),
  refused("ReportMessage", "a value by its name", { type: "report", v: { temperature: 2_140 }, ageMs: 40 }),
  {
    ...refused("ReportMessage", "seventeen values", { type: "report", v: Object.fromEntries(Array.from({ length: 17 }, (_, n) => [`${String(n)}/1026/0`, 1])), ageMs: 0 }),
    rule: "max-keys",
    bounded: true,
  },
  taken("HappenedMessage", "a button let go", { type: "event", p: "3/59/3", v: { 0: 1, 64: 420 }, ageMs: 2 }),
  taken("HappenedMessage", "one with nothing more to say", { type: "event", p: "0/4294048769/0", ageMs: 0 }),
  refused("HappenedMessage", "a path of two numbers", { type: "event", p: "3/59", ageMs: 0 }),
  taken("WriteMessage", "a volume wanted, as a level", { type: "set", p: "2/8/0", v: 102, n: 9 }),
  refused("WriteMessage", "one wanted under no number", { type: "set", p: "2/8/0", v: 102 }),
  taken("WrittenMessage", "a volume in force", { type: "applied", p: "2/8/0", v: 102, status: "applied", n: 9 }),
  taken("CommandMessage", "a pose", { type: "call", p: "1/4294048775/0", v: { 0: "wave" }, id: "c1", n: 12, ttlMs: 2_000 }),
  taken("CommandMessage", "a cue, which is not answered", { type: "call", p: "4/4294048778/0", v: { 0: 2, 1: false } }),
  refused("CommandMessage", "a call with no life", { type: "call", p: "1/4294048775/0", id: "c1", n: 12, ttlMs: 0 }),
  taken("ResultWire", "done, and measured", { type: "result", id: "c1", outcome: "done", v: { 0: 41.5 }, applied: { 1: 0.3 }, verified: "measured" }),
  refused("ResultWire", "an answer by its name", { type: "result", id: "c1", outcome: "done", v: { width_mm: 41.5 } }),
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

const mover = (id, kind) => ({ id, types: ["Tavi.Mover"], is: { "Move.Kind": kind } });
const hearing = (id, more = {}) => ({ id, types: ["Tavi.Hearing"], is: { "Hearing.Trigger": "push", "Hearing.Echo": "none", ...more } });
const every = (id) => ({ id, types: ["TemperatureSensor", "Tavi.Sampler"], is: { "Sampling.Every": { min: 60, max: 3_600, default: 300 } } });
/** Of a speaker's part that has a cluster of its own besides. */
const amplifier = (cluster) => ({
  ...parts({ id: "amp", types: ["Speaker", "Own.Amp"] }, { id: "bell", types: ["Speaker"] }),
  clusters: [{ id: "Amp", ...cluster }],
});
/** What no part says alone, and what is refused of the device that they make. */
const REFUSED_TOGETHER = [
  ["two parts that hear", parts(hearing("a"), hearing("b")), "/parts/1"],
  ["a sound rate that no server hears by", parts(hearing("a", { "Hearing.RateHz": 48_000 })), "/parts/0/is/Hearing.RateHz"],
  ["a measurement whose least is above its greatest", parts({ ...measure("n", "1"), is: { ...measure("n", "1").is, "Measure.Min": 90, "Measure.Max": 10 } }), "/parts/0/is"],
  ["the same of one of the standard's", parts({ id: "a", types: ["TemperatureSensor"], is: { "TemperatureMeasurement.MinMeasuredValue": 6_000, "TemperatureMeasurement.MaxMeasuredValue": -1_000 } }), "/parts/0/is"],
  ["two settings of one name", amplifier({ attributes: [{ id: "Volume", title: "How loud", type: "integer", min: 0, max: 9, default: 1, level: "safety" }] })],
  ["a name too long for a message", parts(every("greenhouse-north-wall"), every("greenhouse-south-wall"))],
  [
    "a field with a value twice",
    { ...parts({ id: "a", types: ["Own.Mixing"] }), clusters: [{ id: "Mixing", commands: [{ id: "Mix", says: "Mixes.", does: "write", fields: [{ id: "How", type: "enum", values: ["soft", "soft"] }] }] }] },
    "/clusters/0/commands/0/fields/0/values",
  ],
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
      accepted("an arm with commands of its own, on a stand", ARM),
      accepted("sensors that say a state", PROBE),
      accepted("the least a manifest is", LEAST),
      accepted("exactly 8 KiB", JSON.parse(padded(MANIFEST_MAX_BYTES))),
      accepted("an element whose name has a household's word in it", { ...LEAST, is: { "Board.Reach": "always" }, ext: { reach: 1 } }),
      accepted("numbers in their shortest form", parts({ id: "n", types: ["Tavi.Measure"], is: { ...measure("n", "1").is, "Measure.Min": 1e-7, "Measure.Max": 1e21, "Measure.Step": 0.1 } })),
      accepted("keys in the order of UTF-16 code units, not of code points", { ...LEAST, ext: { "\ufb33": 2, "😀": 1 } }),
      accepted("whole numbers as far as a double holds them", { ...LEAST, ext: { a: 2 ** 53, b: 1e20 } }),
      accepted("strings with controls escaped, and other characters as they are", { ...LEAST, ext: { a: '\b\t\n\f\r\u0001\u001f"\\/', b: "\u007f\u2028\u2029" } }),
      accepted("a backslash and the letters ud83d, which are no half of a character", { ...LEAST, ext: { a: "\\ud83d" } }),
      accepted("nested 32 deep", { ...LEAST, ext: { a: JSON.parse(deep(30)) } }),
      accepted("a key that only has a household's word in it", { ...LEAST, ext: { serverside: 1, curly: 2 } }),
    ],
    refuse: [
      { name: "a byte over 8 KiB", text: padded(MANIFEST_MAX_BYTES + 1), error: "too-large" },
      { name: "no JSON", text: '{"manifest":2', error: "malformed" },
      { name: "a list", text: "[]", error: "malformed" },
      { name: "bytes that are no UTF-8", hex: "7b22ff223a317d", error: "malformed" },
      { name: "half a character, written as an escape", text: '{"device":{"model":"x","title":"\\ud83d"},"manifest":2}', error: "malformed" },
      { name: "nested 40 deep", text: `{"device":{"model":"x"},"ext":{"a":${deep(38)}},"manifest":2}`, error: "malformed" },
      { name: "nested 33 deep", text: `{"device":{"model":"x"},"ext":{"a":${deep(31)}},"manifest":2}`, error: "malformed" },
      { name: "a number no double holds", text: '{"device":{"model":"x"},"ext":{"a":1e400},"manifest":2}', error: "malformed" },
      { name: "a whole number past what a double holds", text: '{"device":{"model":"x"},"ext":{"a":9007199254740993},"manifest":2}', error: "not-canonical" },
      { name: "a zero with a sign", text: '{"device":{"model":"x"},"ext":{"a":-0},"manifest":2}', error: "not-canonical" },
      { name: "a space", text: '{"device":{"model":"x"}, "manifest":2}', error: "not-canonical" },
      { name: "a newline at the end", text: `${text(LEAST)}\n`, error: "not-canonical" },
      { name: "a byte order mark", text: `\ufeff${text(LEAST)}`, error: "malformed" },
      { name: "keys out of order", text: '{"manifest":2,"device":{"model":"x"}}', error: "not-canonical" },
      { name: "a key twice", text: '{"device":{"model":"x"},"manifest":2,"manifest":2}', error: "not-canonical" },
      { name: "a number written long", text: '{"device":{"model":"x"},"manifest":2.0}', error: "not-canonical" },
      { name: "a letter written as an escape", text: '{"device":{"model":"\\u0078"},"manifest":2}', error: "not-canonical" },
      { name: "version 1", text: text({ ...LEAST, manifest: 1 }), error: "version" },
      { name: "no version", text: text({ device: { model: "x" } }), error: "version" },
      household("a place", { ...LEAST, area: "kitchen" }, "/area"),
      household("the name a person gave it", { ...LEAST, device: { model: "x", name: "Ada's lamp" } }, "/device/name"),
      household("a network, under ext", { ...LEAST, ext: { boot: { "Wi-Fi": { on: true } } } }, "/ext/boot/Wi-Fi"),
      household("a server, among what an element is", { ...LEAST, is: { server: "x" } }, "/is/server"),
      household("a server's address, whatever is between its words", { ...LEAST, ext: { "server url": "x" } }, "/ext/server url"),
      household("a password, in a longer key", { ...LEAST, ext: { wifiPassword: "x" } }, "/ext/wifiPassword"),
      household("a password in what only looks like an element", { ...LEAST, ext: { "Wifi.Password": "x" } }, "/ext/Wifi.Password"),
      household("a password in what only looks like the values of a part", { ...LEAST, ext: { is: { "Wifi.Password": "x" } } }, "/ext/is/Wifi.Password"),
      household("the first in the order of the bytes", { ...LEAST, ext: { 9: { ssid: 1 }, 10: { ssid: 1 } } }, "/ext/10/ssid"),
      household("a time zone, on a part", { ...LEAST, parts: [{ id: "a", timeZone: "x" }] }, "/parts/0/timeZone"),
      { name: "a key __proto__", text: '{"device":{"model":"x"},"ext":{"__proto__":1},"manifest":2}', error: "invalid" },
      { name: "a value of an element named __proto__", text: text({ ...LEAST, is: { "Board.Reach": "always" } }).replace('"Board.Reach"', '"__proto__"'), error: "invalid" },
      { name: "a field no manifest has", text: text({ ...LEAST, firmware: "1.0" }), error: "invalid" },
      { name: "two parts of one id", text: text(parts(LIGHT, LIGHT)), error: "invalid", at: "/parts/1/id" },
      ...REFUSED_TOGETHER.map(([name, manifest, at]) => ({ name, text: text(manifest), error: "invalid", ...(at === undefined ? {} : { at }) })),
      { name: "a type that there is not", text: text(parts({ id: "a", types: ["LightSensor", "Tavi.Smell"] })), error: "invalid", at: "/parts/0/types/1" },
    ],
  };
}

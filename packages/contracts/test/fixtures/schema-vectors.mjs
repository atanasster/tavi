/**
 * The accept and reject vectors for the contracts' JSON Schemas (`docs/schemas/vectors/<contract>.json`), written by
 * `scripts/export-schemas.mjs`. Each case names the definition it is checked against (`schema`, a `$defs` id of
 * `docs/schemas/<contract>.schema.json`), the value, whether it is valid, and for a case a rule decides, that rule
 * (`SCHEMA_RULES`). A rule's case passes a validator that checks only the schema unless it is marked `bounded`: it
 * breaks a `maxLength` or `maxProperties` the rule gives, which the schema checks too (even where Tavi drops the value
 * rather than refuse it).
 *
 * Plain data, so the export script reads it without a build. `tests/schemas.test.ts` checks that Zod gives every
 * stated result, for the stated rule, that ajv gives the schema-only result, and that every rule has a rejecting case (or
 * is listed in `LENIENT_RULES`).
 */

const card = { rev: 1, cardId: "c1", slot: "main", kind: "message", title: "Lunch is ready", confirm: "tap", armMs: 0, ttlMs: 30_000, tainted: false };
const approval = { ...card, cardId: "a1", slot: "approval", kind: "approval", title: "Open the door?", confirm: "hold", armMs: 300 };
const capabilities = {
  catalog: ["face", "caption"],
  face: "procedural",
  width: 240,
  height: 240,
  shape: "round",
  color: "rgb565",
  update: "fast",
  pointer: "none",
  buttons: 0,
  text: { scripts: ["latin"], lines: 2, columns: 20 },
};
const limits = { panDeg: 90, tiltDeg: 30, turnDeg: 180, moveCm: 100 };
const envelope = { protocolVersion: 9, epoch: "e1", sequence: 3, runId: "r1", attemptId: "a1", at: "2026-12-06T08:00:00.000Z" };
const askedApproval = {
  ...envelope,
  kind: "approval.required",
  callId: "call-1",
  toolName: "house.door",
  summary: "Open the front door",
  input: {},
  steps: 2,
  approvalId: "apr_1",
};
const pack = (id, needs = []) => ({
  id,
  title: id,
  kind: "plugin",
  plugins: [],
  packages: [],
  external: [],
  needs,
  uses: [],
  platforms: null,
  installedBytes: 0,
  cost: [],
});
const manifest = {
  schema: 1,
  version: "0.6.0",
  node: ">=24.15.0",
  generatedAt: "2026-12-06T08:00:00.000Z",
  profiles: { device: ["core"], full: ["core", "browser"] },
  packs: [pack("core"), pack("browser", ["core"])],
};

/** Rules no case can show refusing: the node is wrapped so that a value breaking the rule is dropped, not refused. */
export const LENIENT_RULES = {
  "text-ref.params": "A response's error.i18n that breaks it is dropped, and the response still parses.",
  "text-ref.depth": "A response's error.i18n that breaks it is dropped, and the response still parses.",
};

export const SCHEMA_VECTORS = {
  device: [
    { name: "an utterance", schema: "DevicePayload", value: { action: "utterance", text: "What time is it?", utteranceId: "u1" }, valid: true },
    {
      name: "a blank utterance",
      schema: "DevicePayload",
      value: { action: "utterance", text: "   ", utteranceId: "u1" },
      valid: false,
      rule: "device.utterance.words",
    },
    { name: "an action no device sends", schema: "DevicePayload", value: { action: "dance" }, valid: false },
    {
      name: "a forced load, which only the owner's own endpoint takes (the device endpoint answers it NOT_AUTHORIZED)",
      schema: "DevicePayload",
      value: { action: "simulate", qos: null },
      valid: true,
    },
    { name: "a forced load of no level", schema: "DevicePayload", value: { action: "simulate", qos: "high" }, valid: false },
    { name: "a field the owner does not know", schema: "DevicePayload", value: { action: "wake", volume: 3 }, valid: false },
    { name: "a watch of two cameras", schema: "DevicePayload", value: { action: "watch", cameras: [{ id: "cam0" }, { id: "cam1", facing: "back" }] }, valid: true },
    {
      name: "a watch naming one camera twice",
      schema: "DevicePayload",
      value: { action: "watch", cameras: [{ id: "cam0" }, { id: "cam0" }] },
      valid: false,
      rule: "device.cameras.unique",
    },
    { name: "a sensor kind", schema: "DevicePayload", value: { action: "sensor", kind: "presence.entered", eventId: "p1", data: { count: 1 } }, valid: true },
    {
      name: "a sensor observation with both an event and a kind",
      schema: "DevicePayload",
      value: { action: "sensor", event: "person.appeared", kind: "presence.entered", eventId: "p1" },
      valid: false,
      rule: "device.sensor.event-or-kind",
    },
    {
      name: "a sensor observation with neither",
      schema: "DevicePayload",
      value: { action: "sensor", eventId: "p1" },
      valid: false,
      rule: "device.sensor.event-or-kind",
    },
    {
      name: "sensor data of too many keys",
      schema: "DevicePayload",
      value: { action: "sensor", kind: "env.reading", eventId: "e1", data: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`k${index}`, index])) },
      valid: false,
      rule: "max-keys",
      bounded: true,
    },
    { name: "an intent answer", schema: "DeviceUtteranceResult", value: { kind: "intent", intent: "volume.up", text: "", lang: "en", effects: [{ kind: "volume", step: 1 }] }, valid: true },
    { name: "a turn answer, with a field a later owner adds", schema: "DeviceUtteranceResult", value: { kind: "turn", taskId: "t1", subscriptionId: "s1", created: true, replay: false, later: 1 }, valid: true },
    { name: "an effect of no known kind", schema: "DeviceEffect", value: { kind: "teleport" }, valid: false },
    { name: "a timer in whole seconds", schema: "DeviceEffect", value: { kind: "timer.set", seconds: 180 }, valid: true },
    { name: "a timer of half a second", schema: "DeviceEffect", value: { kind: "timer.set", seconds: 0.5 }, valid: false },
    { name: "a speech chunk", schema: "DeviceEvent", value: { ...envelope, kind: "speech.chunk", blockId: "b1", text: "It is sunny.", chunkIndex: 0, lang: "en" }, valid: true },
    { name: "an approval asked", schema: "DeviceEvent", value: { ...askedApproval, scopeGroup: "house.*" }, valid: true },
    {
      name: "an approval whose scope is a dotted web pattern",
      schema: "DeviceEvent",
      value: { ...askedApproval, scopeGroup: "web.*" },
      valid: false,
      rule: "tool-pattern.web",
    },
    { name: "an event no device is sent", schema: "DeviceEvent", value: { ...envelope, kind: "text.delta", blockId: "b1", text: "hi" }, valid: false },
  ],
  "device-wire": [
    { name: "a hello", schema: "Hello", value: { type: "hello", protocolVersion: 9, token: "c2VjcmV0", sessionId: "s1" }, valid: true },
    { name: "a request for a command a device may not send", schema: "Request", value: { type: "request", requestId: "1", command: "run", payload: {} }, valid: false },
    { name: "a device request", schema: "Request", value: { type: "request", requestId: "1", command: "device", payload: { action: "settings" } }, valid: true },
    {
      name: "a refusal whose i18n has too many parameters: dropped, not refused",
      schema: "Response",
      value: {
        type: "response",
        requestId: "1",
        ok: false,
        error: {
          code: "NOT_AUTHORIZED",
          message: "not for a device",
          i18n: { key: "error.x", params: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`p${index}`, index])) },
        },
      },
      valid: true,
      rule: "text-ref.params",
      bounded: true,
    },
    {
      name: "a refusal whose i18n nests nine deep: dropped, not refused",
      schema: "Response",
      value: {
        type: "response",
        requestId: "1",
        ok: false,
        error: {
          code: "NOT_AUTHORIZED",
          message: "not for a device",
          i18n: Array.from({ length: 8 }).reduce((inner) => ({ key: "error.x", params: { inner } }), { key: "error.x" }),
        },
      },
      valid: true,
      rule: "text-ref.depth",
    },
  ],
  motion: [
    { name: "a version 3 hello", schema: "ControllerMotionFrame", value: { type: "hello", version: 3, limits, deadmanMs: 300 }, valid: true },
    { name: "a version 4 screen with no motors", schema: "ControllerMotionFrame", value: { type: "hello", version: 4, display: capabilities }, valid: true },
    {
      name: "a version 2 hello with no limits",
      schema: "ControllerMotionFrame",
      value: { type: "hello", version: 2 },
      valid: false,
      rule: "motion.hello.limits",
    },
    {
      name: "a version 3 hello with a screen",
      schema: "ControllerMotionFrame",
      value: { type: "hello", version: 3, limits, display: capabilities },
      valid: false,
      rule: "motion.hello.display",
    },
    { name: "a look", schema: "OwnerMotionFrame", value: { type: "goal", goal: { goal: "look_at", goalId: "g1", panDeg: 30, tiltDeg: -5, durationMs: 400 } }, valid: true },
    { name: "a goal of no known kind", schema: "OwnerMotionFrame", value: { type: "goal", goal: { goal: "jump", goalId: "g1" } }, valid: false },
    { name: "a stop", schema: "OwnerMotionFrame", value: { type: "stop" }, valid: true },
  ],
  display: [
    { name: "a message card", schema: "DisplayFrame", value: { type: "card", card }, valid: true },
    { name: "an approval card, held", schema: "DisplayFrame", value: { type: "card", card: approval }, valid: true },
    {
      name: "a title of 61 two-byte letters: 61 characters, 122 bytes",
      schema: "DisplayFrame",
      value: { type: "card", card: { ...card, title: "é".repeat(61) } },
      valid: false,
      rule: "utf8-bytes",
    },
    {
      name: "a title of 121 one-byte letters",
      schema: "DisplayFrame",
      value: { type: "card", card: { ...card, title: "a".repeat(121) } },
      valid: false,
      rule: "utf8-bytes",
      bounded: true,
    },
    {
      name: "a message card in the approval slot",
      schema: "DisplayFrame",
      value: { type: "card", card: { ...card, slot: "approval" } },
      valid: false,
      rule: "display.card.approval-slot",
    },
    {
      name: "a tainted approval",
      schema: "DisplayFrame",
      value: { type: "card", card: { ...approval, tainted: true } },
      valid: false,
      rule: "display.card.tainted",
    },
    {
      name: "an approval armed too soon",
      schema: "DisplayFrame",
      value: { type: "card", card: { ...approval, armMs: 100 } },
      valid: false,
      rule: "display.card.approval-arm",
    },
    {
      name: "a message card with choices",
      schema: "DisplayFrame",
      value: {
        type: "card",
        card: {
          ...card,
          choices: [
            { id: "x", label: "Yes" },
            { id: "y", label: "No" },
          ],
        },
      },
      valid: false,
      rule: "display.card.choices",
    },
    {
      name: "a choice card naming one choice twice",
      schema: "DisplayFrame",
      value: {
        type: "card",
        card: {
          ...card,
          kind: "choice",
          choices: [
            { id: "x", label: "Tea" },
            { id: "x", label: "Coffee" },
          ],
        },
      },
      valid: false,
      rule: "display.card.choice-ids",
    },
    { name: "a clear of a card by its id", schema: "DisplayFrame", value: { type: "clear", clear: { rev: 2, what: "card", cardId: "c1" } }, valid: true },
    {
      name: "a clear of the caption naming a card",
      schema: "DisplayFrame",
      value: { type: "clear", clear: { rev: 2, what: "caption", cardId: "c1" } },
      valid: false,
      rule: "display.clear.card-id",
    },
    {
      name: "a scene of two cards in one slot",
      schema: "DisplayFrame",
      value: {
        type: "scene",
        scene: { epoch: "s1", rev: 3, cue: { lifecycle: "idle", affect: { expression: "neutral" } }, expressive: true, cards: [card, { ...card, cardId: "c2" }] },
      },
      valid: false,
      rule: "display.scene.slots",
    },
    {
      name: "a scene of two cards with one id",
      schema: "DisplayFrame",
      value: {
        type: "scene",
        scene: { epoch: "s1", rev: 3, cue: { lifecycle: "idle", affect: { expression: "neutral" } }, expressive: true, cards: [card, { ...approval, cardId: "c1" }] },
      },
      valid: false,
      rule: "display.scene.card-ids",
    },
    { name: "a screen's capabilities", schema: "DisplayCapabilities", value: capabilities, valid: true },
    {
      name: "a catalog naming the face twice",
      schema: "DisplayCapabilities",
      value: { ...capabilities, catalog: ["face", "face"] },
      valid: false,
      rule: "display.catalog.unique",
    },
    { name: "a wake", schema: "DisplayInput", value: { inputId: "i1", rev: 3, action: "wake" }, valid: true },
    { name: "an accept naming no card", schema: "DisplayInput", value: { inputId: "i1", rev: 3, action: "accept" }, valid: false, rule: "display.input.card" },
    {
      name: "a select naming no choice",
      schema: "DisplayInput",
      value: { inputId: "i1", rev: 3, action: "select", cardId: "c1" },
      valid: false,
      rule: "display.input.choice",
    },
  ],
  embodiment: [
    { name: "a cue", schema: "EmbodimentCue", value: { lifecycle: "listening", affect: { expression: "happy" } }, valid: true },
    { name: "a cue of no known lifecycle", schema: "EmbodimentCue", value: { lifecycle: "dancing", affect: { expression: "happy" } }, valid: false },
    { name: "a speech track", schema: "SpeechTrack", value: { chunkId: "t1-0", frameMs: 50, levels: "2588", ageMs: 0 }, valid: true },
    { name: "a speech track with letters for levels", schema: "SpeechTrack", value: { chunkId: "t1-0", frameMs: 50, levels: "loud", ageMs: 0 }, valid: false },
  ],
  sensors: [
    { name: "flat data", schema: "SensorData", value: { count: 2, zone: "left", moving: true }, valid: true },
    {
      name: "data of seventeen keys",
      schema: "SensorData",
      value: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`k${index}`, index])),
      valid: false,
      rule: "max-keys",
      bounded: true,
    },
    {
      name: "data of more than 1024 bytes as JSON in nine keys",
      schema: "SensorData",
      value: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`k${index}`, "x".repeat(120)])),
      valid: false,
      rule: "utf8-bytes",
    },
    { name: "two cups on the left", schema: "SensorKind.visual.objects", value: { cup: 2, cupZone: "left" }, valid: true },
    { name: "a zone with no object", schema: "SensorKind.visual.objects", value: { cupZone: "left" }, valid: false, rule: "sensor.visual-objects" },
    {
      name: "nine objects",
      schema: "SensorKind.visual.objects",
      value: { bag: 1, book: 1, bottle: 1, bowl: 1, chair: 1, cup: 1, dog: 1, cat: 1, laptop: 1 },
      valid: false,
      rule: "sensor.visual-objects",
    },
  ],
  inspect: [
    { name: "a watch of two kinds", schema: "InspectPayload", value: { action: "watch", kinds: ["model.call", "turn.context"] }, valid: true },
    { name: "a watch of no kind", schema: "InspectPayload", value: { action: "watch", kinds: [] }, valid: false },
    { name: "a watch's answer", schema: "InspectWatchResult", value: { subscriptionId: "inspect-1", v: 1 }, valid: true },
    {
      name: "a heartbeat tick, on a watch",
      schema: "InspectFrame",
      value: {
        type: "inspect",
        subscriptionId: "inspect-1",
        seq: 3,
        at: "2026-12-06T10:00:00.000Z",
        dropped: 0,
        event: { kind: "heartbeat.tick", at: "2026-12-06T10:00:00.000Z", outcome: "nothing due" },
      },
      valid: true,
    },
    {
      name: "a model call's request carried along",
      schema: "InspectEvent",
      value: {
        kind: "model.call",
        callId: "call-1",
        connectionId: "local",
        model: "m",
        purpose: "chat",
        state: "started",
        startedAt: "2026-12-06T10:00:00.000Z",
        local: true,
        request: { messages: [] },
      },
      valid: false,
    },
    {
      name: "an outcome past 256 bytes",
      schema: "InspectEvent",
      value: { kind: "heartbeat.tick", at: "2026-12-06T10:00:00.000Z", outcome: "é".repeat(200) },
      valid: false,
      rule: "utf8-bytes",
    },
    {
      name: "a snapshot of one live task",
      schema: "InspectSnapshot",
      value: {
        v: 1,
        tasks: [{ taskId: "task-1", workspaceId: "default", status: "running", label: null }],
        plugins: [{ pluginId: "tavi.memory", state: "ready" }],
        modelCalls: [],
        contexts: [
          {
            kind: "turn.context",
            workspaceId: "default",
            taskId: "task-1",
            runId: "task-1",
            step: 1,
            tokenEstimate: 1200,
            budgetTokens: 8000,
            sections: [{ name: "instructions", tokens: 900, count: 1, truncated: false, omitted: 0 }],
            evidence: [],
            preferences: [],
            tools: [],
            history: { messages: 1, tokens: 12, compacted: false },
            hidden: 0,
            memoryUnavailable: false,
          },
        ],
        heartbeat: { kind: "heartbeat.tick", at: "2026-12-06T10:00:00.000Z", outcome: "nothing due" },
      },
      valid: true,
    },
    {
      name: "a snapshot carrying a turn's text",
      schema: "InspectSnapshot",
      value: { v: 1, tasks: [], plugins: [], modelCalls: [], contexts: [], transcript: "hello" },
      valid: false,
    },
    {
      name: "a device line of 65 fields",
      schema: "InspectEvent",
      value: { kind: "stage.timing", line: Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`f${index}`, index])) },
      valid: false,
      rule: "max-keys",
      bounded: true,
    },
  ],
  packs: [
    { name: "a release's packs", schema: "PackManifest", value: manifest, valid: true },
    {
      name: "a pack listed twice",
      schema: "PackManifest",
      value: { ...manifest, packs: [...manifest.packs, pack("core")] },
      valid: false,
      rule: "packs.ids",
    },
    {
      name: "a profile naming no pack",
      schema: "PackManifest",
      value: { ...manifest, profiles: { device: ["core"], full: ["core", "video"] } },
      valid: false,
      rule: "packs.ids",
    },
  ],
};

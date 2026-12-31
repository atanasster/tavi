/**
 * The wire's own vectors, written by `scripts/export-schemas.mjs` beside the schemas' cases: the motion line
 * (`docs/schemas/vectors/motion-lines.json`) and a whole session on `device.sock`
 * (`docs/schemas/vectors/device-wire.json`). Only the frames and how each refused input is broken are written here;
 * the lines themselves come from the codecs the builders are handed (`encodeMotionFrame`), so they are what Tavi sends.
 * `tests/schemas.test.ts` checks that the codecs give every stated result.
 *
 * Plain data and functions over the contracts' exports, so the export script reads it without a build of its own.
 */

const limits = { panDeg: 90, tiltDeg: 30, turnDeg: 180, moveCm: 100 };

/**
 * Frames with the line each is encoded as (its checksum CRC-16/CCITT-FALSE of the body's UTF-8, `motionChecksum`), and lines refused with the error a controller answers (`MOTION_ERRORS`).
 * A line too long is `dropped`: the reader drops it whole, to its newline, and answers nothing. `from` says which side sends it, and so which schema reads it: the owner's frames (`OwnerMotionFrameSchema`) or a
 * controller's (`ControllerMotionFrameSchema`).
 */
export function motionLineVectors({ encodeMotionFrame, motionChecksum, MOTION_MAX_LINE, MOTION_PROTOCOL_VERSION }) {
  const frames = [
    { name: "the owner's hello, in version 1", from: "owner", seq: 1, version: 1, frame: { type: "hello" } },
    { name: "a controller's hello, answered in version 1 as the owner's was", from: "controller", seq: 1, version: 1, frame: { type: "hello", version: 3, limits, deadmanMs: 300 } },
    { name: "a numbered beat", from: "owner", seq: 2, version: 3, frame: { type: "beat", n: 7 } },
    {
      name: "a look",
      from: "owner",
      seq: 3,
      version: 3,
      frame: { type: "goal", goal: { goal: "look_at", goalId: "g1", panDeg: 30, tiltDeg: -5, durationMs: 400 } },
    },
    { name: "a stop", from: "owner", seq: 4, version: 3, frame: { type: "stop" } },
    { name: "a goal done", from: "controller", seq: 5, version: 3, frame: { type: "status", goalId: "g1", outcome: "done" } },
    {
      name: "a caption with two-byte letters",
      from: "owner",
      seq: 6,
      version: 4,
      frame: { type: "caption", caption: { rev: 1, speaker: "agent", text: "Добро утро", lang: "bg", final: true, ttlMs: 8_000 } },
    },
  ].map((vector) => {
    const line = encodeMotionFrame(vector.seq, vector.frame, vector.version);
    return { ...vector, line, checksum: line.slice(line.lastIndexOf("*") + 1) };
  });
  const beat = frames[2].line;
  const body = beat.slice(0, beat.lastIndexOf("*"));
  const refused = [
    { name: "a checksum that does not match", from: "owner", line: `${body}*0000`, error: "checksum" },
    { name: "no checksum", from: "owner", line: body, error: "malformed" },
    {
      name: "a version past the newest",
      from: "owner",
      line: encodeMotionFrame(2, { type: "stop" }, MOTION_PROTOCOL_VERSION + 1),
      error: "version",
    },
    { name: "a version 3 frame on a version 2 line", from: "owner", line: encodeMotionFrame(2, { type: "cue" }, 2), error: "malformed" },
    {
      name: "fields that are not an object",
      from: "owner",
      line: `3 2 stop []*${motionChecksum("3 2 stop []")}`,
      error: "malformed",
    },
    {
      name: `a line over ${String(MOTION_MAX_LINE)} bytes`,
      from: "owner",
      line: encodeMotionFrame(
        2,
        { type: "caption", caption: { rev: 1, speaker: "agent", text: "x".repeat(MOTION_MAX_LINE), lang: "en", final: true, ttlMs: 8_000 } },
        4,
      ),
      dropped: true,
    },
  ];
  return { maxLine: MOTION_MAX_LINE, newestVersion: MOTION_PROTOCOL_VERSION, frames, refused };
}

/**
 * A whole session on `device.sock`: the discovery file and the cookie the sidecar reads, then each frame in the order
 * it is sent, as the line it is (newline-delimited JSON, one frame a line), and a frame too long to be read. Each
 * frame names its definition in `device-wire.schema.json`; the last request is one a device may not send, which the
 * schema refuses and the owner answers with `NOT_AUTHORIZED`. The newest session also uses what device protocol 10
 * added: an utterance's `source`, answered `ignored`, and a `device.hints` event on the watch; what 11 added: a
 * reply's short form, asked for with `brief`; and what 12 added: a reminder on the watch, answered with `notice`, and the numbers kept on the screen; and
 * what 13 added: a card that asks on the device's own screen, answered with `card`. `oldestSession` opens in
 * the oldest version the owner takes (`DEVICE_PROTOCOL_MIN_VERSION`): a sidecar built for it is still answered, in that
 * version, and its events carry the same envelope (`CLIENT_PROTOCOL_VERSION`) as the newest's; a field a later version
 * added (`source`, `capabilities.hints`), which its schema reads, is refused `INVALID_INPUT` on it. `refusedHellos`
 * name a version outside the range the owner takes: it closes the connection without an answer. `screenSession` is a
 * screen renderer's: its hello says `client: "display"`, and a request that is not a screen's is refused at once.
 */
export function deviceWireVectors({
  IPC_MAX_FRAME_BYTES,
  CLIENT_PROTOCOL_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_COMMANDS,
  DEVICE_DISCOVERY_FILE,
  DEVICE_SOCKET_FILE,
  DEVICE_TOKEN_FILE,
  DEVICE_SCREEN_ONLY_MESSAGE,
  newerDeviceFieldMessage,
}) {
  const sessionId = "dev-session-1";
  /** A sample cookie: base64 of 32 bytes, as the owner mints them, all zero here. */
  const token = `${"A".repeat(43)}=`;
  const envelope = { protocolVersion: CLIENT_PROTOCOL_VERSION, epoch: "e1", sequence: 1, runId: "r1", attemptId: "a1", at: "2026-12-06T08:00:00.000Z" };
  /** The hello, the ready, a watch and its first event, in `protocolVersion`. */
  const opening = (protocolVersion) => [
    { from: "device", definition: "Hello", valid: true, frame: { type: "hello", protocolVersion, token, sessionId } },
    { from: "owner", definition: "Ready", valid: true, frame: { type: "ready", protocolVersion, sessionId, features: [...DEVICE_COMMANDS] } },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "w1", command: "device", payload: { action: "watch" } } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "w1", ok: true, result: { subscriptionId: "sub-1" } } },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: { type: "event", subscriptionId: "sub-1", event: { ...envelope, kind: "device.qos", level: "conserve", reasons: ["throttled"] } },
    },
  ];
  const lines = (steps) => steps.map((step) => ({ ...step, line: JSON.stringify(step.frame) }));
  const source = { azimuthDeg: 145, confidence: 0.9 };
  const utterance = { action: "utterance", utteranceId: "u1", text: "and now the news", source };
  const brief = { action: "brief", taskId: "task_1" };
  const notice = { action: "notice", noticeId: "fire-0001", answer: "done" };
  const card = { action: "card", cardId: "card-0001", answer: "yes" };
  const chart = { action: "chart", room: "Kitchen", reading: "temperature", ago: 1 };
  const switched = { action: "switch", light: 7, on: true };
  const accept = { action: "accept", id: "call_1", refused: "not_ready" };
  const result = { action: "result", id: "call_2", outcome: "interrupted", reason: "person" };
  const progress = { action: "progress", id: "call_4", pct: 50 };
  const catalog = { action: "catalog", part: "arm", id: "poses", version: 3, n: 0, last: true, entries: [{ id: "wave", title: "Wave" }] };
  const faults = { action: "faults", part: "reader", list: "stored", from: "7E8", ageS: 5400, n: 0, last: true, codes: ["P0420"] };
  const applied = { action: "applied", part: "ear", id: "volume", value: 80, status: "clamped", n: 3 };
  const settings = { action: "settings", capabilities: { kinds: ["presence.entered"], hints: true } };
  /** A request `payload`, and the owner's answer at device protocol 9: a field a later version added is refused. */
  const refusedAt9 = (requestId, payload, field, since = 10) => [
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId, command: "device", payload } },
    {
      from: "owner",
      definition: "Response",
      valid: true,
      frame: {
        type: "response",
        requestId,
        ok: false,
        error: { code: "INVALID_INPUT", message: newerDeviceFieldMessage({ field, since }, DEVICE_PROTOCOL_MIN_VERSION) },
      },
    },
  ];
  const session = lines([
    ...opening(DEVICE_PROTOCOL_VERSION),
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 2, kind: "device.hints", hints: { revision: 1, phrases: [{ phrase: "Zlatina", soundsLike: ["Slatina"], lang: "bg" }] } },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "u1", command: "device", payload: utterance } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "u1", ok: true, result: { kind: "ignored", reason: "direction" } } },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "b1", command: "device", payload: brief } },
    {
      from: "owner",
      definition: "Response",
      valid: true,
      frame: { type: "response", requestId: "b1", ok: true, result: { brief: { kind: "weather", value: "24°", picture: "sun", note: "sunny" } } },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: {
          ...envelope,
          sequence: 3,
          kind: "device.notice",
          noticeId: "fire-0001",
          notice: "reminder",
          say: "Reminder: take your pills",
          text: "Take your pills",
          lang: "en",
          dueAt: "2026-12-06T08:00:00.000Z",
        },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "n1", command: "device", payload: notice } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "n1", ok: true, result: { recorded: true } } },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: {
          ...envelope,
          sequence: 4,
          kind: "device.live",
          numbers: [
            { title: "Apple", value: "$273.40", change: "1.2%", up: true, state: "live", at: "2026-12-06T15:00:00.000Z" },
            { title: "Bitcoin", value: "$98,214", state: "paused", at: "2026-12-06T14:52:00.000Z" },
          ],
        },
      },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: { type: "event", subscriptionId: "sub-1", event: { ...envelope, sequence: 5, kind: "device.live", numbers: [] } },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: {
          ...envelope,
          sequence: 5,
          kind: "device.home",
          rooms: [{ name: "Kitchen", picture: "pot", temperature: 21.4, lost: { temperature: 1796544000 }, who: "nobody", was: "0".repeat(96) }],
          doors: [{ name: "Front door", open: true, since: 1796544000 }],
          alarms: [{ name: "Under the sink", is: "water", state: "fine", heard: 1796544000, battery: 80 }],
          kept: ["temperature"],
          comfortable: { temperature: [20, 23.5] },
          power: { watts: 1948, today: 4.21, usual: 3.8 },
          draws: [{ name: "Radiator", watts: 1840 }],
          lightsIn: "Kitchen",
          lights: [{ id: 7, name: "Ceiling", on: false }],
          days: [{ room: "Kitchen", reading: "temperature", day: Array.from({ length: 48 }, (_, half) => (half < 4 ? null : 200 + half)) }],
        },
      },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 5, kind: "device.page", page: "line", room: "Kitchen", reading: "temperature", ago: 1 },
      },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: {
          ...envelope,
          sequence: 6,
          kind: "device.pages",
          pages: [
            { id: 1, on: [{ id: 2, kind: "weather", title: "Sofia", deep: 0 }] },
            { id: 3, on: [{ id: 4, kind: "price", title: "Bitcoin", deep: 0 }] },
          ],
          go: 3,
        },
      },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: {
          ...envelope,
          sequence: 7,
          kind: "device.fill",
          fill: { id: 4, at: 1796544000, state: "live", price: { value: "$98,214", change: 14, up: true, coin: true } },
        },
      },
    },
    {
      from: "device",
      definition: "Request",
      valid: true,
      frame: { type: "request", requestId: "p1", command: "device", payload: { action: "seen", things: [4], light: "lit" } },
    },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "p1", ok: true, result: { taken: true } } },
    {
      from: "device",
      definition: "Request",
      valid: true,
      frame: { type: "request", requestId: "p2", command: "device", payload: { action: "arrange", do: "remove", page: 3 } },
    },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "p2", ok: true, result: { taken: true } } },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "t1", command: "device", payload: switched } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "t1", ok: true, result: { taken: true } } },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "h1", command: "device", payload: chart } },
    {
      from: "owner",
      definition: "Response",
      valid: true,
      frame: {
        type: "response",
        requestId: "h1",
        ok: true,
        result: {
          day: Array.from({ length: 144 }, (_, ten) => (ten >= 60 && ten < 66 ? null : 190 + (ten % 30))),
          past: Array.from({ length: 30 }, (_, day) => (day < 28 ? null : [188, 231, 209])),
        },
      },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: {
          ...envelope,
          sequence: 6,
          kind: "device.card",
          cardId: "card-0001",
          card: "ask",
          title: "Add “eggs” to your to-dos",
          note: "After a web search",
          say: "Add eggs to your to-dos. Shall I?",
          lang: "en",
          seconds: 60,
        },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "c1", command: "device", payload: card } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "c1", ok: true, result: { recorded: true } } },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: { type: "event", subscriptionId: "sub-1", event: { ...envelope, sequence: 7, kind: "device.card", cardId: "card-0001", card: "gone", lang: "en" } },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 8, kind: "device.show", id: "call_1", text: "Dinner is ready" },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "a1", command: "device", payload: accept } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "a1", ok: true, result: { recorded: true } } },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 9, kind: "device.say", id: "call_2", text: "Вечерята е готова", lang: "bg", ttlMs: 30_000 },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "e1", command: "device", payload: result } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "e1", ok: true, result: { recorded: true } } },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: { type: "event", subscriptionId: "sub-1", event: { ...envelope, sequence: 10, kind: "device.cancel", id: "call_3" } },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 11, kind: "device.set", part: "ear", id: "volume", value: 90, n: 3 },
      },
    },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 11, kind: "device.set", part: "ear", id: "volume", n: 3 },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "v1", command: "device", payload: applied } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "v1", ok: true, result: { recorded: true } } },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "l1", command: "device", payload: catalog } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "l1", ok: true, result: { recorded: true } } },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "f1", command: "device", payload: faults } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "f1", ok: true, result: { recorded: false } } },
    {
      from: "owner",
      definition: "EventFrame",
      valid: true,
      frame: {
        type: "event",
        subscriptionId: "sub-1",
        event: { ...envelope, sequence: 11, kind: "device.call", part: "arm", id: "call_4", n: 1, tool: "pose", input: { name: "wave" }, ttlMs: 5_000 },
      },
    },
    { from: "device", definition: "Request", valid: true, frame: { type: "request", requestId: "p1", command: "device", payload: progress } },
    { from: "owner", definition: "Response", valid: true, frame: { type: "response", requestId: "p1", ok: true, result: { recorded: true } } },
    { from: "device", definition: "Request", valid: false, frame: { type: "request", requestId: "r1", command: "doctor", payload: {} } },
    {
      from: "owner",
      definition: "Response",
      valid: true,
      frame: {
        type: "response",
        requestId: "r1",
        ok: false,
        error: { code: "NOT_AUTHORIZED", message: `the device endpoint takes ${DEVICE_COMMANDS.join(" and ")} only` },
      },
    },
  ]);
  return {
    files: {
      [DEVICE_DISCOVERY_FILE]: {
        protocolVersion: DEVICE_PROTOCOL_VERSION,
        minProtocolVersion: DEVICE_PROTOCOL_MIN_VERSION,
        sessionId,
        endpoint: `/run/tavi-device/${DEVICE_SOCKET_FILE}`,
        pid: 4242,
        startedAt: "2026-12-06T08:00:00.000Z",
      },
      [DEVICE_TOKEN_FILE]: token,
    },
    maxFrameBytes: IPC_MAX_FRAME_BYTES,
    session,
    oldestSession: lines([
      ...opening(DEVICE_PROTOCOL_MIN_VERSION),
      ...refusedAt9("u1", utterance, "source"),
      ...refusedAt9("s1", settings, "capabilities.hints"),
      ...refusedAt9("b1", brief, "taskId", 11),
      ...refusedAt9("n1", notice, "noticeId", 12),
      ...refusedAt9("c1", card, "cardId", 13),
      ...refusedAt9("h1", chart, "reading", 16),
      ...refusedAt9("t1", switched, "light", 21),
      ...refusedAt9("a1", accept, "id", 15),
      ...refusedAt9("e1", result, "id", 15),
      ...refusedAt9("p1", progress, "id", 15),
      ...refusedAt9("l1", catalog, "id", 15),
      ...refusedAt9("f1", faults, "list", 20),
    ]),
    screenSession: lines([
      { from: "device", definition: "Hello", valid: true, frame: { type: "hello", protocolVersion: DEVICE_PROTOCOL_VERSION, token, sessionId, client: "display" } },
      ...opening(DEVICE_PROTOCOL_VERSION).slice(1, 3),
      {
        from: "owner",
        definition: "Response",
        valid: true,
        frame: { type: "response", requestId: "w1", ok: false, error: { code: "NOT_AUTHORIZED", message: DEVICE_SCREEN_ONLY_MESSAGE } },
      },
    ]),
    refusedHellos: lines(
      [DEVICE_PROTOCOL_MIN_VERSION - 1, DEVICE_PROTOCOL_VERSION + 1].map((protocolVersion) => ({
        from: "device",
        definition: "Hello",
        valid: true,
        frame: { type: "hello", protocolVersion, token, sessionId },
      })),
    ),
    tooLong: {
      about: `A frame of ${String(IPC_MAX_FRAME_BYTES + 1)} bytes before its newline: the reader refuses it before it is held, and the connection closes.`,
      bytes: IPC_MAX_FRAME_BYTES + 1,
      error: `frame exceeded ${String(IPC_MAX_FRAME_BYTES)} bytes`,
    },
  };
}

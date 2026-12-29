import {
  CAMERA_STALE_MS,
  type DeviceManifest,
  isRoomQuantity,
  isRoomUnit,
  LINK_SOUND_RATE,
  type LinkCapability,
  type LinkClientMessage,
  type LinkHeader,
  type LinkOpening,
  type LinkServerMessage,
  type LinkTransport,
  DeviceStateDataSchema,
  manifestBodies,
  stateSensorsOf,
  HOME_CHART_STEPS,
  linkChartPieces,
  linkHomePieces,
  linkPagesPieces,
} from "@tavi/contracts";
import { sleep } from "@tavi/node-kit";

import { settingsIn } from "../device/declared-settings.js";
import { median, type LineCheck } from "../device/line-check.js";
import { checkManifest } from "../device/manifest-check.js";
import type { LinkConnection } from "./connection.js";
import { manifestPieces } from "./manifest-pieces.js";
import { DECLARED_MOST, isReadingOf } from "./senses.js";

/**
 * What a client on the link declares, held to `docs/LINK.md`: each capability is used as the door uses it, and judged by a
 * bar of its own. What only a person can press, see or hear is asked of one, or skipped when there is nobody to ask.
 */
export type LinkCheck = LineCheck<string>;

/** Whoever is at the board while it is checked. */
export interface AtTheBoard {
  readonly say: (text: string) => void;
  /** Nothing when nobody answers any more. */
  readonly confirm: (question: string) => Promise<boolean | undefined>;
}

export interface LinkCheckOptions {
  /** Absent, what needs a person is skipped. */
  readonly person?: AtTheBoard | undefined;
  /** How long the small stream runs, for its rate. */
  readonly streamMs?: number | undefined;
  /** How long a microphone is listened to, for what it loses and for its clock. */
  readonly soundMs?: number | undefined;
  /** How long a person has for a press or an answer. */
  readonly personMs?: number | undefined;
}

const ROUND_TRIP_MS = 500;
/** How many pings are timed: the middle one is judged. */
const TRIPS = 5;
const STILL_MS = 1_500;
/** How far from the rate it was asked for the small stream may be. */
const STREAM_SLACK = 0.3;
const STREAM_FOR_MS = 5_000;
const PRESS_MS = 250;
/** How long a reading its manifest declares is waited for, unless that says it comes less often, and the longest any is. */
const DECLARED_WITHIN_MS = 2_000;
const DECLARED_MOST_MS = 60_000;
const SOUND_LOSS = 0.01;
const SOUND_DRIFT_PPM = 2_000;
const SOUND_FOR_MS = 60_000;
/** How soon a microphone is to be heard once it is listened to. */
const SOUND_BEGINS_MS = 2_000;
/** How long before the end it may have been heard last, and what is on its way as it is told to stop may take. */
const SOUND_ENDS_MS = 1_000;
/** How long it is to be silent after that. */
const SILENT_FOR_MS = 1_000;
/** A frame of 20 ms, as the door sends them, and how far ahead of the clock. */
const FRAME_MS = 20;
const TONE_FRAMES = 50;
const AHEAD_MS = 300;
/** One every 10 s, and room for a busy link. */
const HEALTH_GAP_MS = 12_000;
const PERSON_MS = 30_000;
const WAIT_MS = 3_000;
const GATEWAY_MS = 10_000;

type Message = Exclude<LinkClientMessage, { readonly type: "pong" }>;
type Heard = { readonly atMs: number } & (
  | { readonly message: Message }
  | { readonly header: LinkHeader; readonly payload: Uint8Array }
  | { readonly closed: true }
);
type Said<Type extends Message["type"]> = Extract<Message, { readonly type: Type }>;

const ms = (value: number): string => `${String(Math.round(value))} ms`;
const seconds = (value: number): string => `${(value / 1_000).toFixed(1)} s`;
const judged = (name: string, passed: boolean, detail: string, took?: number): LinkCheck => ({
  name,
  result: passed ? "pass" : "fail",
  detail,
  ...(took === undefined ? {} : { ms: Math.round(took) }),
});

/** What a client says, each with when it came, and a wait for the next that is wanted. */
function hearing(connection: LinkConnection) {
  const heard: Heard[] = [];
  const waits = new Set<() => void>();
  /** What could not be read, by why. Never what it was: that may be what a person said. */
  const unread: string[] = [];
  let gone = false;
  const came = (one: Heard): void => {
    heard.push(one);
    for (const look of [...waits]) look();
  };
  connection.read({
    message: (message) => came({ atMs: performance.now(), message }),
    frame: (header, payload) => came({ atMs: performance.now(), header, payload }),
    refused: (why) => void unread.push(why),
    closed: () => {
      gone = true;
      came({ atMs: performance.now(), closed: true });
    },
  });
  /** The first from place `from` on that `wanted` takes, or nothing once `withinMs` have passed or it is gone. */
  const next = async <T>(wanted: (one: Heard) => T | undefined, withinMs: number, from = heard.length): Promise<T | undefined> =>
    await new Promise<T | undefined>((resolve) => {
      let at = from;
      const over = (found: T | undefined): void => {
        clearTimeout(timer);
        waits.delete(look);
        resolve(found);
      };
      const look = (): void => {
        for (; at < heard.length; at += 1) {
          const one = heard[at] as Heard;
          const found = wanted(one);
          if (found !== undefined) return over(found);
        }
        if (gone) over(undefined);
      };
      const timer = setTimeout(() => over(undefined), withinMs);
      waits.add(look);
      look();
    });
  return { heard, next, unread, gone: () => gone };
}
type Hearing = ReturnType<typeof hearing>;

const saidOf =
  <Type extends Message["type"]>(type: Type, matches: (message: Said<Type>) => boolean = () => true) =>
  (one: Heard): { readonly message: Said<Type>; readonly atMs: number } | undefined =>
    "message" in one && one.message.type === type && matches(one.message as Said<Type>)
      ? { message: one.message as Said<Type>, atMs: one.atMs }
      : undefined;
/** The frames of one capability on one channel, from place `from` on. */
const framesOf = ({ heard }: Hearing, channel: LinkHeader["channel"], slot: number, from: number) =>
  heard.slice(from).flatMap((one) => ("header" in one && one.header.channel === channel && one.header.slot === slot ? [one] : []));

/**
 * How far a client's sample clock runs from this one, in millionths. A frame is held up on its way and never comes early,
 * so the promptest of the first third is set against the promptest of the last: one late frame at either end is no clock.
 */
export function soundDrift(came: readonly { readonly atMs: number; readonly soundMs: number }[]): number {
  const [first, last] = [came[0], came.at(-1)];
  if (first === undefined || last === undefined || last.atMs - first.atMs <= 1_000) return 0;
  const third = Math.ceil(came.length / 3);
  const promptest = (part: typeof came) => part.reduce((best, one) => (one.atMs - one.soundMs < best.atMs - best.soundMs ? one : best));
  const [from, to] = [promptest(came.slice(0, third)), promptest(came.slice(-third))];
  const took = to.atMs - from.atMs;
  return took <= 0 ? 0 : ((to.soundMs - from.soundMs - took) / took) * 1_000_000;
}

/** Plays a second of a quiet 440 Hz as the door plays what it says: paced, and with silence for its last frame. */
async function playTone({ sendFrame }: LinkConnection, slot: number): Promise<void> {
  const samples = (LINK_SOUND_RATE * FRAME_MS) / 1_000;
  const began = performance.now();
  for (let tick = 0; tick <= TONE_FRAMES; tick += 1) {
    const last = tick === TONE_FRAMES;
    const early = began + tick * FRAME_MS - AHEAD_MS - performance.now();
    if (early > 0) await sleep(early);
    const frame = new Uint8Array(samples * 2);
    const view = new DataView(frame.buffer);
    for (let at = 0; at < samples && !last; at += 1)
      view.setInt16(at * 2, Math.round(Math.sin(((tick * samples + at) / LINK_SOUND_RATE) * 440 * 2 * Math.PI) * 6_000), true);
    if (!sendFrame({ channel: "sound-out", slot, last, tick, ageMs: 0, ref: 0 }, frame)) return;
  }
}

/** A tool that no manifest may declare to do anything: the check has it run. */
const NO_TOOL = "tavi_has_none";
/** The same of a setting: the check has it changed. */
const NO_SETTING = NO_TOOL;

/**
 * Judges what the client on `connection` declared, a row at a time. `trips` are the round trips of the pings it was sent
 * since it came, which the connection adds to.
 */
export async function checkClient(
  connection: LinkConnection,
  { slots, refused, transport }: Pick<LinkOpening, "slots" | "refused"> & { readonly transport: LinkTransport },
  trips: readonly number[],
  { person: whoever, streamMs = STREAM_FOR_MS, soundMs = SOUND_FOR_MS, personMs = PERSON_MS }: LinkCheckOptions = {},
): Promise<readonly LinkCheck[]> {
  const hears = hearing(connection);
  const { heard, next, unread, gone } = hears;
  /** Nobody, once they answer no more. */
  let person = whoever;
  const began = performance.now();
  const skipped = (name: string, detail: string): LinkCheck => ({ name, result: "skipped", detail });
  const checks: LinkCheck[] = refused.map(({ id, reason }) =>
    reason === "later"
      ? skipped(id, "the door does not take it yet, and goes on without it")
      : judged(id, false, `refused as the client says hello: ${reason}`),
  );
  const send = (message: LinkServerMessage): boolean => connection.send(message);
  /** Asks the person whether `show` was seen, or says that nobody was asked. */
  const seen = async (name: string, show: () => unknown, question: string, over?: () => void): Promise<void> => {
    if (person === undefined) return void checks.push(skipped(name, "a person judges it, and nobody is asked"));
    await show();
    const yes = await person.confirm(question);
    over?.();
    if (yes === undefined) {
      person = undefined;
      return void checks.push(skipped(name, "a person judges it, and nobody answered"));
    }
    checks.push(judged(name, yes, yes ? "as the person at it says" : "the person at it did not see or hear it"));
  };
  /** Waits for the person's answer to `id`, once what they are asked is shown. */
  const answered = async (name: string, show: LinkServerMessage, ask: string, id: string, wanted?: string): Promise<void> => {
    if (person === undefined) return void checks.push(skipped(name, "a person answers it, and nobody is asked"));
    send(show);
    person.say(ask);
    const got = await next(
      saidOf("answer", (message) => message.id === id),
      personMs,
    );
    checks.push(
      judged(
        name,
        got !== undefined && got.message.answer === (wanted ?? got.message.answer),
        got === undefined ? `no answer in ${seconds(personMs)}` : `the person's answer came back: ${got.message.answer}`,
      ),
    );
  };

  // The pings go on through the whole check: the first of them are what is judged.
  while (trips.length < TRIPS && performance.now() - began < ROUND_TRIP_MS * TRIPS * 4 && !gone()) await next(() => undefined, 100);
  const trip = median(trips.slice(0, TRIPS));
  checks.push(
    trips.length < TRIPS
      ? judged("round trip", false, `${String(trips.length)} of ${String(TRIPS)} pings were answered`)
      : judged("round trip", trip <= ROUND_TRIP_MS, `${ms(trip)}${trip <= ROUND_TRIP_MS ? "" : `, over ${ms(ROUND_TRIP_MS)}`}`, trip),
  );

  /** Each reading of its manifest's own is heard, by the id it has there. One of a room's quantities may be a sensor part's instead. */
  const judgeDeclared = async (manifest: DeviceManifest): Promise<void> => {
    const declared = manifestBodies(manifest).flatMap(({ readings = [] }) => readings);
    const own = declared.filter((one) => !isRoomQuantity(one.quantity));
    if (own.length > DECLARED_MOST)
      checks.push(judged("readings", false, `${String(own.length)} of its own, and no more than ${String(DECLARED_MOST)} are heard`));
    for (const { id, quantity, unit } of declared)
      if (isRoomQuantity(quantity) && !isRoomUnit(quantity, unit))
        checks.push(judged(`reading ${id}`, false, `${quantity} is not in ${unit}: a reading by its id is not taken in that unit`));
    // All of them are waited for from here on: two that come together wait for each other's next time no longer.
    const [from, since] = [heard.length, performance.now()];
    for (const { id, quantity, everyS } of own) {
      const within = Math.max(DECLARED_WITHIN_MS, (everyS?.max ?? 0) * 1_000);
      const name = `reading ${id}`;
      if (within > DECLARED_MOST_MS) {
        checks.push(skipped(name, `it may be ${seconds(within)} between two of ${quantity}, longer than is waited`));
        continue;
      }
      const came = await next(
        saidOf("reading", (message) => message.id === id),
        Math.max(0, since + within + WAIT_MS - performance.now()),
        from,
      );
      checks.push(judged(name, came !== undefined, came === undefined ? `none in ${seconds(within + WAIT_MS)}` : "it reads"));
    }
    const sent = new Set(heard.flatMap((one) => ("message" in one && one.message.type === "reading" ? [one.message.id] : [])));
    for (const id of sent)
      if (!declared.some((one) => one.id === id)) checks.push(judged(`reading ${id}`, false, "its manifest declares none of that id"));
  };

  /**
   * Each sensor of its manifest's own that says a state is said once it was let in: until then nobody knows whether there
   * is a leak. And a server from before there were such sensors reads none of it: the client goes on all the same.
   */
  const judgeStates = async (manifest: DeviceManifest): Promise<void> => {
    const sensors = stateSensorsOf(manifest);
    const until = performance.now() + WAIT_MS;
    const saysHow = (id: string) =>
      saidOf("event", (message) => message.id === id && DeviceStateDataSchema.safeParse(message.data).success);
    for (const { id } of sensors) {
      // What it said before its manifest was here counts.
      const came = await next(saysHow(id), Math.max(0, until - performance.now()), 0);
      checks.push(
        judged(
          `sensor ${id}`,
          came !== undefined,
          came === undefined ? `it did not say how it is in ${seconds(WAIT_MS)}, as one that it cannot read does not` : "it says how it is",
        ),
      );
    }
    const known = new Set(manifestBodies(manifest).flatMap(({ events = [] }) => events.map(({ id }) => id)));
    const sent = new Set(heard.flatMap((one) => ("message" in one && one.message.type === "event" ? [one.message.id] : [])));
    for (const id of sent) if (!known.has(id)) checks.push(judged(`event ${id}`, false, "its manifest declares none of that id"));
    if (sensors.length === 0) return;
    const answered = trips.length;
    send({ type: "error", error: "malformed", fatal: false });
    const since = performance.now();
    // The first of the next two may have been on its way.
    while (trips.length < answered + 2 && performance.now() - since < WAIT_MS && !gone()) await next(() => undefined, 100);
    const goesOn = trips.length >= answered + 2;
    checks.push(
      judged("sensors, not taken", goesOn, `it ${goesOn ? "goes" : "does not go"} on with a server that cannot read what it says of them`),
    );
  };

  /** One whose manifest declares tools answers a call at once: here, of one that no manifest has. None of its own is run. */
  const judgeCalls = async (): Promise<void> => {
    const id = "check";
    send({ type: "call", id, n: 1, tool: NO_TOOL, input: {}, ttlMs: WAIT_MS });
    const came = await next(
      saidOf("accept", (message) => message.id === id),
      WAIT_MS,
    );
    const { refused: why } = came?.message ?? {};
    checks.push(
      judged(
        "calls",
        why === "unknown",
        came === undefined
          ? `a call was not answered in ${seconds(WAIT_MS)}`
          : why === "unknown"
            ? "it refuses a tool that it does not have"
            : `it answered a tool it does not have with ${why ?? "yes"}, not unknown`,
      ),
    );
  };

  /** One that shows a home may have charts of it: where it has, it asks for the one that is opened, and shows what it is sent. */
  const judgeChart = async (): Promise<void> => {
    if (person === undefined) return;
    const from = heard.length;
    const opened = await person.confirm("Can a chart of the Kitchen's temperature be opened on it? Open it, and then say yes.");
    if (opened !== true) return void checks.push(skipped("home, a chart", opened === false ? "it has none" : "nobody answered"));
    const last = heard.findLast((one, at) => at >= from && "message" in one && one.message.type === "open");
    const came = last === undefined ? await next(saidOf("open"), WAIT_MS, from) : last;
    if (came === undefined || !("message" in came) || came.message.type !== "open")
      return void checks.push(judged("home, a chart", false, `it did not ask for the chart in ${seconds(WAIT_MS)}`));
    const { id } = came.message;
    const day = Array.from({ length: HOME_CHART_STEPS }, (_, step) => 190 + Math.round((30 * step) / (HOME_CHART_STEPS - 1)));
    await seen("home, a chart", () => linkChartPieces(id, { day }).forEach(send), "Does it show a day that rises from 19 to 22 degrees?");
  };

  /** One whose manifest declares settings says what each has, once it was let in, and refuses one it does not have. None of its own is changed. */
  const judgeSettings = async (ids: readonly string[]): Promise<void> => {
    const said = (id: string) => saidOf("applied", (message) => message.id === id);
    const until = performance.now() + WAIT_MS;
    const silent: string[] = [];
    // What it said before its manifest was here counts.
    for (const id of ids) if ((await next(said(id), Math.max(0, until - performance.now()), 0)) === undefined) silent.push(id);
    if (silent.length > 0)
      return void checks.push(
        judged("settings", false, `it does not say what is in force of ${silent.join(", ")}, in ${seconds(WAIT_MS)}`),
      );
    send({ type: "set", id: NO_SETTING, value: 0, n: 1 });
    const came = await next(said(NO_SETTING), WAIT_MS);
    const { status, reason } = came?.message ?? {};
    checks.push(
      judged(
        "settings",
        status === "refused" && reason === "unknown",
        came === undefined
          ? `a change of a setting it does not have was not answered in ${seconds(WAIT_MS)}`
          : status !== "refused" || reason !== "unknown"
            ? `it answered a change of a setting it does not have with ${reason ?? status ?? "nothing"}, not unknown`
            : `it says what ${ids.length === 1 ? "its one has" : `each of its ${String(ids.length)} has`}, and refuses one that it does not have`,
      ),
    );
  };

  const judge = async (capability: LinkCapability, slot: number): Promise<void> => {
    switch (capability.cap) {
      case "camera": {
        const { id: camera, fps } = capability;
        const look = 7;
        const askedAt = performance.now();
        const from = heard.length;
        send({ type: "look", camera, look });
        const still = await next(
          (one) =>
            "header" in one && one.header.channel === "still" && one.header.slot === slot && one.header.ref === look ? one : undefined,
          WAIT_MS,
          from,
        );
        if (still === undefined) checks.push(judged(`still ${camera}`, false, `no still in ${seconds(WAIT_MS)}`));
        else {
          const [took, age] = [still.atMs - askedAt, still.header.ageMs + connection.halfTripMs()];
          checks.push(
            judged(`still ${camera}`, took <= STILL_MS && age <= CAMERA_STALE_MS, `${ms(took)} after its look, ${ms(age)} old`, took),
          );
        }
        const asked = Math.min(fps, 2);
        const streamed = heard.length;
        send({ type: "stream", camera, fps: asked });
        await next(() => undefined, streamMs);
        send({ type: "stream", camera, fps: 0 });
        // Between the first and the last that came: whenever it began.
        const frames = framesOf(hears, "stream", slot, streamed);
        const span = (frames.at(-1)?.atMs ?? 0) - (frames[0]?.atMs ?? 0);
        const rate = span > 0 ? ((frames.length - 1) * 1_000) / span : 0;
        checks.push(
          judged(
            `stream ${camera}`,
            Math.abs(rate - asked) <= asked * STREAM_SLACK,
            `${rate.toFixed(1)} pictures a second, asked for ${String(asked)}`,
          ),
        );
        return;
      }
      case "sensor": {
        const { id, rateHz, family } = capability;
        const name = `sensor ${id}`;
        // A pad is heard of as it is touched, and not before. With nobody to ask, what it said before counts, or says while any
        // sensor would be waited for.
        const isTouched = family === "touch" && person !== undefined;
        if (isTouched) person?.say(`Touch ${id} now.`);
        const within = isTouched ? personMs : Math.max(2_000, 3_000 / rateHz);
        const others = new Set<string>();
        const reading = await next(
          (one) => {
            const said = saidOf("sensor", ({ part }) => part === id)(one);
            if (said === undefined) return undefined;
            const { type } = said.message.reading;
            if (isReadingOf(family, type)) return said;
            others.add(type);
            return undefined;
          },
          within,
          isTouched ? heard.length : 0,
        );
        if (family === "touch" && reading === undefined && person === undefined && others.size === 0)
          return void checks.push(skipped(name, "a person touches it, and nobody is asked"));
        const other = others.size === 0 ? "" : `, but ${[...others].join(", ")}, which is none of ${family}`;
        checks.push(judged(name, reading !== undefined, reading === undefined ? `no reading in ${seconds(within)}${other}` : "it reads"));
        return;
      }
      case "input": {
        const { id, control } = capability;
        if (person === undefined) return void checks.push(skipped(`input ${id}`, "a person presses it, and nobody is asked"));
        person.say(`Press or move ${id} (${control}) now.`);
        const press = await next(
          // A release may still be of the press before.
          saidOf("input", (message) => message.id === id && message.event !== "release"),
          personMs,
        );
        const took = (press?.message.ageMs ?? 0) + connection.halfTripMs();
        checks.push(
          press === undefined
            ? judged(`input ${id}`, false, `nothing in ${seconds(personMs)}`)
            : judged(`input ${id}`, took <= PRESS_MS, `here after ${ms(took)}${took <= PRESS_MS ? "" : `, over ${ms(PRESS_MS)}`}`, took),
        );
        return;
      }
      case "audio.in": {
        const name = `sound ${capability.id}`;
        const from = heard.length;
        const askedAt = performance.now();
        send({ type: "listen", on: true });
        await next(() => undefined, soundMs);
        const endedAt = performance.now();
        send({ type: "listen", on: false });
        const frames = framesOf(hears, "sound-in", slot, from);
        let [lost, bytes]: [number, number] = [0, 0];
        const came = frames.map(({ atMs, header, payload }, at) => {
          const before = frames[at - 1]?.header.tick;
          if (before !== undefined) lost += (header.tick - before - 1) >>> 0;
          bytes += payload.byteLength;
          return { atMs, soundMs: (bytes * 1_000) / (LINK_SOUND_RATE * 2) };
        });
        if (frames.length === 0) return void checks.push(judged(name, false, "no sound came"));
        const drift = soundDrift(came);
        const loss = lost / (frames.length + lost);
        const isWhole = (came[0]?.atMs ?? 0) - askedAt <= SOUND_BEGINS_MS && endedAt - (came.at(-1)?.atMs ?? 0) <= SOUND_ENDS_MS;
        // What was on its way as it was told to stop may still come.
        await next(() => undefined, SOUND_ENDS_MS);
        const stopped = heard.length;
        await next(() => undefined, SILENT_FOR_MS);
        const goesOn = framesOf(hears, "sound-in", slot, stopped).length > 0;
        checks.push(
          judged(
            name,
            loss <= SOUND_LOSS && Math.abs(drift) <= SOUND_DRIFT_PPM && isWhole && !goesOn,
            `${seconds(came.at(-1)?.soundMs ?? 0)} of sound in the ${seconds(endedAt - askedAt)} it was listened to, ${String(lost)} frames lost, its clock ${String(Math.round(drift))} millionths from this one${goesOn ? ", and it went on after it was told to stop" : ""}`,
          ),
        );
        return;
      }
      case "audio.out":
        return await seen(
          `speaker ${capability.id}`,
          async () => {
            await playTone(connection, slot);
          },
          "Did it play a tone of a second?",
        );
      case "cue": {
        // The light that waits for a yes is lit on a serial board alone.
        const confirm = capability.confirm && transport === "serial";
        return await seen(
          "cue",
          () => send({ type: "cue", cue: "listening", confirm }),
          `Do its lights show that it listens${confirm ? ", and that a yes is waited for" : ""}?`,
          () => send({ type: "cue", cue: "idle", confirm: false }),
        );
      }
      case "gateway": {
        const carried = await next(saidOf("sub"), GATEWAY_MS, 0);
        checks.push(
          carried === undefined
            ? skipped("gateway", "nothing is plugged into it")
            : judged("gateway", true, `it carries ${carried.message.client}'s lines; check that board on its own cable`),
        );
        return;
      }
      case "motion":
        checks.push(skipped(`motion ${capability.id}`, "check it at the door: tavi device check-controller <device>/<board>/<controller>"));
        return;
      case "display":
        checks.push(skipped(`display ${capability.id}`, "pair it at the door: tavi display pair"));
        return;
      case "manifest": {
        if (transport === "serial")
          return void checks.push(
            skipped("manifest", "a serial board says its digest alone: check its file with tavi device check-manifest"),
          );
        const pieces = manifestPieces(capability);
        pieces.ask();
        send({ type: "want", digest: capability.digest });
        const text = await next((one) => {
          const piece = saidOf("manifest")(one);
          const taken = piece === undefined ? "more" : pieces.take(piece.message);
          return taken === "more" ? undefined : taken;
        }, WAIT_MS);
        if (text === undefined || text === "wrong")
          return void checks.push(
            judged("manifest", false, text === undefined ? `not whole in ${seconds(WAIT_MS)}` : "not the one its digest names"),
          );
        const report = checkManifest("manifest", Buffer.from(text.text));
        checks.push(judged("manifest", report.ok, report.ok ? "a server takes it" : (report.why ?? "a server does not take it")));
        if (report.manifest === undefined) return;
        if (manifestBodies(report.manifest).some(({ tools = [] }) => tools.length > 0)) await judgeCalls();
        const settings = settingsIn(report.manifest).map(({ setting }) => setting.id);
        if (settings.length > 0) await judgeSettings([...new Set(settings)]);
        await judgeDeclared(report.manifest);
        return await judgeStates(report.manifest);
      }
      case "text": {
        if (person === undefined) return void checks.push(skipped("text", "a person types on it, and nobody is asked"));
        person.say("Type or choose a few words on it, and send them.");
        const words = await next(saidOf("say"), personMs);
        if (words === undefined) return void checks.push(judged("text", false, `nothing was said in ${seconds(personMs)}`));
        const { id } = words.message;
        return await seen(
          "text",
          () => {
            send({ type: "said", id, result: "answered" });
            send({ type: "reply", id, n: 0, text: "It reads what it is sent.", last: true });
          },
          `Does it show "It reads what it is sent."?`,
        );
      }
      case "remind":
        return await answered(
          "remind",
          { type: "remind", id: "check-remind", text: "Take the bread out", due: Math.floor(Date.now() / 1_000) },
          `It shows a reminder, "Take the bread out". Answer it there.`,
          "check-remind",
        );
      case "card":
        return await answered(
          "card",
          { type: "card", id: "check-card", card: "ask", title: "Turn the light on?", seconds: 60 },
          `It asks "Turn the light on?". Say yes there.`,
          "check-card",
          "yes",
        );
      case "live":
        await seen(
          "live",
          () => {
            const at = Math.floor(Date.now() / 1_000);
            send({
              type: "live",
              numbers: [
                { title: "Apple", value: "273.40", change: "1.2%", up: true, state: "live", at },
                { title: "Outside", value: "21 C", state: "late", at },
              ],
            });
          },
          "Does it keep two numbers in view, Apple at 273.40 and Outside at 21 C?",
        );
        return await seen("live, taken off", () => send({ type: "live", numbers: [] }), "Are the two numbers gone?");
      case "home":
        await seen(
          "home",
          () => {
            const heard = Math.floor(Date.now() / 1_000);
            linkHomePieces({
              kept: ["temperature"],
              rooms: [{ name: "Kitchen", picture: "pot", temperature: 21.4, humidity: 48 }],
              doors: [{ name: "Front door", open: true, since: heard - 300 }],
              alarms: [{ name: "Under the sink", is: "water", state: "fine", heard, battery: 80 }],
            }).forEach(send);
          },
          "Does it have a Kitchen at 21.4 degrees, a Front door that is open, and a leak sensor Under the sink that is dry?",
        );
        await seen(
          "home, a page",
          () => send({ type: "page", page: "room", room: "Kitchen" }),
          "Did it open the Kitchen's page by itself?",
        );
        await seen(
          "home, an answer's figures",
          () =>
            send({
              type: "figures",
              figures: {
                kind: "parts",
                title: "Energy",
                unit: "kWh",
                parts: [
                  { name: "Heating", value: 124 },
                  { name: "Water", value: 40 },
                ],
              },
            }),
          "Does it show Heating at 12.4 and Water at 4 kWh?",
        );
        await judgeChart();
        return await seen(
          "home, taken off",
          () => linkHomePieces({ rooms: [], doors: [], alarms: [] }).forEach(send),
          "Is all of that gone?",
        );
      case "pages": {
        const at = Math.floor(Date.now() / 1_000);
        await seen(
          "pages",
          () => {
            const one = (id: number, title: string) => ({ id, on: [{ id: id + 10, kind: "price" as const, title, deep: 0 }] });
            linkPagesPieces({ pages: [one(1, "Apple"), one(2, "Bitcoin")], go: 2 }).forEach(send);
            send({ type: "fill", id: 11, at, state: "closed", price: { value: "$273.40", change: 12, up: true } });
            send({ type: "fill", id: 12, at, state: "live", price: { value: "$98,214", change: 14, up: false, coin: true } });
          },
          "Does it show a page for Bitcoin at $98,214, and one for Apple beside it?",
        );
        return await seen("pages, taken off", () => linkPagesPieces({ pages: [] }).forEach(send), "Are both of these pages gone?");
      }
      case "clock": {
        const now = new Date();
        return await seen(
          "clock",
          () =>
            send({
              type: "clock",
              unix: Math.floor(now.getTime() / 1_000),
              offsetMin: Math.max(-720, Math.min(840, -now.getTimezoneOffset())),
            }),
          `Does it show ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}?`,
        );
      }
      case "brief":
        return await seen(
          "brief",
          () => send({ type: "brief", brief: { kind: "change", title: "Apple", value: "$273.40", change: "1.2%", up: true } }),
          "Does it show Apple at $273.40, up 1.2%?",
        );
      // Its level comes in its health, and a wake word is refused before this.
      case "battery":
      case "wake":
    }
  };
  for (const { slot, capability } of slots) {
    if (gone()) break;
    await judge(capability, slot);
  }
  const messages = (): LinkCheck =>
    judged(
      "messages",
      unread.length === 0,
      unread.length === 0
        ? "all it sent could be read"
        : `${String(unread.length)} of what it sent could not be read (${[...new Set(unread)].join(", ")})`,
    );
  if (gone()) {
    checks.push(messages(), judged("connection", false, "it was gone before all it has was checked"));
    return checks;
  }

  // Two in a row, for the time between them.
  const healthy = () => heard.flatMap((one) => saidOf("health")(one) ?? []);
  while (healthy().length < 2 && (await next(saidOf("health"), HEALTH_GAP_MS)) !== undefined);
  const said = healthy();
  const gap = Math.max(...said.slice(1).map(({ atMs }, at) => atMs - (said[at]?.atMs ?? atMs)));
  checks.push(
    said.length < 2
      ? judged("health", false, `${said.length === 0 ? "none" : "one, and then none"} in ${seconds(HEALTH_GAP_MS)}`)
      : judged("health", gap <= HEALTH_GAP_MS, `every ${seconds(gap)} at most`),
  );
  if (slots.some(({ capability }) => capability.cap === "battery")) {
    const level = said.findLast(({ message }) => message.batteryPct !== undefined)?.message.batteryPct;
    checks.push(
      judged("battery", level !== undefined, level === undefined ? "no health said its level" : `${String(level)}% in its health`),
    );
  }
  checks.push(messages());
  return checks;
}

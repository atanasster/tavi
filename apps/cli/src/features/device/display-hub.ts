import { randomBytes } from "node:crypto";

import { DISPLAY_ATTEND_PER_SECOND, DISPLAY_MAX_SINKS, type DisplayFrame, type DisplaySink } from "@tavi/contracts";

import { fitToSink } from "./display-fit.js";
import { type DisplaySceneEvent, type DisplaySceneState, initialDisplayScene, reduceDisplayScene, sceneOf } from "./display-scene.js";
import { type EmbodimentHub, embodimentOf } from "./embodiment.js";
import { type DeviceTime, type DeviceTimer, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * The owner's screens: at most `DISPLAY_MAX_SINKS` sinks, each given the scene as it attaches and every change after,
 * fitted to it (`fitToSink`) and only what it may show. The hub is one more body of the embodiment arbiter, so a
 * screen is told the same cue, attention and voice as a head. It decides on events only: the one time it keeps is
 * when it last sent each sink an `attend`, so a busy second drops one rather than queue it.
 */

/** A sink as the hub holds it: on a serial line, the most bytes a frame's fields may take there. */
export interface HeldSink extends DisplaySink {
  readonly lineBytes?: number;
}

/** Whether `sink` may be sent a frame that is private (`DisplaySceneEvent`): the person's words, a message's body. */
export type PrivacyRule = (sink: HeldSink, isPrivate: boolean) => boolean;

/** Refused: as many sinks as the hub may hold, the id already held, or the sink failed as it was given the scene. */
export type DisplayAttach =
  | { readonly ok: true; readonly detach: () => void }
  | { readonly ok: false; readonly reason: "full" | "taken" | "failed" };

export interface DisplayHub {
  /** Attach a sink, which is given the scene at once; refused past `DISPLAY_MAX_SINKS`, or for an id already held. */
  attach(sink: HeldSink): DisplayAttach;
  /** A change to the scene that does not come from the arbiter: a caption, a card, the marks beside the face. */
  dispatch(event: DisplaySceneEvent): void;
  /** The scene now, and the sinks held. */
  readonly state: DisplaySceneState;
  readonly sinks: readonly HeldSink[];
  /** The owner's monotonic clock, as the scene's events read it. */
  now(): number;
}

export interface DisplayHubOptions {
  /** New at each owner start. */
  readonly epoch?: string;
  /** A monotonic clock, in ms. */
  readonly now?: () => number;
  readonly privacy?: PrivacyRule;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
}

const ATTEND_GAP_MS = 1_000 / DISPLAY_ATTEND_PER_SECOND;

export function createDisplayHub(options: DisplayHubOptions = {}): DisplayHub {
  const time = options.time ?? REAL_DEVICE_TIME;
  const now = options.now ?? (() => time.monotonicMs());
  const privacy = options.privacy ?? (() => true);
  let state = initialDisplayScene(options.epoch ?? randomBytes(6).toString("base64url"));
  const held = new Map<string, { readonly sink: HeldSink; lastAttendMs?: number }>();

  /** Lets go of `sink`: only that sink, never a later one attached under the same id. */
  const detach = (sink: HeldSink, error?: unknown) => {
    const id = sink.id;
    const entry = held.get(id);
    if (entry?.sink !== sink) return;
    held.delete(id);
    if (error !== undefined) options.onDiagnostic?.("a screen failed and was detached", { sink: id, error: String(error) });
    try {
      entry.sink.close();
    } catch {
      // Closing a sink that already failed: nothing more to do.
    }
  };

  const deliver = (id: string, frame: DisplayFrame, isPrivate: boolean, atMs: number) => {
    const entry = held.get(id);
    if (entry === undefined || !privacy(entry.sink, isPrivate)) return;
    if (frame.type === "attend") {
      if (entry.lastAttendMs !== undefined && atMs - entry.lastAttendMs < ATTEND_GAP_MS) return;
      entry.lastAttendMs = atMs;
    }
    const textMinPx = state.prefs?.textMinPx;
    const fitted = fitToSink(frame, entry.sink.capabilities, {
      ...(entry.sink.lineBytes === undefined ? {} : { lineBytes: entry.sink.lineBytes }),
      ...(textMinPx === undefined ? {} : { textMinPx }),
    });
    if (fitted === undefined) return;
    try {
      entry.sink.send(fitted);
    } catch (error) {
      detach(entry.sink, error);
    }
  };

  const apply = (event: DisplaySceneEvent) => {
    const reduced = reduceDisplayScene(state, event);
    state = reduced.state;
    for (const { frame, private: isPrivate } of reduced.frames)
      for (const id of [...held.keys()]) deliver(id, frame, isPrivate, event.atMs);
  };

  return {
    attach(sink) {
      if (held.has(sink.id)) return { ok: false, reason: "taken" };
      if (held.size >= DISPLAY_MAX_SINKS) return { ok: false, reason: "full" };
      held.set(sink.id, { sink });
      const atMs = now();
      const scene = sceneOf(state, atMs, (isPrivate) => privacy(sink, isPrivate));
      deliver(sink.id, { type: "scene", scene }, false, atMs);
      if (held.get(sink.id)?.sink !== sink) return { ok: false, reason: "failed" };
      return { ok: true, detach: () => detach(sink) };
    },
    dispatch: apply,
    get state() {
      return state;
    },
    get sinks() {
      return [...held.values()].map((entry) => entry.sink);
    },
    now,
  };
}

/**
 * The owner's privacy rule for its screens: something private (the person's own words, a message's body) goes only to
 * a screen at the device (`local`), and only while no one else may be reading it (`othersPresent`).
 */
export function screenPrivacy(othersPresent: () => boolean): PrivacyRule {
  return (sink, isPrivate) => !isPrivate || (sink.trust === "local" && !othersPresent());
}

/** A screen on a serial line: what it said it is, and its line, which may be too busy to take a frame. */
export interface LineScreen {
  readonly capabilities: HeldSink["capabilities"];
  /** The most bytes a frame's fields may take on its line. */
  readonly lineBytes: number;
  /** False when the line could not take the frame. */
  send(frame: DisplayFrame): boolean;
}

/** How soon a screen on a serial line whose line dropped a frame of the scene is given the whole scene again. */
export const LINE_SCREEN_RESYNC_MS = 50;

/**
 * A screen on a serial line attached to `hub` as a sink at the device (`local`). A frame its busy line could not take is
 * not sent late: nothing more is sent until, `LINE_SCREEN_RESYNC_MS` later, the screen is given the whole scene again,
 * at a rev past any it has seen, so it takes the scene in place of what it missed. Returns its detach.
 */
export function attachLineSink(
  hub: DisplayHub,
  id: string,
  screen: LineScreen,
  onRefused: (reason: "full" | "taken" | "failed") => void,
  time: DeviceTime = REAL_DEVICE_TIME,
): () => void {
  let detach: (() => void) | undefined;
  let again: DeviceTimer | undefined;
  let closed = false;
  const attach = () => {
    const sink: HeldSink = {
      id,
      trust: "local",
      capabilities: screen.capabilities,
      lineBytes: screen.lineBytes,
      send: (frame) => {
        if (again !== undefined || screen.send(frame) || closed) return;
        again = time.setTimeout(() => {
          again = undefined;
          if (closed) return;
          detach?.();
          attach();
        }, LINE_SCREEN_RESYNC_MS);
        again.unref?.();
      },
      close: () => {},
    };
    const attached = hub.attach(sink);
    detach = attached.ok ? attached.detach : undefined;
    if (!attached.ok) onRefused(attached.reason);
  };
  attach();
  return () => {
    closed = true;
    if (again !== undefined) time.clearTimeout(again);
    detach?.();
  };
}

/** Takes what is private off every screen, as someone else came into the room: it is not drawn again for them. */
export function withholdPrivate(hub: DisplayHub): void {
  const atMs = hub.now();
  if (hub.state.caption?.private === true) hub.dispatch({ kind: "clearCaption", atMs });
  for (const card of hub.state.cards) if (card.private) hub.dispatch({ kind: "clearCard", atMs, cardId: card.shown.cardId });
}

/** Makes `hub` a body of the arbiter: each cue, attention, expressive change and speech track becomes a scene event. */
export function attachToArbiter(hub: DisplayHub, arbiter: EmbodimentHub): () => void {
  return arbiter.attach((output) => hub.dispatch({ kind: "embodiment", atMs: hub.now(), output }));
}

type Diagnostic = (message: string, fields?: Record<string, unknown>) => void;
const hubs = new WeakMap<object, DisplayHub>();
const diagnostics = new WeakMap<object, Diagnostic>();
const privacies = new WeakMap<object, PrivacyRule>();

/**
 * Each owner's display hub, made the first time it is asked for, attached to the owner's arbiter as one of its
 * bodies. It reports to the last diagnostic given and keeps the last privacy rule given, as `embodimentOf` does.
 */
export function displayHubOf(runtime: object, onDiagnostic?: Diagnostic, privacy?: PrivacyRule): DisplayHub {
  if (onDiagnostic !== undefined) diagnostics.set(runtime, onDiagnostic);
  if (privacy !== undefined) privacies.set(runtime, privacy);
  let hub = hubs.get(runtime);
  if (hub === undefined) {
    hub = createDisplayHub({
      onDiagnostic: (message, fields) => diagnostics.get(runtime)?.(message, fields),
      privacy: (sink, isPrivate) => privacies.get(runtime)?.(sink, isPrivate) ?? true,
    });
    attachToArbiter(hub, embodimentOf(runtime));
    hubs.set(runtime, hub);
  }
  return hub;
}

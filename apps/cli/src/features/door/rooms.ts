import { isDeepStrictEqual } from "node:util";

import {
  BARGE_IN_MIN_SPEECH_MS,
  DEVICE_MAX_CAMERAS,
  LINK_SOUND_RATE,
  LinkServerMessageSchema,
  SPEECH_FRAME_MS,
  SPEECH_MAX_LEVELS,
  linkCapabilityName,
  type ClientEvent,
  type DeviceWatchedCamera,
  type DeviceHealth,
  type DeviceNamed,
  type DevicePeer,
  type DevicePayload,
  type DevicePhraseName,
  type DeviceSettingsResult,
  type LinkCapability,
  type LinkCapabilityKind,
  type LinkChannel,
  type LinkErrorCode,
  type LinkRefused,
  type LinkServerMessage,
  type LinkSlot,
  type MeasuredSpeech,
  type RecognitionHints,
  type SettingApplied,
  controllerName,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import { definedOnly } from "@tavi/contracts/util";
import { prefixedId, serialLock, type SerialLock } from "@tavi/node-kit";
import type { IpcClient } from "@tavi/runtime";

import { catalogPieces } from "../device/catalogs.js";
import { faultPieces } from "../device/fault-lists.js";
import { measuredLevels } from "../device/speech-track.js";
import { allowance } from "./allowance.js";
import { boardBells, type Announced, type BoardBells, type BoardBellsOptions } from "./bells.js";
import { boardCalls, boardLists, boardSettings, type BoardCalls, type BoardLists, type BoardSettings } from "./calls.js";
import { boardFaults, type BoardFaults } from "./faults.js";
import type { LinkConnection, LinkReader } from "./connection.js";
import { boardEars, type BoardEars } from "./ears.js";
import { boardLights, type BoardLights } from "./lights.js";
import { openGateway } from "./gateway.js";
import { openControllerTunnels, type ControllerTunnel } from "./motion-tunnel.js";
import { limitScreens, openScreenTunnel, type ScreenOf } from "./screen-tunnel.js";
import type { ScreenSocket } from "../../server/display-relay.js";
import type { LinkTimes } from "./pulse.js";
import type { KeptTimers } from "./timers-file.js";
import { manifestClaimOf, manifestPieces, type ManifestPieces } from "./manifest-pieces.js";
import { boardLooks, camerasOf, type BoardLooks, type Eyes } from "./looks.js";
import { madeAhead } from "./made-ahead.js";
import { boardMouth, type BoardMouth, type SaidSoFar, type Speaker, type ToSay } from "./mouth.js";
import { boardReplies, type Aloud, type Replies } from "./replies.js";
import { boardScreens, type BoardScreens, type Screen } from "./screens.js";
import { boardSenses, kindsOf, type BoardSenses } from "./senses.js";
import { canSpeak, type DoorSpeech, type Speaking } from "./speech.js";
import { openDeviceSession, type DeviceOffers, type DeviceSession } from "./session.js";

/** How long a device's session outlasts its last board: one that restarts, or loses the network, finds it as it was. */
const HELD_MS = 30_000;
/** How many times longer a device is kept whose mute switch, or answer to a reminder, the owner has not heard of: an hour. */
const MUTING_HELD = 120;
/** How often the owner is told how a board is, of what the board says every ten seconds. */
const HEALTH_EVERY_MS = 60_000;

/** From where the door counts what a button asked, and what was spoken: a board counts what is typed on it from 0. */
const ASKED_FROM = 2 ** 31;
/** What the door says in its own words, or the owner has it say by name: made into sound ahead. */
const PHRASES: readonly DevicePhraseName[] = ["timerDone", "turnFailed", "modelUnavailable", "stillWorking"];
/** The least a button to talk is held for something to have been said. */
const TALK_LEAST_MS = 300;
/** The most words a board may say at once, and how soon it may say more after. */
/** The screens one board may have open at once: there is room at the owner for four in all. */
const BOARD_SCREENS_MAX = 2;
const SAYS_BURST = 5;
const SAY_EVERY_MS = 1_000;
/** The same of what is answered on a board's screen. */
const ANSWERS_BURST = 10;
const ANSWER_EVERY_MS = 1_000;
/** And so many times it may have its pages changed: quicker than a finger does it, since one that was let go would come back there. */
const ARRANGES_BURST = 32;
const ARRANGE_EVERY_MS = 200;
/** A finger may switch a light so many times in a row, and a stuck one this often after. */
const SWITCHES_BURST = 16;
const SWITCH_EVERY_MS = 300;
/** How often the time the boards show is looked at. */
const CLOCK_CHECK_MS = 60_000;
/** How often the owner is asked again what language and time zone the household keeps, for a board that shows the time. */
const PLACE_AGAIN_MS = 60 * 60_000;

/** The capabilities a device's boards may not share a name for: each is spoken of by its id alone. */
const NAMED: ReadonlySet<LinkCapabilityKind> = new Set(["camera", "sensor", "input", "audio.in", "audio.out"]);

/** A device, as the door serves it: its id, and the folder its endpoint is in. */
interface RoomDevice {
  readonly deviceId: string;
  readonly folder: string;
}

interface RoomBoard {
  /** Which part of its device it is. */
  readonly part: string;
  readonly connection: LinkConnection;
  readonly slots: readonly LinkSlot[];
}

export interface RoomsOptions {
  /** Connects to the endpoint in a device's folder, as its sidecar. */
  readonly connect: (folder: string) => Promise<IpcClient>;
  readonly log: (line: string) => void;
  /** Tells the owner how a board is; null once it is gone. */
  readonly onHealth: (deviceId: string, part: string, health: DeviceHealth | null) => void;
  /** What makes words of what the boards hear, and sound of what they say; nothing while there is none. */
  readonly speech?: (() => DoorSpeech | undefined) | undefined;
  /** On a clock that never goes back. */
  readonly nowMs?: (() => number) | undefined;
  /** The time of day, in milliseconds since 1970. */
  readonly wallMs?: (() => number) | undefined;
  readonly clockCheckMs?: number | undefined;
  readonly heldMs?: number | undefined;
  readonly retryMs?: number | undefined;
  /** Where a device's timers are kept over a restart of the door; in memory alone while this is not said. */
  readonly timersOf?: ((folder: string) => KeptTimers) | undefined;
  /** Takes a board whose lines another board carries, by the port that is. */
  readonly onCarried?: ((connection: LinkConnection, port: string) => void) | undefined;
  /** Brings a screen whose frames a board carries to the owner; one is let go at once while there is no way there. */
  readonly relayScreen?: ((screen: ScreenSocket, of: ScreenOf) => void) | undefined;
  readonly times?: LinkTimes | undefined;
}

/** Words for the owner, as whoever said them counts them. */
interface Asked {
  readonly id: number;
  readonly text: string;
  readonly lang?: Locale | undefined;
  /** What was typed is answered in text alone. */
  readonly aloud?: boolean;
  /** How many presses there had been when it was said, or asked by a button. */
  readonly since?: number;
  /** Of what was spoken: what it goes by, and when it had been said. */
  readonly spoken?: { readonly utteranceId: string; readonly endedMs: number };
}

interface Joined {
  /** What its device does not take of it. */
  readonly refused: readonly LinkRefused[];
  /** Hears what the board says from its `welcome` on, and that it is gone. */
  readonly reader: LinkReader;
  /** It was told that it is let in: from now on it may be sent things. */
  readonly welcomed: () => void;
}

/** The devices that have a board here. Whatever it is made of, each is one device to the owner: one session, for all its boards. */
export interface Rooms {
  /** There is other speech now, or none: what is said often is made ahead with what there is. */
  readonly speechChanged: () => void;
  readonly join: (device: RoomDevice, board: RoomBoard) => Joined;
  /** These devices have a board, here or away. Nothing is held for another, whose last was taken out: no board of it will be back. */
  readonly keep: (deviceIds: readonly string[]) => void;
  /** The motion controllers whose last check passed, each `device/board/id`: only these are the owner's to move. */
  readonly controllers: (names: readonly string[]) => void;
  readonly close: () => void;
}

/** A board of a device, and how far it has been told what there is to tell. */
interface Member extends RoomBoard, Screen, Eyes {
  /** Its manifest, when it has one. A board that has none knows nothing of names either: its firmware is older. */
  readonly pieces: ManifestPieces | undefined;
  readonly senses: BoardSenses;
  readonly speakers: readonly Speaker[];
  /** The tools of its own that chats have it run. */
  readonly calls: BoardCalls;
  /** What its lists hold: said again to an owner that begins anew. */
  readonly lists: BoardLists;
  readonly faults: BoardFaults;
  /** What it says is in force of its settings: the same. */
  readonly settings: BoardSettings;
  /** What it was asked to take since it came, by the setting. */
  readonly asked: Map<string, SetMessage>;
  welcomed: boolean;
  named: Pick<DeviceNamed, "handle" | "name" | "area"> | undefined;
  /** The other devices it was told that its device may reach: nothing yet, on this connection. */
  peers: readonly DevicePeer[] | undefined;
}

type SetMessage = Extract<LinkServerMessage, { readonly type: "set" }>;

/** Says each of them in a message of its own, with as much of what it takes as the board's line holds. */
function sendPeers(connection: Pick<LinkConnection, "send">, peers: readonly DevicePeer[]): void {
  if (peers.length === 0) return void connection.send({ type: "peers", n: 0, last: true });
  for (const [n, { handle, kind, takes }] of peers.entries()) {
    const peer = { type: "peers", n, last: n === peers.length - 1, handle, ...definedOnly({ kind }) } as const;
    for (let fits = takes.length; fits >= 0 && !connection.send({ ...peer, takes: takes.slice(0, fits) }); fits -= 1);
  }
}

/** What a device's boards have between them. */
interface Offered {
  readonly device: DeviceOffers;
  readonly cameras: readonly DeviceWatchedCamera[];
}

/** How many things that chats have a device say wait there at once. */
const ANNOUNCED_MAX = 4;

interface Room {
  readonly boards: Set<Member>;
  readonly session: DeviceSession;
  /** The lists of faults of its boards go to the owner one after another, whole. */
  readonly faultsInTurn: SerialLock;
  readonly replies: Replies;
  readonly lights: BoardLights;
  readonly screens: BoardScreens;
  readonly looks: BoardLooks;
  readonly ears: BoardEars<Member>;
  readonly mouth: BoardMouth;
  readonly bells: BoardBells;
  /** The boards that went away with an alarm the owner had not taken yet: it is still being said. */
  readonly untaken: Set<{ readonly part: string; readonly senses: Pick<BoardSenses, "outdone" | "owes" | "stop"> }>;
  /** What a chat has it say and that has not ended, by the id of its call: how each is taken back. */
  readonly announced: Map<string, () => void>;
  /** The part of a reply that a press just stopped, for the owner to be told. */
  stopped: SpokenPart | undefined;
  /** The last thing that was asked, spoken or typed. */
  asked: object | undefined;
  /** The last of them that a page answers on a screen, and which boards have it: those with the home's, or with those that were asked for. */
  paged: { readonly asked: object | undefined; readonly of: "home" | "pages" } | undefined;
  /** In what language, voice and words the household is spoken to. */
  spokenTo: Pick<DeviceSettingsResult, "language" | "voice" | "phrases" | "fillers"> | undefined;
  /** The names the household gave, as they are misheard: the last list the owner sent. */
  hints: RecognitionHints | undefined;
  /** When the owner last said what the household keeps. */
  settledAtMs: number;
  offers: Offered;
  leaving: NodeJS.Timeout | undefined;
  /** Its device has no board any more. */
  isLeft: boolean;
  /** What the owner last said of the device. */
  known: DeviceSettingsResult["device"];
  /** The other devices that a person let it reach, as the owner last said, if it did: in memory only, and in no log. */
  peers: readonly DevicePeer[] | undefined;
  /**
   * The value the owner last said is wanted of each setting, by the board and the setting: handed to a board as it comes
   * back with the firmware that was approved.
   */
  readonly wanted: Map<string, Map<string, SetMessage>>;
  /** Where the mute switch of each board that has moved one is: any that is on mutes the device. */
  readonly switches: Map<Member, boolean>;
  /** What the owner is to be told of them, until it has taken it. */
  muting: { readonly on: boolean } | undefined;
  /** Its log says that nothing here makes out what is said. */
  deafSaid: boolean;
  /** Its log says that no timer rings here. */
  timerSaid: boolean;
}

interface SpokenPart {
  readonly taskId: string;
  readonly chunkIndex: number;
  readonly chars: number;
}

export function openRooms({
  connect,
  log,
  heldMs = HELD_MS,
  retryMs,
  onHealth,
  speech = () => undefined,
  nowMs = () => performance.now(),
  wallMs = () => Date.now(),
  timersOf,
  clockCheckMs = CLOCK_CHECK_MS,
  onCarried = () => undefined,
  relayScreen = (screen) => screen.close(0, "no owner"),
  times,
}: RoomsOptions): Rooms {
  const rooms = new Map<string, Room>();
  let closed = false;
  const speaking = (): Speaking | undefined => {
    const by = speech();
    return by !== undefined && canSpeak(by) ? by : undefined;
  };
  const voice = madeAhead(speaking);
  /** How many questions were counted here. */
  let asked = 0;
  const controllerTunnels = openControllerTunnels({ log });
  /** Of the boards that are here, by `device/board/id`. */
  const controllersHere = new Map<string, ControllerTunnel>();
  let checkedControllers: ReadonlySet<string> = new Set();
  const clocks = setInterval(() => {
    for (const { boards, screens, session, settledAtMs } of rooms.values()) {
      if (!has(boards, "clock")) continue;
      screens.tellTime();
      if (nowMs() - settledAtMs >= PLACE_AGAIN_MS) session.offersChanged();
    }
  }, clockCheckMs);
  clocks.unref();

  const roomOf = ({ deviceId, folder }: RoomDevice): Room => {
    const known = rooms.get(deviceId);
    if (known !== undefined) {
      known.session.retryNow();
      return known;
    }
    const boards = new Set<Member>();
    const offersNow = (): Offered => offersOf(boards);
    const welcomed = (): readonly Member[] => [...boards].filter((board) => board.welcomed);
    const lights = boardLights(() => {
      for (const board of welcomed()) light(room, board);
    });
    const replies = boardReplies(async () => {
      const { stopped: heard } = room;
      room.stopped = undefined;
      // A press is meant: it counts as the least that a person says who means to stop it.
      return await room.session.ask({ action: "interrupt", speechMs: BARGE_IN_MIN_SPEECH_MS, ...definedOnly({ heard }) });
    }, lights.saw);
    const mouth = boardMouth({
      speakers: () => welcomed().flatMap(({ speakers }) => speakers),
      speech: {
        say: (text, lang, onSound, options) => voice.say(text, lang, onSound, { ...options, voice: room.spokenTo?.voice }),
      },
      saw: lights.sounds,
      log: (line) => log(`door: ${deviceId}: ${line}`),
      nowMs,
    });
    const screens = boardScreens({
      screens: welcomed,
      ask: async (payload) => await room.session.ask(payload),
      log: (line) => log(`door: ${deviceId}: ${line}`),
      onCard: (asks) => room.bells.card(asks),
      onAsks: () => {
        relight(room);
      },
      onPage: (of) => {
        room.paged = { asked: room.asked, of };
      },
      nowMs,
      wallMs,
    });
    // A switch that is gone since still counts until the owner has heard of it.
    const mutedNow = (): boolean => muted(room) || room.muting?.on === true;
    const looks = boardLooks({
      boards: welcomed,
      muted: mutedNow,
      answer: (frame) => void room.session.ask({ action: "frame", ...frame }),
      log: (line) => log(`door: ${deviceId}: ${line}`),
    });
    const ears = boardEars<Member>({
      microphone: (board) =>
        [board, ...welcomed()].flatMap((one) => {
          const heard = one.slots.find(({ capability }) => capability.cap === "audio.in");
          return heard === undefined ? [] : [{ board: one, slot: heard.slot }];
        })[0],
      speech,
      muted: mutedNow,
      hints: () => room.hints,
      presses: replies.presses,
      heard: async ({ text, lang, timing, endedMs, presses }, board) => {
        const utteranceId = prefixedId("say");
        await askOwner(room, board, { id: nextAsked(), text, lang, aloud: true, since: presses, spoken: { utteranceId, endedMs } });
        void room.session.ask({ action: "timing", utteranceId, ...timing });
      },
      saw: lights.hears,
      log: (line) => log(`door: ${deviceId}: ${line}`),
      nowMs,
    });
    const room: Room = {
      boards,
      replies,
      lights,
      screens,
      looks,
      ears,
      mouth,
      bells: boardBells({
        mouth,
        speaks: () => speaks(room),
        says: () => speaking() !== undefined,
        talking: ears.listens,
        answering: replies.answering,
        rings: lights.rings,
        timerWords: () => (room.spokenTo === undefined ? undefined : timerWords(room.spokenTo)),
        said: screens.said,
        kept: keptTimers(folder),
        log: (line) => log(`door: ${deviceId}: ${line}`),
        nowMs,
      }),
      announced: new Map(),
      stopped: undefined,
      asked: undefined,
      paged: undefined,
      spokenTo: undefined,
      hints: undefined,
      settledAtMs: nowMs(),
      offers: offersNow(),
      leaving: undefined,
      isLeft: false,
      known: undefined,
      peers: undefined,
      wanted: new Map(),
      switches: new Map(),
      untaken: new Set(),
      muting: undefined,
      deafSaid: false,
      timerSaid: false,
      faultsInTurn: serialLock(),
      session: openDeviceSession({
        connect: async () => await connect(folder).catch(awayError),
        offers: () => (room.offers = offersNow()).device,
        cameras: () => offersNow().cameras,
        onSettings: (settings, begins) => {
          room.known = settings.device;
          // As the owner counts them from its start, a list from one that begins anew is newer whatever its count.
          if (begins) room.hints = undefined;
          // It says all that is wanted as it is watched, and may want less than the one before.
          if (begins) room.wanted.clear();
          hinted(room, settings.hints);
          room.settledAtMs = nowMs();
          room.spokenTo = settings;
          prepare(room);
          tell(room);
          for (const board of boards) handSettings(room, board);
          screens.settings(settings);
          for (const { senses } of boards) senses.again();
          if (begins)
            for (const { lists, faults } of boards) {
              lists.again();
              faults.retry(true);
            }
          // A switch that is on is on to an owner that begins anew, whatever that one kept.
          if (begins && muted(room)) room.muting ??= { on: true };
          void mute(room);
        },
        onWatched: () => {
          screens.pages.again();
          // Not before: of a board that nobody approved yet, an owner keeps it only while the device is watched.
          for (const { settings } of boards) settings.again();
        },
        onLost: () => {
          replies.lost();
          screens.lost();
          screens.pages.lost();
          for (const { calls } of boards) calls.stop();
        },
        onEvent: (event, subscriptionId) => {
          replies.event(event, subscriptionId);
          screens.event(event);
          if (event.kind === "camera.capture") looks.asked(event);
          // One that a screen shows is not kept for a speaker the device does not have.
          if (event.kind === "device.notice" && (has(boards, "audio.out") || !has(boards, "remind"))) room.bells.remind(event);
          if (event.kind === "device.hints") hinted(room, event.hints);
          // Stopped on a screen of the device's.
          if (event.kind === "device.effect" && event.effects.some(({ kind }) => kind === "interrupt")) {
            room.bells.hush();
            room.mouth.hush();
            room.replies.silence();
          }
          if (event.kind === "device.say") announce(room, event);
          if (event.kind === "device.show") showWords(room, event);
          if (event.kind === "device.call") run(room, event);
          if (event.kind === "device.cancel") {
            room.announced.get(event.id)?.();
            for (const { calls } of boards) calls.cancel(event.id);
          }
          if (event.kind === "device.set") {
            const { part = "", id, value, n } = event;
            const wanted = room.wanted.get(part) ?? new Map<string, SetMessage>();
            room.wanted.set(part, wanted);
            if (value === undefined) return void wanted.delete(id);
            const message: SetMessage = { type: "set", id, value, n };
            wanted.set(id, message);
            // The owner looked at what it has, once it was told of it.
            for (const board of boards) if (board.part === part && manifestKnown(room, board) !== undefined) handSetting(board, message);
          }
          if (event.kind === "device.peers") {
            room.peers = event.peers;
            tell(room);
          }
          if (event.kind !== "device.named" || room.known === undefined) return;
          const { handle, name, area, buttons, confirms, language, voice: called } = event;
          const speaksOtherwise = room.known.language !== language || room.known.voice !== called;
          room.known = { ...room.known, handle, name, area, buttons, confirms, language, voice: called };
          // The words of that language are the owner's to give.
          if (speaksOtherwise) room.session.offersChanged();
          tell(room);
          // It is told this too once a board of its was approved, whose doors and alarms were refused until then.
          for (const { senses, faults } of boards) {
            senses.retry();
            faults.retry();
          }
          // Each of them, since a button that may no longer say yes has its light on still.
          if (screens.asks()) for (const board of room.boards) if (board.welcomed) light(room, board);
        },
        log: (line) => log(`door: ${deviceId}: ${line}`),
        retryMs,
      }),
    };
    rooms.set(deviceId, room);
    return room;
  };
  /** Kept by the time of day, and run on a clock that no change of it moves. */
  const keptTimers = (folder: string): BoardBellsOptions["kept"] => {
    const kept = timersOf?.(folder);
    if (kept === undefined) return undefined;
    const aheadMs = wallMs() - nowMs();
    return {
      dueMs: kept.read().map((dueAt) => dueAt - aheadMs),
      changed: (dueMs) => kept.write(dueMs.map((due) => Math.round(due + wallMs() - nowMs()))),
    };
  };
  const end = ({ leaving, session, lights, looks, ears, mouth, bells, announced, untaken }: Room): void => {
    clearTimeout(leaving);
    for (const { senses } of untaken) senses.stop();
    // Nobody there stops them: that they were heard, or not, is not known.
    announced.clear();
    ears.drop();
    bells.close();
    mouth.hush();
    session.close();
    lights.close();
    looks.close();
  };
  const leave = (deviceId: string, room: Room, times = 1): void => {
    clearTimeout(room.leaving);
    room.leaving = undefined;
    if (closed || room.boards.size > 0) return;
    const over = (): void => {
      end(room);
      if (rooms.get(deviceId) === room) rooms.delete(deviceId);
    };
    // Until it is over, the owner takes this session for a sidecar of the device's own, and lets no board into it.
    if (room.isLeft) return over();
    room.leaving = setTimeout(() => {
      // A timer rings when its board is back, or is let go an hour after it ran out.
      if (room.bells.waits()) return leave(deviceId, room, times);
      for (const one of room.untaken) if (!one.senses.owes()) room.untaken.delete(one);
      // The owner is not to take the last board for one that is still there meanwhile.
      if (room.untaken.size > 0 && times === 1) room.session.offersChanged();
      if ((room.muting !== undefined || room.screens.owes() || room.untaken.size > 0) && times < MUTING_HELD)
        return leave(deviceId, room, times + 1);
      over();
    }, heldMs);
    room.leaving.unref();
  };
  /** Says what the device can do again, when a board that came or went made it another. */
  const offer = (room: Room): void => {
    if (room.boards.size > 0 && !isDeepStrictEqual(room.offers, offersOf(room.boards))) room.session.offersChanged();
  };

  /** Makes ahead what is said often on a device that has a speaker. */
  const prepare = ({ boards, spokenTo }: Room): void => {
    if (spokenTo === undefined || !has(boards, "audio.out")) return;
    const { language, phrases, fillers } = spokenTo;
    voice.prepare(
      [
        ...PHRASES.flatMap((name) => lineOf(phrases[name], language)),
        ...SUPPORTED_LOCALES.flatMap((lang) => Object.values(fillers[lang] ?? {}).flatMap((text) => lineOf(text, lang))),
      ].map((line) => ({ ...line, voice: spokenTo.voice })),
    );
  };
  /** Says `text` on the device's speakers, when it has any and there is speech. */
  const sayAloud = (room: Room, text: string, lang: Locale | undefined, seen: Omit<ToSay, "what"> = {}): void => {
    if (speaks(room) && speaking() !== undefined)
      room.mouth.say({ what: { text, lang: lang ?? room.spokenTo?.language ?? "en" }, ...seen });
  };
  /** Says something of a reply, and tells the owner how much of it was heard. */
  const replyAloud = (room: Room, { text, lang, part, filler }: Aloud, answers: () => void): void => {
    if (filler === true) {
      if (room.mouth.silentMs() > 0) sayAloud(room, text, lang);
      return;
    }
    if (part === undefined) return void sayAloud(room, text, lang, { started: answers });
    const report = (said: Omit<Extract<DevicePayload, { readonly action: "spoken" }>, "action" | "taskId" | "chunkIndex">): void =>
      void room.session.ask({ action: "spoken", ...part, ...said });
    let track: MeasuredSpeech | undefined;
    let started = false;
    sayAloud(room, text, lang, {
      made: (sound, chars) => {
        track = trackOf(sound);
        if (started) report({ chars, done: false, ...definedOnly({ track }) });
      },
      started: () => {
        started = true;
        answers();
        report({ chars: 0, done: false, started: true, ...definedOnly({ track }) });
      },
      over: ({ began, whole, chars }: SaidSoFar) => {
        if (began) report({ chars: whole ? text.length : chars, done: whole });
        // The first that was not said whole: what comes after it was not heard at all.
        if (!whole) room.stopped ??= { ...part, chars };
      },
    });
  };

  /** Shows `board`'s lights how things stand. */
  const light = (room: Room, board: Member): void => {
    if (board.shows("cue"))
      board.send({ type: "cue", cue: room.lights.now(), confirm: confirmsOf(room, board).length > 0 && room.screens.asks() });
  };
  /** The buttons of `board` that a yes may come from. One that asks a question of its own says that, and no yes. */
  const confirmsOf = ({ known }: Room, { part }: RoomBoard): readonly string[] =>
    (known?.confirms ?? []).flatMap((one) =>
      one.part === part && known?.buttons.every(({ button }) => button !== one.button) === true ? [one.button] : [],
    );
  /** Shows the boards that a yes may come from whether one is waited for. */
  const relight = (room: Room): void => {
    for (const board of room.boards) if (board.welcomed && confirmsOf(room, board).length > 0) light(room, board);
  };
  /** Tells each board what the household calls its device, and asks for a manifest the owner has not seen. */
  const tell = ({ boards, known, peers }: Room): void => {
    if (known === undefined) return;
    const { handle, name, area } = known;
    for (const board of boards) {
      const { connection, part, pieces } = board;
      if (!board.welcomed || pieces === undefined) continue;
      if (!isDeepStrictEqual(board.named, { handle, name, area })) {
        board.named = { handle, name, area };
        connection.send({ type: "named", handle, name, ...(area === null ? {} : { area }) });
      }
      // That there are none is said too: what it was told on an earlier connection may be old.
      if (peers !== undefined && !isDeepStrictEqual(board.peers, peers)) {
        board.peers = peers;
        sendPeers(connection, peers);
      }
      const digest = manifestClaimOf(board.slots)?.digest;
      if (digest === undefined || pieces.waited()) continue;
      if (!known.manifests.some((one) => one.part === part && one.digest === digest && one.state === "want")) continue;
      pieces.ask();
      connection.send({ type: "want", digest });
    }
  };
  /** How the owner said the manifest stands that `board` has, if it was told of that one. */
  const manifestKnown = (
    { known }: Room,
    { part, slots }: Member,
  ): NonNullable<Room["known"]>["manifests"][number]["state"] | undefined => {
    const digest = manifestClaimOf(slots)?.digest;
    return known?.manifests.find((one) => one.part === part && one.digest === digest)?.state;
  };
  const handSetting = (board: Member, message: SetMessage): void => {
    if (!board.welcomed || board.asked.get(message.id) === message) return;
    board.asked.set(message.id, message);
    board.send(message);
  };
  /** Asks a board for what is wanted of its settings that it was not asked for yet. Firmware nobody approved may take a value for anything. */
  const handSettings = (room: Room, board: Member): void => {
    if (manifestKnown(room, board) !== "approved") return;
    for (const message of room.wanted.get(board.part)?.values() ?? []) handSetting(board, message);
  };
  /** One that was changed at the board is handed back as it is there: the owner wants that now. */
  const changedThere = (room: Room, board: Member, { id, value, status, n = 0 }: SettingApplied): void => {
    const wanted = room.wanted.get(board.part);
    const before = wanted?.get(id);
    if (status !== "local" || before === undefined || n < before.n) return;
    const message: SetMessage = { type: "set", id, value, n };
    wanted?.set(id, message);
    board.asked.set(id, message);
  };
  /** The next question that is counted here: a button's, or one that was spoken. */
  const nextAsked = (): number => {
    asked = (asked + 1) % ASKED_FROM;
    return ASKED_FROM + asked;
  };
  /**
   * Words of a person at `board`, typed, spoken, or a button's to ask: the reply goes to that board, when it shows any,
   * and is said aloud when they were not typed.
   */
  const askOwner = async (room: Room, board: Member, { id, text, lang, aloud = false, since, spoken }: Asked): Promise<void> => {
    const utteranceId = spoken?.utteranceId ?? prefixedId("say");
    let answered = spoken === undefined;
    /** The answer begins to sound: how long the person waited for it. */
    const answers = (): void => {
      if (answered || spoken === undefined) return;
      answered = true;
      const firstAudioMs = Math.round(nowMs() - spoken.endedMs);
      log(`door: ${room.known?.handle ?? "a device"}: answered aloud ${String(firstAudioMs)} ms after the end of what was said`);
      void room.session.ask({ action: "timing", utteranceId, firstAudioMs });
    };
    const asked = {};
    room.asked = asked;
    await room.replies.asked({
      id,
      since,
      ask: async () => {
        const answer = await room.session.ask({
          action: "utterance",
          text,
          utteranceId,
          ...definedOnly({ lang, typed: spoken === undefined ? (true as const) : undefined }),
        });
        if (answer?.kind !== "intent") return answer;
        const { effects } = answer;
        if (effects.some(({ kind }) => kind === "interrupt")) room.mouth.hush();
        // The owner leaves a timer to the device.
        const rings = has(room.boards, "audio.out");
        // One set while the speaker was there may be let go though it is away.
        room.bells.take(rings ? effects : effects.filter(({ kind }) => kind !== "timer.set"));
        if (!rings && !room.timerSaid && effects.some(({ kind }) => kind === "timer.set")) {
          room.timerSaid = true;
          log(`door: ${room.known?.handle ?? "a device"}: a timer was set, and nothing here can ring it`);
        }
        return answer;
      },
      tell: (told) => void (board.shows("text") && board.send(told)),
      aloud: aloud ? (said) => replyAloud(room, said, answers) : undefined,
      answered: aloud ? (taskId) => void shorten(room, asked, taskId) : undefined,
    });
  };
  /** Shows the short form of the reply that ended `taskId`'s turn, while nothing was asked since `asked` and no button pressed. */
  const shorten = async (room: Room, asked: object, taskId: string): Promise<void> => {
    if (!has(room.boards, "brief") || room.asked !== asked) return;
    const presses = room.replies.presses();
    // On a board that has the page that was opened for it, that says it already: it is not covered.
    const paged = (): "home" | "pages" | undefined => (room.paged?.asked === asked ? room.paged.of : undefined);
    const showing = (): readonly Member[] => {
      const of = paged();
      return [...room.boards].filter((board) => board.welcomed && board.shows("brief") && !(of !== undefined && board.shows(of)));
    };
    if (paged() !== undefined && showing().length === 0) return;
    // Only where all of them draw it: the others would be left with nothing.
    const draws = showing().length > 0 && showing().every((board) => board.shows("home"));
    const made = await room.session.ask({ action: "brief", taskId, ...(draws ? { figures: true as const } : {}) });
    if (made === undefined || room.asked !== asked || room.replies.presses() !== presses) return;
    const type = made.figures === undefined ? "brief" : "figures";
    if (made[type] === undefined) return;
    const message = LinkServerMessageSchema.safeParse({ type, [type]: made[type], ...definedOnly({ private: made.private }) });
    if (!message.success) return void log(`door: ${room.known?.handle ?? "a device"}: a reply's short form does not fit a board's screen`);
    // One without those pages may have come since.
    for (const board of showing()) if (type === "brief" || board.shows("home")) board.send(message.data);
  };
  /** Says what a chat has the device say, and tells the owner how it ended. */
  const announce = (room: Room, { id, text, lang, ttlMs }: Extract<ClientEvent, { readonly kind: "device.say" }>): void => {
    if (!speaks(room) || speaking() === undefined) return void room.session.ask({ action: "accept", id, refused: "not_ready" });
    if (room.announced.size >= ANNOUNCED_MAX) return void room.session.ask({ action: "accept", id, refused: "busy" });
    const ENDS = {
      whole: { outcome: "done" },
      cut: { outcome: "interrupted", reason: "person" },
      failed: { outcome: "failed", reason: "fault" },
      late: { outcome: "expired" },
      mute: { outcome: "expired", reason: "unreachable" },
    } as const satisfies Record<Announced, Pick<Extract<DevicePayload, { readonly action: "result" }>, "outcome" | "reason">>;
    const drop = room.bells.announce({ say: text, lang }, ttlMs, (how) => {
      // One that was taken back is answered no more.
      if (room.announced.delete(id)) void room.session.ask({ action: "result", id, ...ENDS[how] });
    });
    room.announced.set(id, () => {
      room.announced.delete(id);
      drop();
    });
  };
  /** Shows a few words on every screen of the device that shows the short form of a reply, where one is. */
  const showWords = (room: Room, { id, text }: Extract<ClientEvent, { readonly kind: "device.show" }>): void => {
    const sent = [...room.boards].filter(
      (board) => board.welcomed && board.shows("brief") && board.send({ type: "brief", brief: { kind: "words", text } }),
    );
    void room.session.ask(sent.length > 0 ? { action: "result", id, outcome: "done" } : { action: "accept", id, refused: "not_ready" });
  };
  /** Has the board that a tool is of run it. Only one that has a manifest declares any. */
  const run = (room: Room, event: Extract<ClientEvent, { readonly kind: "device.call" }>): void => {
    const board = [...room.boards].find((one) => one.welcomed && one.pieces !== undefined && one.part === event.part);
    if (board === undefined) void room.session.ask({ action: "accept", id: event.id, refused: "not_ready" });
    else board.calls.call(event);
  };
  /** Tells the owner where the mute switch is; one it was not there to hear of is told as it is back. */
  const mute = async (room: Room): Promise<void> => {
    const { muting } = room;
    if (muting === undefined) return;
    const taken = await room.session.ask({ action: "sensor", kind: muting.on ? "mute.on" : "mute.off", eventId: prefixedId("door") });
    if (taken !== undefined && room.muting === muting) room.muting = undefined;
  };
  /** Gives the owner a manifest that has all come. */
  const describe = async (room: Room, part: string, text: string): Promise<void> => {
    const kept = await room.session.ask({ action: "manifest", part, text });
    if (kept === undefined || room.known === undefined) return;
    room.known = {
      ...room.known,
      manifests: room.known.manifests.map((one) => (one.part === part ? { ...one, state: kept.state } : one)),
    };
  };

  return {
    speechChanged: () => {
      for (const room of rooms.values()) prepare(room);
    },
    join: (device, board) => {
      const room = roomOf(device);
      const refused = refusals([...room.boards], board.slots);
      const slots = board.slots.filter((slot) => !refused.some((one) => one.slot === slot.slot));
      const claim = manifestClaimOf(slots);
      const pieces = claim === undefined ? undefined : manifestPieces(claim);
      const senses = boardSenses({
        slots,
        nowMs,
        tell: async ({ kind, data, ageMs }) => {
          const answer = await room.session.ask({
            action: "sensor",
            kind,
            eventId: prefixedId("door"),
            source: board.part,
            ageMs,
            ...(data === undefined ? {} : { data }),
          });
          // One dropped for coming too fast was not heard either.
          return answer !== undefined && !(answer.kind === "ignored" && answer.reason === "flooded");
        },
        mute: (on) => {
          room.switches.set(mine, on);
          room.muting = { on: muted(room) };
          if (on) room.ears.drop();
          void mute(room);
        },
        talk: {
          down: (id) => {
            if (room.ears.down(mine, id) || speech() !== undefined || room.deafSaid) return;
            room.deafSaid = true;
            log(`door: ${device.deviceId}: a board was talked to, and no speech is set up here to hear it by`);
          },
          // As often as words may be typed there.
          up: (id, heldMs) => room.ears.up(mine, id, heldMs >= TALK_LEAST_MS && maySay()),
        },
        questionOf: (id) => room.known?.buttons.find(({ button }) => button === id),
        ask: ({ say, lang }) => {
          const since = room.replies.presses();
          return async () => await askOwner(room, mine, { id: nextAsked(), text: say, lang: lang ?? undefined, aloud: true, since });
        },
        pressed: () => {
          const rang = room.bells.hush();
          const sounding = room.mouth.silentMs() === 0;
          // Between two chimes a reply may be said: it ends as at any press.
          if (rang && !sounding) return true;
          room.stopped = undefined;
          room.mouth.hush();
          room.replies.cut(sounding);
          return rang;
        },
        confirms: (id, ageMs) => (confirmsOf(room, mine).includes(id) ? room.screens.confirmAt(nowMs() - ageMs) : undefined),
      });
      const mine: Member = {
        ...board,
        slots,
        pieces,
        senses,
        shows: (kind) => slots.some(({ capability }) => capability.cap === kind),
        takesThings: () => slots.some(({ capability }) => hasThings(capability)),
        takesAny: () => slots.some(({ capability }) => capability.cap === "home" && capability.any === true),
        send: (message) => board.connection.send(message),
        speakers: slots.flatMap(({ slot, capability }) => (capability.cap === "audio.out" ? [speakerOf(board.connection, slot)] : [])),
        welcomed: false,
        calls: boardCalls(
          (message) => board.connection.send(message),
          (told) => void room.session.ask(told),
          nowMs,
        ),
        lists: boardLists(
          ({ id, version, entries }) =>
            void room.session.ask({ action: "catalog", part: board.part, id, version, n: 0, last: true, entries: [...entries] }),
          nowMs,
        ),
        faults: boardFaults(
          async (piece) => (await room.session.ask({ action: "faults", part: board.part, ...piece }))?.recorded === true,
          nowMs,
          room.faultsInTurn,
        ),
        settings: boardSettings((said) => void room.session.ask({ action: "applied", part: board.part, ...said }), nowMs),
        asked: new Map(),
        named: undefined,
        peers: undefined,
      };
      const listed = catalogPieces();
      const faulty = faultPieces();
      const { halfTripMs } = board.connection;
      const relayed = limitScreens((screen) => relayScreen(screen, { folder: device.folder, part: board.part }), BOARD_SCREENS_MAX);
      const carriedScreens = new Map(
        slots.flatMap(({ capability }) =>
          capability.cap === "display"
            ? [[capability.id, openScreenTunnel({ id: capability.id, send: mine.send, relay: relayed, log })] as const]
            : [],
        ),
      );
      const movers = new Map(
        slots.flatMap(({ capability }) => {
          if (capability.cap !== "motion") return [];
          const { id } = capability;
          const tunnel = controllerTunnels.open({ folder: device.folder, board: board.part, id }, mine.send);
          const name = controllerName(device.deviceId, board.part, id);
          tunnel.passed(checkedControllers.has(name));
          controllersHere.set(name, tunnel);
          return [[id, tunnel] as const];
        }),
      );
      const carries = slots.flatMap(({ capability }) => (capability.cap === "gateway" ? [capability.max] : []))[0];
      const gateway =
        carries === undefined
          ? undefined
          : openGateway({ place: `${device.deviceId}/${board.part}`, max: carries, send: mine.send, take: onCarried, times });
      const maySay = allowance(SAYS_BURST, SAY_EVERY_MS, nowMs);
      const mayAnswer = allowance(ANSWERS_BURST, ANSWER_EVERY_MS, nowMs);
      const maySwitch = allowance(SWITCHES_BURST, SWITCH_EVERY_MS, nowMs);
      const mayArrange = allowance(ARRANGES_BURST, ARRANGE_EVERY_MS, nowMs);
      let healthAt: number | undefined;
      const refuse = (error: LinkErrorCode): void => void board.connection.send({ type: "error", error, fatal: false });
      room.boards.add(mine);
      room.isLeft = false;
      leave(device.deviceId, room);
      offer(room);
      return {
        refused: refused.map(({ id, reason }) => ({ id, reason })),
        reader: {
          message: (message) => {
            switch (message.type) {
              case "manifest": {
                const taken = pieces?.take(message) ?? "wrong";
                if (taken === "wrong") refuse("malformed");
                else if (taken !== "more") void describe(room, board.part, taken.text);
                return;
              }
              case "sensor":
                if (!senses.reading(message, halfTripMs())) refuse("malformed");
                return;
              case "reading":
                if (!senses.declared(message, halfTripMs())) refuse("unknown");
                return;
              case "event":
                // An alarm that is over must not be told after that.
                for (const gone of room.untaken) if (gone.part === board.part) gone.senses.outdone(message.id);
                if (!senses.event(message, halfTripMs())) refuse("unknown");
                return;
              case "accept":
              case "progress":
              case "result":
                if (!mine.calls.answer(message)) refuse("unknown");
                return;
              case "catalog": {
                const whole = pieces === undefined ? "wrong" : listed(message);
                if (whole === "wrong") refuse(pieces === undefined ? "unknown" : "malformed");
                if (typeof whole === "string") return;
                mine.lists.holds(whole);
                return;
              }
              case "faults": {
                const whole = pieces === undefined ? "wrong" : faulty(message);
                if (whole === "wrong") refuse(pieces === undefined ? "unknown" : "malformed");
                if (typeof whole !== "string") mine.faults.holds(whole, halfTripMs());
                return;
              }
              case "applied": {
                if (pieces === undefined) return refuse("unknown");
                const { type: _type, ...said } = message;
                changedThere(room, mine, said);
                mine.settings.holds(said);
                return;
              }
              case "say":
                if (!mine.shows("text")) refuse("unknown");
                else if (maySay()) void askOwner(room, mine, message);
                else board.connection.send({ type: "said", id: message.id, result: "failed" });
                return;
              case "answer":
                if (!mayAnswer()) return;
                if (!room.screens.answer(mine, message)) refuse("unknown");
                else if (message.answer === "done" || message.answer === "later") room.bells.settled(message.id);
                return;
              case "open":
                if (!room.screens.open(mine, message)) refuse("unknown");
                return;
              case "switch":
                if (!maySwitch()) return;
                if (!room.screens.switched(mine, message)) refuse("unknown");
                return;
              case "seen":
                if (!room.screens.pages.seen(mine, message)) refuse("unknown");
                return;
              case "arrange":
                if (!mayArrange()) room.screens.pages.missed(mine);
                else if (!room.screens.pages.arrange(mine, message)) refuse("unknown");
                return;
              case "input":
                senses.moved(message, halfTripMs());
                return;
              case "line": {
                const carried = carriedScreens.get(message.id) ?? movers.get(message.id);
                if (carried === undefined) refuse("unknown");
                else carried.line(message.text);
                return;
              }
              case "sub": {
                const wrong = gateway === undefined ? "malformed" : gateway.line(message.client, message.line);
                if (wrong !== undefined) refuse(wrong);
                return;
              }
              case "health": {
                senses.health(message, halfTripMs());
                const now = nowMs();
                if (healthAt !== undefined && now - healthAt < HEALTH_EVERY_MS) return;
                healthAt = now;
                const { type: _type, ...health } = message;
                onHealth(device.deviceId, board.part, health);
              }
            }
          },
          frame: (header, payload) => {
            const from = slots.find(({ slot }) => slot === header.slot)?.capability.cap;
            if (from === undefined || !SENDS[from]?.includes(header.channel)) refuse("malformed");
            else if (header.channel === "sound-in") room.ears.frame(mine, header, payload);
            else room.looks.frame(mine, header, payload, halfTripMs());
          },
          refused: refuse,
          closed: () => {
            gateway?.close();
            senses.close();
            if (senses.owes()) room.untaken.add({ part: board.part, senses });
            mine.calls.close();
            mine.lists.close();
            mine.faults.close();
            mine.settings.close();
            for (const carried of [...carriedScreens.values(), ...movers.values()]) carried.close();
            for (const [name, tunnel] of controllersHere) if ([...movers.values()].includes(tunnel)) controllersHere.delete(name);
            room.boards.delete(mine);
            room.ears.left(mine);
            room.screens.pages.left();
            // Nobody hears the rest.
            if (!speaks(room)) room.mouth.hush();
            // The card may have been on its screen alone.
            relight(room);
            // Where it left the switch stays with the owner; another board's may move it from there.
            room.switches.delete(mine);
            if (healthAt !== undefined && ![...room.boards].some(({ part }) => part === board.part))
              onHealth(device.deviceId, board.part, null);
            offer(room);
            leave(device.deviceId, room);
          },
        },
        welcomed: () => {
          mine.welcomed = true;
          tell(room);
          handSettings(room, mine);
          // The owner says nothing of an approval by itself: what is wanted is handed over as it answers.
          if (room.wanted.has(mine.part) && manifestKnown(room, mine) !== "approved") room.session.offersChanged();
          light(room, mine);
          room.screens.joined(mine);
          prepare(room);
        },
      };
    },
    controllers: (names) => {
      checkedControllers = new Set(names);
      for (const [name, tunnel] of controllersHere) tunnel.passed(checkedControllers.has(name));
    },
    keep: (deviceIds) => {
      for (const [deviceId, room] of [...rooms]) {
        room.isLeft = !deviceIds.includes(deviceId);
        if (!room.isLeft) continue;
        room.bells.forget();
        leave(deviceId, room);
      }
    },
    close: () => {
      closed = true;
      clearInterval(clocks);
      for (const room of rooms.values()) end(room);
      rooms.clear();
    },
  };
}

/** No endpoint there: the owner is not running, or the device was taken out. */
function awayError(error: unknown): never {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("the owner does not serve this device now", { cause: error });
  throw error;
}

/** Keeps the list that is the newer. */
const hinted = (room: Room, hints: RecognitionHints | undefined): void => {
  if (hints !== undefined && hints.revision >= (room.hints?.revision ?? 0)) room.hints = hints;
};

/** A speaker of a board, which counts the frames it is sent. */
function speakerOf({ send, sendFrame }: LinkConnection, slot: number): Speaker {
  let frames = 0;
  return {
    play: (sound, last) => {
      sendFrame({ channel: "sound-out", slot, last, tick: frames, ageMs: 0, ref: 0 }, sound);
      frames = (frames + 1) % 2 ** 32;
    },
    hush: () => void send({ type: "hush" }),
  };
}

/** Whether a board of it that was let in has a speaker. */
const speaks = ({ boards }: Pick<Room, "boards">): boolean => [...boards].some(({ welcomed, speakers }) => welcomed && speakers.length > 0);

const lineOf = (text: string | undefined, lang: Locale): readonly { readonly text: string; readonly lang: Locale }[] =>
  text === undefined ? [] : [{ text, lang }];
const timerWords = ({ language, phrases }: Pick<DeviceSettingsResult, "language" | "phrases">) => lineOf(phrases.timerDone, language)[0];

/** How loud `sound` is as it goes on: in steps of 50 ms, or as long as the most of them that are taken need. */
function trackOf(sound: Int16Array): MeasuredSpeech | undefined {
  const ms = (sound.length * 1_000) / LINK_SOUND_RATE;
  const frameMs = Math.min(200, Math.max(SPEECH_FRAME_MS, Math.ceil(ms / SPEECH_MAX_LEVELS)));
  const levels = measuredLevels(sound, LINK_SOUND_RATE, frameMs);
  return levels === "" ? undefined : { frameMs, levels };
}

/** Whether the mute switch of any of its boards is on. */
const muted = ({ switches }: Pick<Room, "switches">): boolean => [...switches.values()].includes(true);

/** What a capability sends as frames. */
const SENDS: Readonly<Partial<Record<LinkCapabilityKind, readonly LinkChannel[]>>> = {
  camera: ["still", "stream"],
  "audio.in": ["sound-in"],
};

/** What the device can do, by what its boards have between them. */
function offersOf(boards: ReadonlySet<RoomBoard>): Offered {
  const manifests = [...boards]
    .flatMap((board) => {
      const claim = manifestClaimOf(board.slots);
      return claim === undefined ? [] : [{ part: board.part, digest: claim.digest, bytes: claim.bytes }];
    })
    .sort((left, right) => (left.part < right.part ? -1 : 1));
  const kinds = [...new Set([...boards].flatMap(({ slots }) => slots.flatMap(({ capability }) => kindsOf(capability))))].sort();
  // Of two screens that show the same pages, the one with room for less says how much there is for all.
  const holds = [...boards].flatMap(({ slots }) =>
    slots.flatMap(({ capability }) => (capability.cap === "pages" ? [capability.holds] : [])),
  );
  return {
    device: {
      kinds,
      hints: has(boards, "audio.in"),
      cards: has(boards, "card"),
      home: has(boards, "home"),
      things: [...boards].some(({ slots }) => slots.some(({ capability }) => hasThings(capability))),
      ...(holds.length === 0 ? {} : { pages: Math.min(...holds) }),
      manifests,
    },
    cameras: [...boards].flatMap(camerasOf),
  };
}

/** Whether it has the pages of what the home draws and of the lights of its room. */
const hasThings = (capability: LinkCapability): boolean => capability.cap === "home" && capability.things === true;
const has = (boards: ReadonlySet<RoomBoard>, kind: LinkCapabilityKind): boolean =>
  [...boards].some(({ slots }) => slots.some(({ capability }) => capability.cap === kind));

/** What a device does not take of a board: a name another of its boards uses, a camera too many, a wake word of the board's own. */
function refusals(others: readonly RoomBoard[], slots: readonly LinkSlot[]): readonly (LinkRefused & { readonly slot: number })[] {
  const theirs: readonly LinkCapability[] = others.flatMap((other) => other.slots.map(({ capability }) => capability));
  const taken = new Set(theirs.filter(({ cap }) => NAMED.has(cap)).map(linkCapabilityName));
  let cameras = theirs.filter(({ cap }) => cap === "camera").length;
  return slots.flatMap(({ slot, capability }): (LinkRefused & { readonly slot: number })[] => {
    const id = linkCapabilityName(capability);
    // No word a board listens for by itself is good enough yet: it is pushed to talk.
    if (capability.cap === "wake") return [{ slot, id, reason: "later" }];
    // A mute switch is spoken of by no name: each board has its own.
    if (capability.cap === "input" && capability.control === "mute") return [];
    if (NAMED.has(capability.cap) && taken.has(id)) return [{ slot, id, reason: "room" }];
    if (capability.cap !== "camera") return [];
    cameras += 1;
    return cameras > DEVICE_MAX_CAMERAS ? [{ slot, id, reason: "room" }] : [];
  });
}

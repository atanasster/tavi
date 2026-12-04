import type { MeasuredSpeech } from "@tavi/contracts";

import type { DeviceTurnStages } from "./stages.js";

/**
 * When each chunk of a device turn's speech began to sound, on the owner's
 * monotonic clock: what a body moving with the voice is timed by (the speech
 * track's `ageMs`). The owner knows when it sent a chunk, and on a small
 * board synthesis takes long enough to matter, so a sidecar that can says so
 * itself (`device spoken` with `started`). One that does not is estimated:
 * the chunk was sent, then sounded `lagMs` later, the typical gap of the last
 * turns between the reply's first chunk and the first audio the sidecar
 * measured (`playbackLagOf`).
 */
export interface PlaybackClock {
  /** The chunk was sent to the device at `atMs`, saying `text`. */
  sent(taskId: string, chunkIndex: number, atMs: number, text?: string): void;
  /** The device said the chunk began to sound at `atMs` (`device spoken`'s `started`). */
  started(taskId: string, chunkIndex: number, atMs: number): void;
  /** When the chunk began (or will begin) to sound, and whether the device said so; undefined, never sent. */
  startOf(taskId: string, chunkIndex: number): { readonly atMs: number; readonly reported: boolean } | undefined;
  /** What the chunk says, when it was sent with its words. */
  textOf(taskId: string, chunkIndex: number): string | undefined;
  /** The device measured the chunk's loudness (`device spoken`'s `track`): it wins over one derived from the words. */
  measured(taskId: string, chunkIndex: number, track: MeasuredSpeech): void;
  /** The chunk's measured loudness, if the device sent it. */
  measuredOf(taskId: string, chunkIndex: number): MeasuredSpeech | undefined;
  /** The turn is over: its chunks are forgotten. */
  forget(taskId: string): void;
}

/** The gap assumed before any turn has measured one: a short sentence's synthesis on a small board. */
export const DEFAULT_PLAYBACK_LAG_MS = 400;
/** The most turns' chunks remembered at once, so a turn never forgotten cannot grow it without bound. */
const TURNS_KEPT = 8;

export function createPlaybackClock(lagMs: () => number = () => DEFAULT_PLAYBACK_LAG_MS): PlaybackClock {
  const turns = new Map<string, Map<number, { sentMs?: number; startedMs?: number; text?: string; track?: MeasuredSpeech }>>();
  const chunk = (taskId: string, chunkIndex: number) => {
    let chunks = turns.get(taskId);
    if (chunks === undefined) {
      chunks = new Map();
      turns.set(taskId, chunks);
      // The oldest turn goes first.
      while (turns.size > TURNS_KEPT) turns.delete(turns.keys().next().value as string);
    }
    let known = chunks.get(chunkIndex);
    if (known === undefined) {
      known = {};
      chunks.set(chunkIndex, known);
    }
    return known;
  };
  return {
    sent(taskId, chunkIndex, atMs, text) {
      const known = chunk(taskId, chunkIndex);
      known.sentMs ??= atMs;
      if (text !== undefined) known.text ??= text;
    },
    textOf(taskId, chunkIndex) {
      return turns.get(taskId)?.get(chunkIndex)?.text;
    },
    measured(taskId, chunkIndex, track) {
      chunk(taskId, chunkIndex).track = track;
    },
    measuredOf(taskId, chunkIndex) {
      return turns.get(taskId)?.get(chunkIndex)?.track;
    },
    started(taskId, chunkIndex, atMs) {
      chunk(taskId, chunkIndex).startedMs = atMs;
    },
    startOf(taskId, chunkIndex) {
      const known = turns.get(taskId)?.get(chunkIndex);
      if (known?.startedMs !== undefined) return { atMs: known.startedMs, reported: true };
      if (known?.sentMs !== undefined) return { atMs: known.sentMs + lagMs(), reported: false };
      return undefined;
    },
    forget(taskId) {
      turns.delete(taskId);
    },
  };
}

/**
 * The typical gap between the owner sending a turn's first chunk and the device sounding it, from the turns logged:
 * the median of `firstAudioMs` (the device's, from the utterance's end) less its `sttMs` (from that end to the final
 * transcript, which is when the owner admits the turn) and less `firstSpeechMs` (the owner's, from the admission).
 * Turns that report their recognition time are used when there are any, so the median is not a mix of the two;
 * undefined until a turn has measured one.
 */
export function playbackLagOf(turns: readonly DeviceTurnStages[]): number | undefined {
  const measured = turns.filter((turn) => turn.firstAudioMs !== undefined && turn.firstSpeechMs !== undefined);
  const withStt = measured.filter((turn) => turn.sttMs !== undefined);
  const gaps = (withStt.length > 0 ? withStt : measured)
    .map((turn) => (turn.firstAudioMs as number) - (turn.sttMs ?? 0) - (turn.firstSpeechMs as number))
    .filter((gap) => gap >= 0)
    .sort((a, b) => a - b);
  if (gaps.length === 0) return undefined;
  const middle = Math.floor(gaps.length / 2);
  return gaps.length % 2 === 1 ? (gaps[middle] as number) : Math.round(((gaps[middle - 1] as number) + (gaps[middle] as number)) / 2);
}

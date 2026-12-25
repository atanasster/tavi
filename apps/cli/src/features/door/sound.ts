/** Sound that comes a piece at a time, in memory that grows with it. */
export interface GrowingSound {
  readonly length: () => number;
  /** Adds `count` samples, each as `sampleAt` has it. */
  readonly add: (count: number, sampleAt: (index: number) => number) => void;
  /** A copy of what lies from `from` to `until`. */
  readonly part: (from: number, until: number) => Int16Array;
}

/** With room for `room` samples to begin with. */
export function growingSound(room: number): GrowingSound {
  let held = new Int16Array(room);
  let length = 0;
  return {
    length: () => length,
    add: (count, sampleAt) => {
      if (length + count > held.length) {
        const more = new Int16Array(Math.max(held.length * 2, length + count));
        more.set(held);
        held = more;
      }
      for (let index = 0; index < count; index += 1) held[length + index] = sampleAt(index);
      length += count;
    },
    part: (from, until) => held.slice(from, Math.min(until, length)),
  };
}

/** `sound` as the link carries it: 16-bit, the low byte first. */
export function linkSound(sound: Int16Array): Uint8Array {
  const bytes = new Uint8Array(sound.length * 2);
  const view = new DataView(bytes.buffer);
  for (const [at, sample] of sound.entries()) view.setInt16(at * 2, sample, true);
  return bytes;
}

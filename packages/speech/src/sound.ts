import { SPEECH_RATE } from "./frames.js";

/** Samples as a recogniser takes them. */
export function floatsOf(samples: Int16Array): Float32Array {
  return Float32Array.from(samples, (sample) => sample / 32_768);
}

/** One sample as a whole number that never wraps. */
const clamped = (sample: number): number => Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_767)));

/** A voice's samples as they are, as whole numbers. */
export function wholeSamples(samples: Float32Array): Int16Array {
  return Int16Array.from(samples, (sample) => clamped(sample));
}

/** A voice's samples at the rate boards play, by straight lines between them, as whole numbers that never wrap. */
export function resampled(samples: Float32Array, rate: number): Int16Array {
  const length = Math.ceil((samples.length * SPEECH_RATE) / rate);
  const out = new Int16Array(length);
  for (let at = 0; at < length; at += 1) {
    const from = (at * rate) / SPEECH_RATE;
    const whole = Math.floor(from);
    const before = samples[whole] ?? 0;
    // Past the last sample there is none to go toward: it stays.
    const after = samples[whole + 1] ?? before;
    const sample = before + (after - before) * (from - whole);
    out[at] = clamped(sample);
  }
  return out;
}

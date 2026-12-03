import { spawn } from "node:child_process";

/**
 * The device's microphone and speaker checks, through ALSA's `arecord` and
 * `aplay`: what the sidecar uses, without the sidecar. A recording is held in
 * memory and dropped once measured, never written to disk.
 */

/** The format both checks use: what a speech model reads (16 kHz, 16-bit, mono). */
export const SAMPLE_RATE = 16_000;

/** Runs `command` with `input` on its stdin, answering its stdout and exit code; a test passes its own. */
export type AudioRunner = (
  command: string,
  args: readonly string[],
  input?: Buffer,
) => Promise<{ readonly code: number | null; readonly stdout: Buffer; readonly stderr: string }>;

export const runAudioTool: AudioRunner = async (command, args, input) =>
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      err = `${err}${chunk.toString("utf8")}`.slice(-2_000);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout: Buffer.concat(out), stderr: err.trim() }));
    // A player that exits early closes its stdin: that is its answer, not this one's error.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/** A mono 16-bit WAV of `samples`. */
export function wavOf(samples: Int16Array, sampleRate = SAMPLE_RATE): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** A tone of `hz` for `seconds`, faded in and out so the speaker does not click. */
export function toneWav(hz = 440, seconds = 1, sampleRate = SAMPLE_RATE): Buffer {
  const count = Math.round(sampleRate * seconds);
  const fade = Math.round(sampleRate * 0.02);
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    const envelope = Math.min(1, i / fade, (count - 1 - i) / fade);
    samples[i] = Math.round(Math.sin((2 * Math.PI * hz * i) / sampleRate) * 0.3 * 32_767 * envelope);
  }
  return wavOf(samples, sampleRate);
}

/** The 16-bit samples of a PCM WAV: its `data` chunk, wherever it is. Undefined when it is not one. */
export function samplesOf(wav: Buffer): Int16Array | undefined {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") return undefined;
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("ascii", at, at + 4);
    // arecord writing to a pipe cannot go back to set the size, and leaves it at its largest.
    const size = Math.min(wav.readUInt32LE(at + 4), wav.length - at - 8);
    if (id === "data") {
      const bytes = wav.subarray(at + 8, at + 8 + size - (size % 2));
      const samples = new Int16Array(bytes.length / 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(i * 2);
      return samples;
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** How loud a recording was: its peak and RMS level in dBFS (`-Infinity` for digital silence). */
export interface Level {
  readonly peakDbfs: number;
  readonly rmsDbfs: number;
}

export function levelOf(samples: Int16Array): Level {
  let peak = 0;
  let sum = 0;
  for (const sample of samples) {
    const magnitude = Math.abs(sample) / 32_768;
    peak = Math.max(peak, magnitude);
    sum += magnitude * magnitude;
  }
  const db = (value: number): number => (value === 0 ? Number.NEGATIVE_INFINITY : Math.round(20 * Math.log10(value) * 10) / 10);
  return { peakDbfs: db(peak), rmsDbfs: db(samples.length === 0 ? 0 : Math.sqrt(sum / samples.length)) };
}

/** What a level says to a person: a working microphone in a room hears more than this. */
export const SILENT_RMS_DBFS = -60;
/** Past this the input clips: turn the capture gain down. */
export const CLIPPING_PEAK_DBFS = -0.5;

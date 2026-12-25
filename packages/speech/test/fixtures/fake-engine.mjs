// A stand-in for sherpa-onnx-node: what it "hears" is chosen by how loud the sound is, and what it "says" is a tone a
// hundred samples long for each phoneme.
const HEARD = [
  [0.95, () => process.kill(process.pid, "SIGKILL")],
  [0.85, () => new Promise(() => {})],
  [0.75, () => Promise.reject(new Error("no memory left"))],
  [0.45, () => " Добро утро. "],
  [0.05, () => "Good morning."],
];

export default {
  OfflineRecognizer: {
    createAsync: async ({ decodingMethod, modelConfig }) => {
      if (modelConfig.transducer.encoder.endsWith("broken")) throw new Error("the encoder cannot be read");
      if (modelConfig.transducer.encoder.endsWith("slow")) await new Promise((resolve) => setTimeout(resolve, 60_000));
      if (decodingMethod !== "modified_beam_search") throw new Error("not greedily");
      return {
        createStream: () => ({
          acceptWaveform({ samples }) {
            this.samples = samples;
          },
        }),
        decodeAsync: async ({ samples }) => {
          const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
          const text = await (HEARD.find(([least]) => peak >= least)?.[1] ?? (() => ""))();
          return { text: `${text}${process.env.TAVI_TEST_LENGTHS === "1" ? String(samples.length) : ""}` };
        },
      };
    },
  },
  OfflineTts: {
    createAsync: async ({ model }) => ({
      sampleRate: 32_000,
      generateAsync: async ({ generationConfig, enableExternalBuffer }) => {
        if (enableExternalBuffer !== false || model.vits.noiseScale !== 0.5) throw new Error("asked for wrongly");
        const [phonemes] = generationConfig.phonemeCodepoints;
        // What was said goes to the log, as the engine's own remarks do.
        process.stderr.write(`${String.fromCodePoint(...phonemes)}\n`);
        return { samples: new Float32Array(phonemes.length * 200).fill(0.5), sampleRate: 32_000 };
      },
    }),
  },
  Vad: class {
    #loud = false;
    acceptWaveform(samples) {
      if (samples.length !== 512) throw new Error("not a window");
      this.#loud = samples.some((sample) => Math.abs(sample) > 0.02);
    }
    isDetected() {
      return this.#loud;
    }
    isEmpty() {
      return true;
    }
    pop() {}
    reset() {
      this.#loud = false;
    }
  },
};

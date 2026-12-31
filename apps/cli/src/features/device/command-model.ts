/**
 * The command model's classifier: which device command an utterance means, or none, from hashed character 1–4-grams
 * and word 1–2-grams of the utterance, by a linear softmax with one weight file per language. It answers a class and
 * how sure it is; the caller abstains below the file's threshold and reads the command's slots itself.
 *
 * Erasable TypeScript with no imports, so the training script (`scripts/train-device-commands.ts`) runs it with no
 * build and trains with the very features the owner reads.
 */

/** What an utterance may mean; `none` is anything else, which goes to the model unchanged. */
export const COMMAND_CLASSES = [
  "none",
  "stop",
  "time",
  "date",
  "timer.set",
  "timer.cancel",
  "volume.up",
  "volume.down",
  "volume.set",
  "repeat",
  "look",
  "turn",
  "move",
  "mute",
  "unmute",
  "sensors.pause",
  "sensors.resume",
  "camera.look",
  "world.presence",
  "world.door",
  /** Of the home's lights and plugs, read with the home's names cut out (`things/names.ts`). */
  "home.on",
  "home.off",
  "home.brighter",
  "home.dimmer",
  "home.level",
  "home.color",
  "home.what",
  "home.is",
  "home.power",
  "home.undo",
] as const;
export type CommandClass = (typeof COMMAND_CLASSES)[number];

/** One language's weights, as `scripts/train-device-commands.ts` writes them. */
export interface CommandWeights {
  readonly version: 1;
  readonly locale: string;
  /** How many buckets the features are hashed into. */
  readonly dim: number;
  readonly classes: readonly string[];
  /** Per class, then per bucket (`classes.length × dim`), each weight × `scale`, rounded. */
  readonly weights: readonly number[];
  readonly bias: readonly number[];
  readonly scale: number;
  /** The least probability a class is taken at; below it the model abstains. */
  readonly threshold: number;
  /**
   * Per class, every word its training sentences use: a class is taken only for an utterance whose words are all
   * among them (or numerals), so a sentence that only shares a command's words ("stop by the shop") is not one.
   */
  readonly vocabulary: Readonly<Record<string, readonly string[]>>;
  /** The SHA-256 of the templates it was trained on, so stale weights are caught. */
  readonly templates: string;
}

/** An utterance as the model reads it: lower case, no punctuation, one space between words. */
export function commandText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/gu, "'")
    .replace(/[.,!?;:"«»„“”()…-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** FNV-1a over UTF-16 units. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** The hashed features of an utterance (`commandText`), L2-normalised: bucket → value. */
function commandFeatures(text: string, dim: number): Map<number, number> {
  const features = new Map<number, number>();
  const add = (key: string): void => {
    const bucket = hashOf(key) % dim;
    features.set(bucket, (features.get(bucket) ?? 0) + 1);
  };
  const padded = ` ${text} `;
  for (let size = 1; size <= 4; size += 1)
    for (let index = 0; index + size <= padded.length; index += 1) add(`c${String(size)}:${padded.slice(index, index + size)}`);
  const words = text.split(" ").filter((word) => word !== "");
  for (let index = 0; index < words.length; index += 1) {
    add(`w:${words[index] ?? ""}`);
    if (index + 1 < words.length) add(`b:${words[index] ?? ""} ${words[index + 1] ?? ""}`);
  }
  let norm = 0;
  for (const value of features.values()) norm += value * value;
  norm = Math.sqrt(norm);
  if (norm > 0) for (const [bucket, value] of features) features.set(bucket, value / norm);
  return features;
}

/** Each class's probability for `features` under weights stored as `weights` × `scale`. */
function probabilities(
  features: ReadonlyMap<number, number>,
  classes: number,
  weightOf: (cls: number, bucket: number) => number,
  biasOf: (cls: number) => number,
): number[] {
  const scores: number[] = [];
  for (let cls = 0; cls < classes; cls += 1) {
    let score = biasOf(cls);
    for (const [bucket, value] of features) score += weightOf(cls, bucket) * value;
    scores.push(score);
  }
  const top = Math.max(...scores);
  const exps = scores.map((score) => Math.exp(score - top));
  const total = exps.reduce((sum, value) => sum + value, 0);
  return exps.map((value) => value / total);
}

/** The likeliest class of `text` (already `commandText`) and its probability. */
function classifyCommand(weights: CommandWeights, text: string): { readonly cls: string; readonly p: number } {
  const features = commandFeatures(text, weights.dim);
  const probs = probabilities(
    features,
    weights.classes.length,
    (cls, bucket) => (weights.weights[cls * weights.dim + bucket] ?? 0) / weights.scale,
    (cls) => (weights.bias[cls] ?? 0) / weights.scale,
  );
  let best = 0;
  for (let cls = 1; cls < probs.length; cls += 1) if ((probs[cls] ?? 0) > (probs[best] ?? 0)) best = cls;
  return { cls: weights.classes[best] ?? "none", p: probs[best] ?? 0 };
}

/**
 * The command class `text` (already `commandText`) is read as: the likeliest class, when it is not `none`, its
 * probability reaches the threshold and every word of `text` is in its vocabulary; undefined otherwise (abstain).
 */
export function readCommandClass(weights: CommandWeights, text: string): { readonly cls: string; readonly p: number } | undefined {
  const read = classifyCommand(weights, text);
  if (read.cls === "none" || read.p < weights.threshold) return undefined;
  const known = weights.vocabulary[read.cls] ?? [];
  return text.split(" ").every((word) => /^\d+$/u.test(word) || known.includes(word)) ? read : undefined;
}

/** Per class, the words of its examples, sorted. */
export function vocabularyOf(examples: readonly { readonly text: string; readonly cls: string }[]): Record<string, string[]> {
  const words = new Map<string, Set<string>>();
  for (const example of examples) {
    const known = words.get(example.cls) ?? new Set<string>();
    for (const word of commandText(example.text).split(" ")) if (word !== "" && !/^\d+$/u.test(word)) known.add(word);
    words.set(example.cls, known);
  }
  return Object.fromEntries([...words].filter(([cls]) => cls !== "none").map(([cls, known]) => [cls, [...known].sort()]));
}

export interface TrainingOptions {
  readonly dim: number;
  readonly epochs: number;
  readonly rate: number;
  /** L2 penalty per step. */
  readonly l2: number;
  readonly seed: number;
  readonly scale: number;
}

/**
 * Trains the softmax on `examples` by stochastic gradient descent, in an order fixed by `seed`, so the same templates
 * always give the same weights. Returns them rounded as `CommandWeights` stores them (threshold and templates hash
 * are the caller's).
 */
export function trainCommandModel(
  examples: readonly { readonly text: string; readonly cls: string }[],
  options: TrainingOptions,
): { readonly weights: number[]; readonly bias: number[] } {
  const classes = COMMAND_CLASSES.length;
  const { dim } = options;
  const weights = new Float64Array(classes * dim);
  const bias = new Float64Array(classes);
  const rows = examples.map((example) => ({
    features: commandFeatures(commandText(example.text), dim),
    target: (COMMAND_CLASSES as readonly string[]).indexOf(example.cls),
  }));
  if (rows.some((row) => row.target < 0)) throw new Error("an example names a class the model does not have");
  let seed = options.seed;
  const random = (): number => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return seed / 2 ** 32;
  };
  const order = rows.map((_, index) => index);
  for (let epoch = 0; epoch < options.epochs; epoch += 1) {
    for (let index = order.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [order[index], order[other]] = [order[other] ?? 0, order[index] ?? 0];
    }
    const rate = options.rate / (1 + epoch * 0.1);
    for (const position of order) {
      const row = rows[position];
      if (row === undefined) continue;
      const probs = probabilities(
        row.features,
        classes,
        (cls, bucket) => weights[cls * dim + bucket] ?? 0,
        (cls) => bias[cls] ?? 0,
      );
      for (let cls = 0; cls < classes; cls += 1) {
        const gradient = (probs[cls] ?? 0) - (cls === row.target ? 1 : 0);
        bias[cls] = (bias[cls] ?? 0) - rate * gradient;
        for (const [bucket, value] of row.features) {
          const at = cls * dim + bucket;
          weights[at] = (weights[at] ?? 0) * (1 - rate * options.l2) - rate * gradient * value;
        }
      }
    }
  }
  return {
    weights: Array.from(weights, (weight) => Math.round(weight * options.scale)),
    bias: Array.from(bias, (value) => Math.round(value * options.scale)),
  };
}

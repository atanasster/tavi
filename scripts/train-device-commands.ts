import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { CommandWeights, TrainingOptions } from "../apps/cli/src/features/device/command-model.js";

/**
 * Trains the device's command model (`apps/cli/src/features/device/command-model.ts`) for each language from its
 * templates (`scripts/device-commands/<locale>.json`) and writes its weights beside the model
 * (`command-weights/<locale>.json`). The abstain threshold is chosen on the calibration half of the held-out set
 * (`evals/device-commands/heldout.<locale>.json`, its even entries): the lowest at which no entry there is read as a
 * command it does not mean. The odd half is left for the eval's gate.
 *
 *   node scripts/train-device-commands.ts [en|bg ...]
 *
 * Deterministic: the same templates give the same weights.
 */

const { COMMAND_CLASSES, commandText, readCommandClass, trainCommandModel, vocabularyOf } = (await import(
  new URL("../apps/cli/src/features/device/command-model.ts", import.meta.url).href
)) as typeof import("../apps/cli/src/features/device/command-model.js");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OPTIONS: TrainingOptions = { dim: 4096, epochs: 30, rate: 0.5, l2: 1e-4, seed: 17, scale: 1000 };
/** The most expansions one template gives: its slots' combinations, sampled in a fixed order. */
const PER_TEMPLATE = 12;
const THRESHOLDS = Array.from({ length: 70 }, (_, index) => 0.3 + index * 0.01);

interface TemplateFile {
  /**
   * Words every command may carry (a wake word, "please", "now"): in each class's vocabulary, but for the home's own
   * (`home.…`), which are read without them (`plainCommand`): "the right lamp" is not every lamp.
   */
  readonly common: readonly string[];
  readonly slots: Readonly<Record<string, readonly string[]>>;
  readonly classes: Readonly<Record<string, readonly string[]>>;
}

interface HeldOut {
  readonly text: string;
  /** The class it means, or `none` for anything that must go to the model. */
  readonly cls: string;
}

/** Every template with its `{slot}`s filled, up to `PER_TEMPLATE` combinations, in a fixed order. */
export function expandTemplates(file: TemplateFile): { readonly text: string; readonly cls: string }[] {
  const examples: { text: string; cls: string }[] = [];
  for (const [cls, templates] of Object.entries(file.classes)) {
    for (const template of templates) {
      let filled = [template];
      for (const slot of template.match(/\{[a-z]+\}/gu) ?? []) {
        const values = file.slots[slot.slice(1, -1)];
        if (values === undefined) throw new Error(`${cls}: no slot ${slot}`);
        filled = filled.flatMap((text) => values.map((value) => text.replace(slot, value)));
      }
      // A spread of the combinations, not the first few: every value of every slot shows up.
      const step = Math.max(1, Math.ceil(filled.length / PER_TEMPLATE));
      for (let index = 0; index < filled.length; index += step) {
        const text = filled[index];
        if (text !== undefined) examples.push({ text: text.replace(/\s+/gu, " ").trim(), cls });
      }
    }
  }
  return examples;
}

function train(locale: string): void {
  const templatePath = join(root, "scripts", "device-commands", `${locale}.json`);
  const source = readFileSync(templatePath, "utf8");
  const file = JSON.parse(source) as TemplateFile;
  for (const cls of Object.keys(file.classes))
    if (!(COMMAND_CLASSES as readonly string[]).includes(cls)) throw new Error(`${locale}: unknown class ${cls}`);
  const examples = expandTemplates(file);
  const trained = trainCommandModel(examples, OPTIONS);
  const draft: CommandWeights = {
    version: 1,
    locale,
    dim: OPTIONS.dim,
    classes: [...COMMAND_CLASSES],
    weights: trained.weights,
    bias: trained.bias,
    scale: OPTIONS.scale,
    threshold: 1,
    vocabulary: Object.fromEntries(
      Object.entries(vocabularyOf(examples)).map(([cls, words]) => [
        cls,
        [...new Set([...words, ...(cls.startsWith("home.") ? [] : file.common)])].sort(),
      ]),
    ),
    templates: createHash("sha256").update(source).digest("hex"),
  };
  const heldOut = JSON.parse(readFileSync(join(root, "evals", "device-commands", `heldout.${locale}.json`), "utf8")) as HeldOut[];
  const calibration = heldOut.filter((_, index) => index % 2 === 0);
  const readAt = (threshold: number) =>
    calibration.map((entry) => ({ entry, read: readCommandClass({ ...draft, threshold }, commandText(entry.text)) }));
  const wrongAt = (threshold: number) => readAt(threshold).filter(({ entry, read }) => read !== undefined && read.cls !== entry.cls).length;
  const threshold = THRESHOLDS.find((candidate) => wrongAt(candidate) === 0) ?? 1;
  const weights: CommandWeights = { ...draft, threshold: Math.round(threshold * 100) / 100 };
  const read = readAt(weights.threshold);
  const out = join(root, "apps", "cli", "src", "features", "device", "command-weights", `${locale}.json`);
  writeFileSync(out, `${JSON.stringify(weights)}\n`);
  const covered = read.filter(({ entry, read: found }) => entry.cls !== "none" && found?.cls === entry.cls).length;
  const commands = calibration.filter((entry) => entry.cls !== "none").length;
  process.stdout.write(
    `${locale}: ${String(examples.length)} examples, threshold ${String(weights.threshold)}, calibration coverage ${String(covered)}/${String(commands)}\n`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const locales = process.argv.slice(2);
  for (const locale of locales.length === 0 ? ["en", "bg"] : locales) train(locale);
}

/**
 * The kind of control that each capability of the sample manifests is (`docs/schemas/vectors/controls.json`), with the
 * rules that choose it, written by `scripts/export-schemas.mjs`: for an implementation that draws a board's readings, settings
 * and tools without Tavi's own code.
 */
import { SAMPLES } from "./sample-manifests.mjs";

const defined = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/** `described` reads a manifest as a server does. */
export function controlVectors({ CONTROL_RULES, controlOf, deviceEntries }, described) {
  return {
    rules: CONTROL_RULES,
    manifests: Object.entries(SAMPLES).map(([name, manifest]) => {
      const [entry] = deviceEntries({ id: name, name, boards: [{ board: null, description: described(manifest) }] });
      return {
        name,
        controls: entry.capabilities.map((capability) => {
          const { sort, name: called, part, type, unit, min, max, step, values, takes } = capability;
          return {
            ...defined({ sort, name: called, part, type, unit, min, max, step, values, takes: takes?.length }),
            // Null: it is no control. A tool that takes values is a model's to call.
            kind: controlOf(capability) ?? null,
          };
        }),
      };
    }),
  };
}

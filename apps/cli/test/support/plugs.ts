import type { HomeThing } from "@tavi/contracts";

/** The nth plug of a made-up home, by the id that a pretend system has it under. */
export const plugId = (n: number): string => `fake:home/${String(n)}`;
/** That plug in the kitchen, with what it `has`. */
export const plugWith = (has: HomeThing["has"], n: number, more: Partial<HomeThing> = {}): HomeThing => ({
  ...{ id: plugId(n), kind: "plug", room: "Kitchen", name: `plug ${String(n)}`, has },
  ...more,
});

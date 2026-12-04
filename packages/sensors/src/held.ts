/**
 * What the decision model held back until the person is free: one item per kind (a newer one replaces it), each
 * until its kind's longest hold. When presence or attention changes, the held items are scored again, and the first
 * one that now reacts is taken; one past its hold is dropped, never acted on late.
 */
export interface HeldItem<Item> {
  readonly kind: string;
  readonly item: Item;
  readonly untilMs: number;
}

export interface HeldItems<Item> {
  hold(kind: string, item: Item, untilMs: number): void;
  /** The first held item `ready` says may go now, taken out; expired ones dropped on the way. */
  release(nowMs: number, ready: (held: HeldItem<Item>) => boolean): HeldItem<Item> | undefined;
  readonly size: number;
}

export function createHeldItems<Item>(): HeldItems<Item> {
  const held = new Map<string, HeldItem<Item>>();
  return {
    hold(kind, item, untilMs) {
      held.set(kind, { kind, item, untilMs });
    },
    release(nowMs, ready) {
      for (const [kind, entry] of held) {
        if (nowMs >= entry.untilMs) {
          held.delete(kind);
          continue;
        }
        if (ready(entry)) {
          held.delete(kind);
          return entry;
        }
      }
      return undefined;
    },
    get size() {
      return held.size;
    },
  };
}

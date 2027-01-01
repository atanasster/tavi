import { afterEach, beforeEach, vi } from "vitest";

/**
 * Every test of the file runs on this day, its clock started anew for each; timers stay real. For a file whose fixtures
 * have dates of their own: a page leaves out the year of a date in this one, so what it says of them depends on the day it is.
 */
export function onDay(instant: string): void {
  beforeEach(() => void vi.setSystemTime(new Date(instant)));
  afterEach(() => void vi.useRealTimers());
}

const HOUR_MS = 3_600_000;

/** Lets something happen `most` times in any hour, on the monotonic clock: false for one past that, which counts for nothing. */
export function hourly(most: number): (nowMs: number) => boolean {
  const times: number[] = [];
  return (nowMs) => {
    while (times.length > 0 && nowMs - (times[0] ?? 0) >= HOUR_MS) times.shift();
    if (times.length >= most) return false;
    times.push(nowMs);
    return true;
  };
}

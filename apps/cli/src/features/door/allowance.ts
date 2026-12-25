/** So many at once and then one each `everyMs`, however fast a board sends: false for one beyond that. */
export function allowance(burst: number, everyMs: number, nowMs: () => number): () => boolean {
  let left = burst;
  let atMs = nowMs();
  return () => {
    const now = nowMs();
    left = Math.min(burst, left + (now - atMs) / everyMs);
    atMs = now;
    if (left < 1) return false;
    left -= 1;
    return true;
  };
}

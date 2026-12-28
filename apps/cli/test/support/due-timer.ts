import { waitFor } from "@tavi/test-support";

/** Lets the time to the one timer that is set pass, and has it act; answers how long that was. */
export async function nextDue(at: { now: number }, timers: Set<{ readonly ms: number; readonly act: () => void }>): Promise<number> {
  await waitFor(() => timers.size === 1);
  const [timer] = [...timers];
  if (timer === undefined) throw new Error("nothing is due");
  timers.delete(timer);
  at.now += timer.ms;
  timer.act();
  await new Promise((resolve) => setImmediate(resolve));
  return timer.ms;
}

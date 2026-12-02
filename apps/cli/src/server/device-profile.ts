/**
 * What `serve --profile device` (or `TAVI_PROFILE=device`) turns off: the
 * background work that would spend a small device's one local model while
 * nobody asked for it — each workspace's daily ideas run (`/ideas` and a
 * refresh asked for stay), the memory host's
 * timed jobs (the digest, the idle review, the vector backfill, consolidation) and generated task
 * summaries. The memory commands, heartbeats, reminders and schedules stay on.
 *
 * What the profile turns on — `--low-memory`, the compact tool profile,
 * `--local-keep-alive -1`, `--background-model-idle 30` — is resolved with the
 * memory profile (`resolveMemoryProfile`), under any flag or environment
 * variable that sets one of them.
 */
export const DEVICE_PROFILE_OFF = {
  ideasDailyRunEnabled: false,
  memoryTickEnabled: false,
  taskSummariesEnabled: false,
} as const;

/** Whether this owner runs the device profile: `--profile device`, else `TAVI_PROFILE=device`. */
export function deviceProfileOf(profile: "device" | undefined, env: NodeJS.ProcessEnv): boolean {
  return profile === "device" || env["TAVI_PROFILE"]?.trim() === "device";
}

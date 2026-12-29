/** The words of lib/*: days, times, counts and the words shared by every view, in English. */
export const common = {
  "common.clipboard.draftCopied": "The draft is on your clipboard.",
  "common.clipboard.draftNotCopied": "Could not copy the draft; select the text and copy it manually.",
  /** `{size}` is the count as written; `{count}` picks the form. */
  "common.bytes.bytes": { one: "{size} byte", other: "{size} bytes" },
  "common.bytes.kib": "{size} KiB",
  "common.bytes.mib": "{size} MiB",
  /** An archived artifact's metadata in one line: "text/plain, 120 bytes, pending". */
  "common.artifact.meta": { one: "{contentType}, {size} bytes, {state}", other: "{contentType}, {size} bytes, {state}" },
  /** Beside the label of a field that must be filled. */
  "common.required": "Required",
  "common.ipc.refused": "{command} was refused",
  "common.ipc.busy": "Tavi is busy. Try again in a moment.",
  "common.ipc.unreadable": "The owner's {command} answer could not be read. Restart the owner with this build.",
  "common.ipc.listUnreadable": "The owner's {what} could not be read. Restart `tavi serve` on this build, then retry.",
  "common.greeting.morning": "Good morning",
  "common.greeting.afternoon": "Good afternoon",
  "common.greeting.evening": "Good evening",
  "common.day.today": "today",
  "common.day.yesterday": "yesterday",
  "common.day.tomorrow": "tomorrow",
  "common.dayHeading.today": "Today",
  "common.dayHeading.yesterday": "Yesterday",
  "common.relative.dueNow": "due now",
  "common.relative.underMinute": "in under a minute",
  "common.relative.minutes": "in {minutes} min",
  "common.relative.hours": "in {hours} h",
  "common.relative.days": { one: "in {days} day", other: "in {days} days" },
  "common.duration.seconds": "{seconds} s",
  "common.duration.minutes": "{minutes} min",
  "common.duration.hours": "{hours} h",
  "common.duration.hoursMinutes": "{hours} h {minutes} min",
  "common.duration.days": "{days} d",
  "common.duration.daysHours": "{days} d {hours} h",
  /** `1.4s`, `2m 05s`, `1h 02m`: the numbers come written, padded where they are. */
  "common.elapsed.seconds": "{seconds}s",
  "common.elapsed.minutesSeconds": "{minutes}m {seconds}s",
  "common.elapsed.hoursMinutes": "{hours}h {minutes}m",
  "common.toolDuration.milliseconds": "{milliseconds}ms",
  "common.toolDuration.seconds": "{seconds}s",
  /** A list's last item joined to the rest: "a, b, c". `{rest}` is the earlier items, comma-joined. */
  "common.list.last": "{rest}, {last}",
} as const;

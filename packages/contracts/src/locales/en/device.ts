/** The `core` words a device says aloud without the model (its fast intents), in English. */
export const device = {
  /** A fast intent's spoken answer to "what time is it". */
  "intent.time": "It's {time}.",
  /** The time as said: `{hour}` and `{minute}` on the language's own clock ("3:05 PM", "15:05"). */
  "intent.clock": "{hour}:{minute} {meridiem}",
  "intent.am": "AM",
  "intent.pm": "PM",
  /** The date as said: "Wednesday, December 2". Names from `date.*`. */
  "intent.spokenDate": "{weekday}, {month} {day}",
  /** A fast intent's spoken answer to "what's the date". */
  "intent.date": "Today is {date}.",
  /** A timer was set; `{duration}` is `intent.duration.*`, joined. */
  "intent.timerSet": "Timer set for {duration}.",
  "intent.timerCancelled": "Timer cancelled.",
  "intent.noTimer": "There's no timer running.",
  /** Said when a timer runs out. */
  "intent.timerDone": "Your timer is done.",
  "intent.volumeUp": "Louder.",
  "intent.volumeDown": "Quieter.",
  /** "Repeat that" before anything was said. */
  "intent.nothingToRepeat": "I haven't said anything yet.",
  "intent.duration.hours": { one: "{count} hour", other: "{count} hours" },
  "intent.duration.minutes": { one: "{count} minute", other: "{count} minutes" },
  "intent.duration.seconds": { one: "{count} second", other: "{count} seconds" },
  /** Two parts of a duration: "1 hour and 30 minutes". */
  "intent.duration.and": "{first} and {second}",
} as const;

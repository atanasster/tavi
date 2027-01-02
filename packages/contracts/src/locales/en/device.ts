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
  /** A reminder set by speaking to the device, said there when it is due. */
  "notice.reminder": "Reminder: {text}",
  "notice.reminderLate": "You had a reminder at {time}: {text}",
  /** What a card on a small screen says a call would do (`device.card`): at most 80 characters, and a note of 30. */
  "card.reminder": "Remind me: {text}",
  "card.reminderChange": "Change the reminder: {text}",
  "card.reminders": { one: "{count} reminder", other: "{count} reminders" },
  "card.rename": "Change “{from}” to “{to}”",
  "card.reminderSnooze": "Remind me again: {text}",
  "card.reminderCancel": "Cancel the reminder: {text}",
  "card.reminderCancelMany": { one: "Cancel {count} reminder: {names}", other: "Cancel {count} reminders: {names}" },
  "card.todo": "Add “{text}” to your to-dos",
  "card.todoOn": "Add “{text}” to {list}",
  "card.todoDone": "Tick off: {text}",
  "card.todoReopen": "Put back on the list: {text}",
  "card.todoChange": "Change the to-do: {text}",
  "card.todoRemove": "Delete the to-do: {text}",
  "card.todoRemoveMany": { one: "Delete {count} to-do: {names}", other: "Delete {count} to-dos: {names}" },
  "card.today": "Today, {time}",
  "card.tomorrow": "Tomorrow, {time}",
  "card.in": { one: "In {count} minute", other: "In {count} minutes" },
  "card.daily": "Every day, {time}",
  "card.days": "{time} {days}",
  "card.noUndo": "Can't be undone",
  "card.afterWeb": "After a web search",
  /** What the device says as such a card comes. `{what}` is the card's own words. */
  "card.say.ask": "{what}. Shall I?",
  "card.say.careful": "{what}. That can't be undone. Are you sure?",
  "card.say.app": "That needs your OK in the Tavi app.",
  "intent.volumeUp": "Louder.",
  "intent.volumeDown": "Quieter.",
  /** What is said of the pages on a screen, as one is removed or kept up (`page-words.ts`). */
  "page.removed": "{page} was removed.",
  "page.back": "{page} is back.",
  "page.stays": "{page} stays on the screen.",
  "page.clock": "The clock comes back when nobody is here.",
  "page.noneIsUp": "This page always stays. Only pages you asked for can be removed or kept up.",
  "page.noRoom": "There is no room for {page}. Remove another page first.",
  "page.called": "This page is called {page} now.",
  "page.noName": "Only a page you asked for can have a name.",
  "page.new": "What you ask for next gets a page of its own.",
  "page.noNew": "All six pages are full. Remove one first.",
  /** What comes next of the weather, on a small screen: `line` and `brief` of a page (`device-pages.ts`), 64 and 24 characters at most. */
  "weather.rain": "Rain",
  "weather.lightRain": "Light rain",
  "weather.snow": "Snow",
  "weather.sleet": "Sleet",
  "weather.storm": "Storm",
  "weather.fog": "Fog",
  "weather.wind": "Strong wind",
  "weather.goesOn": "{what} for the next 24 hours",
  "weather.until": "{what} until {until}",
  "weather.from": "{what} from {from}",
  "weather.at": "{what} at {from}",
  "weather.fromUntil": "{what} from {from} until {until}",
  "weather.whatTomorrow": "{what} tomorrow",
  "weather.dryToday": "No rain today",
  "weather.dryTonight": "No rain tonight",
  "weather.noMoreRain": "No more rain today",
  "weather.noMoreSnow": "No more snow today",
  "weather.dryUntil": "No rain until {day}",
  "weather.noSnowUntil": "No snow until {day}",
  "weather.dryWeek": "No rain this week",
  "weather.noMoreThisWeek": "No more rain this week",
  "weather.tomorrow": "tomorrow",
  /** What a command read with no model says as the device does it (`commands.ts`). */
  "command.volumeSet": "Volume {level}.",
  "command.alreadyListening": "My microphone is already on.",
  "command.sensorsPaused": "Sensors paused.",
  "command.sensorsResumed": "Sensors on.",
  /** What "is anyone there?" and "is the door open?" are answered with, from the world state. */
  "command.world.someone": "Someone is here.",
  "command.world.several": "More than one person is here.",
  "command.world.open": "A door or window is open.",
  "command.world.openSeveral": "Doors or windows are open.",
  "command.world.closed": "The doors and windows I can check are closed.",
  /** What a plain sentence about the home's lights and plugs is answered with, and no model asked (`things/quick.ts`). */
  "home.said.done": "Done: {names}.",
  "home.said.doneMany": { one: "Done: {count} light or plug.", other: "Done: {count} lights and plugs." },
  "home.said.did.on": "Switched on {names}.",
  "home.said.did.onMany": { one: "Switched on {count} light or plug.", other: "Switched on {count} lights and plugs." },
  "home.said.did.off": "Switched off {names}.",
  "home.said.did.offMany": { one: "Switched off {count} light or plug.", other: "Switched off {count} lights and plugs." },
  "home.said.did.to": "Set {names} to {to}.",
  "home.said.did.toMany": { one: "Set {count} light or plug to {to}.", other: "Set {count} lights and plugs to {to}." },
  "home.said.noAnswer": "No answer from {names}.",
  "home.said.noAnswerMany": "No answer from {count} of them.",
  "home.said.failed": "That did not work.",
  "home.said.stays": "Left on: {names}.",
  "home.said.on": "On: {names}.",
  "home.said.onMore": "On: {names}, and {count} more.",
  "home.said.noneOn": "Nothing is on.",
  "home.said.isOn": "{names} is on.",
  "home.said.isOff": "{names} is off.",
  "home.said.power": "{watts} watts now.",
  "home.said.powerOf": "{names}: {watts} watts now.",
  "command.look.left": "Looking left.",
  "command.look.right": "Looking right.",
  "command.look.up": "Looking up.",
  "command.look.down": "Looking down.",
  "command.look.ahead": "Looking ahead.",
  "command.look.me": "Looking at you.",
  "command.turn.left": "Turning left.",
  "command.turn.right": "Turning right.",
  "command.move.forward": "Moving forward.",
  "command.move.back": "Moving back.",
  /** How a spoken move ended, when not as asked: said on its own once the controller says so. */
  "command.ended.blocked": "Something is in my way.",
  "command.ended.limit": "That's as far as I can go.",
  "command.ended.failed": "I couldn't finish that move.",
  /** Said, or shown, in a room before something there moves that nobody there asked for. */
  "motion.soon": "Careful, please. I am about to move.",
  /** Said once when the motion controller reports a fault (motion protocol 3). */
  "motion.fault.stall": "Something is holding my head.",
  "motion.fault.overheat": "My motors are too hot to move.",
  "motion.fault.undervoltage": "My battery is too low to move.",
  /** "Repeat that" before anything was said. */
  "intent.nothingToRepeat": "I haven't said anything yet.",
  "intent.duration.hours": { one: "{count} hour", other: "{count} hours" },
  "intent.duration.minutes": { one: "{count} minute", other: "{count} minutes" },
  "intent.duration.seconds": { one: "{count} second", other: "{count} seconds" },
  /** Two parts of a duration: "1 hour and 30 minutes". */
  "intent.duration.and": "{first} and {second}",
  /** Said as the device's sidecar starts, before the owner answers. */
  "phrase.startingUp": "Starting up.",
  /** Said when the device reaches its owner again after a restart. */
  "phrase.back": "I'm back.",
  /** Said when an action needs the device's confirm button: a spoken yes does not approve it. */
  "phrase.confirmOnDevice": "Press the button on the device to confirm.",
  "phrase.muted": "Microphone off.",
  "phrase.unmuted": "I'm listening.",
  /** A turn failed, for a reason other than the model. */
  "phrase.turnFailed": "Sorry, something went wrong.",
  /** A turn failed because no model could answer. */
  "phrase.modelUnavailable": "Sorry, I can't think right now.",
  /** Nothing was made of what was heard. */
  "phrase.didNotCatch": "Sorry, I didn't catch that.",
  /** A turn has said nothing for a while after its filler. */
  "phrase.stillWorking": "Still working on it.",
  /** Fillers (`voice-fillers.ts`): said while a tool runs, before anything else of the turn. Short: a long one invites interruption. */
  "filler.lookingItUp": "Let me look that up.",
  "filler.checking": "Let me check.",
  "filler.onIt": "On it.",
  /** Said while the camera takes a picture (`camera.look`). */
  "filler.looking": "Let me look.",
  "filler.oneMoment": "One moment.",
  "filler.letMeSee": "Let me see.",
  "filler.justASecond": "Just a second.",
  /** What a sensor event's turn in Home starts with, before the workspace's instruction for it (`sensor.on*`). */
  "sensor.person.appeared": "(The device's sensors noticed someone arrive.)",
  "sensor.person.left": "(The device's sensors noticed someone leave.)",
  "sensor.gesture.wave": "(Someone waved at the device's camera.)",
  "sensor.motion.tap": "(Someone tapped the device.)",
  /** Added to a sensor's turn when more than one person is there. */
  "sensor.crowd": "(More than one person is here: ask for nothing personal and say nothing personal.)",
  /** What the device says, with a chime and no turn, when an alarm or the doorbell is heard. */
  "sensor.say.safety.smoke": "The smoke alarm is going off.",
  "sensor.say.safety.co": "The carbon monoxide alarm is going off.",
  "sensor.say.safety.water": "A water leak sensor went off.",
  "sensor.say.doorbell": "Someone is at the door.",
  /** A sector the owner learned to ignore speech from, proposed as a memory: `{sector}` as `130..160`. */
  "voice.learned.title": "Ignore speech from {sector}",
  "voice.learned.body": {
    one: "Requests from {sector} around the device were dismissed {count} time in 30 days. Approve to have the device ignore speech from there, as voice.ignoreDirections does.",
    other:
      "Requests from {sector} around the device were dismissed {count} times in 30 days. Approve to have the device ignore speech from there, as voice.ignoreDirections does.",
  },
  /** A display preference the person asked the device for, proposed as a memory. */
  "display.learned.text.title": "Text on the screens at {px} px or larger",
  "display.learned.text.body":
    "You asked for {change} text on the device's screens. Approve to have each screen draw its text at {px} px, or at its nearest size above, or its largest.",
  "display.learned.text.larger": "larger",
  "display.learned.text.smaller": "smaller",
  "display.learned.night.title": "Screens at most {pct}% bright at night",
  "display.learned.night.body":
    "You asked for {change} screens at night. Approve to have the device's screens keep at most {pct}% of their light at night; errors, approvals and a lost connection are still shown.",
  "display.learned.night.dimmer": "dimmer",
  "display.learned.night.brighter": "brighter",
  /** Added to a display preference's card when the conversation it was asked in had read outside text. */
  "display.learned.followsRead": "This follows text the device read.",
} as const;

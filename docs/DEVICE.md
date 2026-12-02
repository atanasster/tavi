# Tavi as a Device

Tavi can run as a standalone device: a small board that runs the owner and its own local model, which a person talks to rather than types to. Setting up the board itself (`tavi serve --profile device`, the voice tool profile and the voice prompt) is covered in [LOW-MEMORY.md](LOW-MEMORY.md#the-device-profile). This page covers what a spoken device adds on top of that.

## Fast intents

A few things a person says to a device are common, and simple enough that waiting for a small model to answer them would be the slowest part of the reply. Tavi matches these before a spoken turn is admitted and answers them at once, with no model call (`apps/cli/src/features/device/intents.ts`):

| Intent | English | Bulgarian | What the device does |
| --- | --- | --- | --- |
| Stop | "stop", "cancel", "never mind", "be quiet", "enough" | „стоп“, „спри“, „откажи“, „тихо“, „стига“ | Cancels the running turn, flushes queued speech and stops any motion, without the model, the scheduler or an approval. Says nothing. |
| Time | "what time is it", "what's the time" | „колко е часът“, „колко часа е“ | Says the time where the person lives ("It's 3:05 PM." / „Часът е 15:05.“). |
| Date | "what's the date", "what day is it" | „коя дата сме“, „какъв ден сме“ | Says the weekday and date. |
| Set a timer | "set a timer for 5 minutes", "timer for twenty seconds", "set a timer for half an hour" | „пусни таймер за 10 минути“, „нагласи таймер за пет минути“, „пусни таймер за половин час“ | Starts a timer of up to a day and says how long it is for. A longer one is a reminder, which the model sets. |
| Cancel the timer | "cancel the timer", "stop the timer" | „спри таймера“, „откажи таймера“ | Cancels it. |
| Volume | "louder", "volume up"; "quieter", "turn it down" | „по-силно“, „усили“; „по-тихо“, „намали звука“ | Steps the speaker's volume. |
| Repeat | "say that again", "repeat that", "what did you say" | „кажи пак“, „повтори“, „какво каза“ | Says the last reply again. |

A match is a whole utterance: a wake word before it ("Tavi, …" / „Тави, …“), "please" or „моля“ around it, and punctuation are allowed, nothing else. A longer sentence that only starts like one ("stop the music in the kitchen", "what time is it in Tokyo") is not a match and goes to the model as usual. Each language has its own phrases: the device matches in the language Tavi speaks ([LANGUAGES.md](LANGUAGES.md#fast-intents-on-a-device)).

An answered intent is saved in the chat's history as a turn of its own, marked `purpose: "intent"`, so the chat shows what was asked and answered. A "stop" is a control, not an exchange, and is not saved. The model's own history holds only the turns it answered, so it does not read the intent turns, and memory's idle review leaves them out. A bare word ("time", „датата“) is not an intent: it may be the answer to a question the device just asked.

The device channel that admits spoken turns, and with it the timer and the volume control, arrives with the voice loop; until then the intents are the matcher and its answers.

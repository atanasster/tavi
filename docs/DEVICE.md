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

## Speaking a reply

A reply is spoken while the model is still writing it. The device cuts the streamed text into chunks and sends each to the speech engine as soon as it closes (`@tavi/plugin-device/speech`, `SpeechChunker`):

- A chunk closes at the end of a sentence (`.`, `!`, `?` or `…`, then any closing quote or bracket, then a space), at the end of a line, or at a comma or semicolon once it is 60 characters long, so a long sentence does not keep the voice waiting.
- A cut is never made inside a number (`1,234.50`), a URL, inline code or a link, nor after an abbreviation ("e.g.", "Dr.", „лв.“, „т.е.“) or an initial ("J.").
- What a voice cannot say is left out: a fenced code block is dropped whole (indented under a list item too), markdown markers go, a link is read as its text and a URL as its site's name, and a table is read row by row, cell by cell.
- Numbers are written out in the language Tavi speaks, English or Bulgarian, each read in its own format (`1,234.5` in English, `1 234,5` in Bulgarian):
  - times ("15:05" is „петнадесет и пет“, "24:00" "midnight"), dates ("2026-12-02" is "December second, two thousand twenty-six" / „втори декември две хиляди двадесет и шеста година“), versions and addresses (`1.2.3` is "one dot two dot three");
  - money with its cents ("$1.50" is "one dollar and fifty cents", „един долар и петдесет цента“) and a scale before the currency ("$2.5 billion" is "two point five billion dollars");
  - units ("21 °C", "15%", "50 km/h", „5 лв.“) and English ordinals ("22nd");
  - a fraction's digits one by one ("3.14" is "three point one four"; in Bulgarian up to two digits are read as a number, „три цяло и двадесет и пет“).
- In Bulgarian, „и“ comes before the last part („хиляда сто и двадесет“), and the number agrees with what it counts: „един час“, „два долара“, „две евро“, „двадесет и един градус“. A run of more than nine digits, such as a phone number, is read digit by digit, and a number run into a letter ("5G") is left as it is. In another language the numbers are left for its speech engine to read.

The voice prompt (`tavi system-prompt set --preset voice`) already asks the model for plain spoken sentences; the chunker is what keeps a reply that ignores it from being read out as symbols.

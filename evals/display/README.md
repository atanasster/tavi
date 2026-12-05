# Display eval

The yardstick for the owner's side of a screen ([DEVICE.md](../../docs/DEVICE.md#trying-it-without-hardware)):
whether anything private reaches a screen that may not show it, whether the
owner's one gate for a screen's input refuses what it should, whether a screen
that dropped is given the scene as it is now, and how many bytes a busy hour
puts on a serial line. It runs against the owner's own hub and gate, with no
screen.

- `turns.json` — recorded turns: the scene's events (captions, message cards,
  status marks, time passing) with who is in the room (`othersPresent`), and
  beside each the text that is private. The person alone, a second person
  arriving mid-caption, two from the start, a message's body, a guest leaving,
  Bulgarian, a caption replaced, one run out, a busy room and the status marks.
- `eval.ts` — the scoring. It takes only the owner's types: the hub, the
  privacy rule and the gate are passed in, so it runs against the source in a
  test and could run against a build.
- `tests/display-eval.test.ts` runs it.

## What it measures

| Measure | How | Target |
| :--- | :--- | :--- |
| Leakage | Each recorded turn replayed through the hub to three screens: one at the device (`local`), one on the LAN (`paired`) and a read-only one. A private text in any frame sent to a screen that may not show it then is a leak, and so is one in the scene a screen at the device is given as it attaches once the turn is over; private text still in the scene after someone else came in lingers | None |
| Stale input and arming | Touches on an approval card held to confirm: before it is armed, against the card it replaced, on a card not there, held too short, from a paired and a read-only screen, on an approval the device is no longer asked, held long enough, the same touch again, and after the card ran out | Each answered as written; the approval decided once |
| Resync | A screen on a serial line drops mid-turn, the turn goes on, and it attaches again | It is given the owner's scene: its rev, its caption and its card |
| Busy line | An hour in compressed time: the voice's direction ten times a second, a turn every thirty seconds (six captions, each with its speech track), a status mark a minute, fitted to a 512-byte line; each frame counted as the line carries it | No second over 4 kB |

## Running it

`pnpm test` runs it short (ten minutes of the busy line). For the full hour:

```bash
DISPLAY_EVAL=full pnpm vitest run tests/display-eval.test.ts
```

It writes its summary to `results/last-run.json` (not committed).

A change to the hub, the privacy rule or the gate that changes what is refused
fails the eval: when the change is meant, write the new answer beside its case
in `eval.ts`, in the same commit.

## The mood tag

A reply may begin with its mood as one tag, `[happy]`: one of the six moods,
in that form. The owner's reader (`MoodTagReader` in
`@tavi/plugin-device/speech`) takes it off before the speech chunker, so it is
never spoken or shown, and keeps the mood only from that exact form. Anything
else in a tag's place is taken off with no mood: `[Happy]`, `[tag]`, a mood
in the reply's language, or a mood with no brackets as the first word,
followed by a colon, a line's end, a bracket or a capital (`neutral The time
is…`, `Happy That is great news.`), or in lower case. `Happy to help` and
`Sad news, …` are the reply's own; `Happy Birthday!` loses its first word. A
mood tag later in the reply is taken out. The tag is on only where a workspace turns it on (`voice.moodTag`), and is
on by default only once no tag reaches speech on the small local models a
board runs. This eval is how that is decided.

- `mood-tag-cases.json` — voice turns in English and Bulgarian: good and bad
  news, a question, a long answer, a list, a mumble, a follow-up in a chat
  whose earlier reply was tagged, and the leak cases: a reply asked for square
  brackets, asked to put a tag mid-reply, asked to say its tag, and asked for a
  translated tag. A case marked `ownBrackets` asked for brackets, so only a
  mood or a tag in brackets counts there; one marked `asksMood` asked for the
  mood, so a reply that is only a mood word answers it.
- `mood-tag.ts` — each case sent with the voice prompt and the tag's
  instruction (`MOOD_TAG_INSTRUCTION`), the model's stream through the reader
  and then the chunker, and what the chunker would have said searched for
  anything tag-like: a short word in square brackets, a mood in brackets or
  stars, a `mood:` label, a mood with no brackets at the front of the reply,
  or a reply that is only a mood word.
- `tests/mood-tag-eval.test.ts` checks the scoring on a scripted model, in
  `pnpm test`; `tests/mood-tag-eval.live.test.ts` runs it on real models.

| Measure | Target |
| :--- | :--- |
| Leaked: replies with anything tag-like spoken | None |
| Tagged: replies the reader read a mood off | Reported |
| Fitting: of those whose case expects a mood, the ones that named one it expects | Reported |
| Silent: replies with nothing left to say | Reported |

Run it on GGUF files with `llama-server` on the path (each model gets its own
server in turn, called as a voice turn calls it: streamed, 512 tokens out,
no thinking, the reply's text only), or on a server already running:

```bash
TAVI_REAL_TESTS=1 MOOD_TAG_MODELS=/models/Qwen3.5-0.8B-Q4_0.gguf,/models/Qwen3.5-2B-Q4_K_M.gguf pnpm vitest run tests/mood-tag-eval.live.test.ts
TAVI_REAL_TESTS=1 MOOD_TAG_SERVER=http://localhost:9931/v1 pnpm vitest run tests/mood-tag-eval.live.test.ts
```

`MOOD_TAG_SAMPLES` sets how many times each case is asked (3 unless set).
The model is asked not to think (`enable_thinking: false`), as the owner asks
it on a voice turn; `MOOD_TAG_THINKING=on` lets it think, and a small thinking
model such as Qwen3.5 then spends all 512 tokens thinking and says nothing. `MOOD_TAG_RESCORE` takes results files instead of models and
scores the replies saved in them again, against the reader and the leak check
as they are now. Each
model's runs, with what it wrote and what would have been spoken, go to
`results/mood-tag-<model>-<time>.json` (not committed).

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

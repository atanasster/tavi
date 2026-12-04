# Motion eval

The yardstick for the motion owner ([DEVICE.md](../../docs/DEVICE.md#moving)):
the cues the embodiment arbiter gives for recorded turns, how soon a stop
reaches a controller, whether the motion link survives a line full of garbage
and reboots, and what an hour of cues costs in memory. It runs against the
simulated controller (`tavi device simulate-controller`); the same numbers on
a real board come from `tavi device check-controller`
([DEVICE.md](../../docs/DEVICE.md#writing-a-controllers-firmware)).

- `turns.json` — recorded turns: each a list of the events the owner saw
  (wake, partials, the utterance, the reply's chunks and speech tracks, stops,
  quiet hours, the board's levels) with the cues written beside them, and
  `hold` and `free` where expressive motion is held and let go. Ordinary, follow-up, spoken stop, barge-in,
  failed, quiet hours, a late chunk, a pickup, muted, a board with only a
  head, and asleep.
- `eval.ts` — the scoring. It takes only the owner's types: the arbiter, the
  link and the simulator it measures are passed in, so it runs against the
  source in a test and could run against a build.
- `tests/motion-eval.test.ts` runs it.

## What it measures

| Measure | How | Target |
| :--- | :--- | :--- |
| Cues | Every recorded turn replayed through the arbiter gives the cues, holds and frees written beside it | All match |
| Stop | A goal is started and aborted, the event loop kept busy (2 ms of work every 10 ms); from the owner's write to the controller's answer | Under 5 ms p95 |
| Fuzz | Garbage, half frames and oversized lines from a seeded generator, both ways: into what the owner reads (through a proxy, between the controller's own frames) and at the controller; then a storm of controller reboots, with goals sent throughout | Every goal settles by its deadline; the link recovers |
| Memory | An hour of cues in compressed time (the voice's direction ten times a second, a turn every thirty seconds) through the hub and the link to a version 3 head; the heap measured after a collection, after a warm-up minute and at the end | Under 2 MB added |

## Running it

`pnpm test` runs it short, with bounds loose enough for a shared, loaded CI
machine. For the full length (an hour of cues, a hundred stops, five thousand
garbage lines and a hundred reboots), held to the targets above:

```bash
MOTION_EVAL=full pnpm vitest run tests/motion-eval.test.ts
```

It writes its summary to `results/last-run.json` (not committed).

A change to the arbiter that changes a cue fails the replay: when the change is
meant, write the new cue beside the turn in `turns.json`, in the same commit.

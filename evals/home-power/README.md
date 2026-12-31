# Home power eval

The yardstick for what the heartbeat is told of the home's power
([HEARTBEAT.md](../../docs/HEARTBEAT.md#what-the-home-draws)): homes whose
things draw as a file says, played on a stepped clock through the rules
(`powerNoticed` of `@tavi/sensors`), with no owner, no plug and no model call.

- `homes.json` — the homes. Five are six weeks or so in which nothing is
  wrong: an ordinary household, one with a sensor that says when somebody is
  in, one whose clocks are set back, one that goes away for a week and one with
  a plug that cannot be reached for two days. In the others something goes
  wrong, one for each rule at the least, with what is to be said of it and by
  when.
- `eval.ts` — plays them and scores them, tested in
  `tests/home-power-eval.test.ts`.

A thing `draws` in one or more ways: `always`, in a `cycle` as a thermostat
has it, or as a person `used` it, from about a time on for about so many
hours. How much earlier, longer or more is drawn from a seed, so the same
file and seed are always the same weeks. `happens` puts something else in the
place of that for a time.

## What it measures

- **Found:** what was to be said and was, once, within the time that the home
  gives it, with how many hours after it began. Target: all.
- **False words:** whatever else would have been told, or told again once it
  was thought to be over. Target: none.

These weeks are made up, with fewer things and steadier habits than a real
home has: that nothing false is said here does not yet show that nothing false
is said there.

## Running it

```bash
pnpm --filter @tavi/contracts --filter @tavi/sensors run build
node evals/home-power/eval.ts                        # homes.json, with three seeds
node evals/home-power/eval.ts /path/to/homes.json 5  # another file of homes, with five
node evals/home-power/eval.ts /path/to/homes.json 5 heater-left-on  # and only some of them
```

It prints the summary and each home's score as JSON (ids and numbers only), and
exits 0 when the targets hold.

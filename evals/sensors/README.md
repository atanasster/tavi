# Sensor eval

The yardstick for the sensor decision model ([DEVICE.md](../../docs/DEVICE.md),
`sensor.decide`): days of sensor observations, each marked with whether the
person wanted the device to act on it, replayed through the owner's ingress,
world state, hard rules and decision model (`@tavi/sensors`) with no device and
no model call.

- `traces.json` — the days. These are written by hand from the situations the
  model must get right until real recorded use replaces them (plan step 14):
  each event has its time on the day's monotonic clock (`atMs`), its hour on
  the wall clock (`localHour`), its kind, source, confidence and data, and
  `wanted` for the ones that answer something.
- `eval.ts` — the replay and its scoring, tested in `tests/sensors-eval.test.ts`.

## What it measures

- **False interrupts a day:** reactions to observations nobody wanted. Target:
  under one on the recorded days.
- **Missed-wanted rate:** wanted observations neither acted on nor held until
  the person is free. Target: none.
- **Guardrail violations:** a reaction in quiet hours to anything but an alarm,
  or while muted. Must be 0; `packages/sensors/test/decide.test.ts` also holds
  it as a property over random feature vectors.
- **p99 decision time:** the rules and the model together. Budget: under a
  millisecond.
- **Load:** 1,000 observations a second for a minute from ever new sources,
  with the ingress's and the world state's holdings bounded.

## Running it

```bash
pnpm --filter @tavi/sensors run build
node evals/sensors/eval.ts
```

It prints the summary and the load run as JSON, and exits 0 when the targets
hold. `sensor.decide` ships as `shadow`; it becomes `on` by default once this
eval passes on recorded real use.

## On the stored log

With `sensor.learn on`, the owner runs the same scoring on its own decision
log before it uses anything it learned (`replayDecisions` in
`packages/sensors/src/learn.ts`): each logged decision is replayed through the
model from the features it logged, a turn or effect the person stopped within
10 seconds counts as unwanted and one they let stand as wanted, and the new
weights are used only when they break no guardrail and get no more of the
log wrong (false interrupts and missed wanted ones together) than the weights
in use.

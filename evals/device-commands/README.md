# Device command eval

The yardstick for the device's command model ([DEVICE.md](../../docs/DEVICE.md#commands-without-the-model)):
utterances written apart from the model's training templates
(`scripts/device-commands/<locale>.json`), each with the class it means, or
`none`, and for a command the command itself, slots included.

- `heldout.en.json`, `heldout.bg.json` — the utterances: commands said in ways
  the templates do not, recogniser mishearings ("look lift"), and near-misses
  that must go to the model ("stop by the bakery on the way home", "turn left at
  the lights", "look up the news"). An entry with a class but no `expect` is
  one only abstaining gets right.
- `eval.ts` — the scoring, run by `tests/device-commands-eval.test.ts` against
  the owner's own matchers: a fast intent first, then the command model.

## The gate

The even entries chose the abstain threshold when the model was trained
(`node scripts/train-device-commands.ts`); the odd ones are its test half. The
gate is **no wrong command**: no utterance read as a command it does not mean,
or with the wrong slots. English is held to it on both halves, and its coverage
(commands read right, out of command utterances) to at least 80%. The
Bulgarian set is checked for wrong commands on its test half, but holds no
coverage bar until a native speaker has reviewed it.

A template change makes the shipped weights stale, which the test says: train
again and commit the weights with the templates.

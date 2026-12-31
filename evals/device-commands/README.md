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

- `home.en.json`, `home.bg.json` — what people say of a home's lights and plugs,
  in groups that mean the same, each with the call it is; the last group means
  none, and has more sentences than all others: other times, exceptions, "don't",
  things the home does not have, questions that only sound alike. `home.json` is
  the made-up home they are said in, from its living room. The owner cuts a
  home's names out of a sentence before the model reads it (`<room>`, `<thing>`),
  so that no home has to be trained for.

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

A home's sentences are held to the same on all of them, in both languages, and to
95% coverage. Each command among them is tried again with words around it that
change it ("don't", "in ten minutes", "except the floor lamp"), none of which may
do anything. Bulgarian is read here and not acted on (`HOME_COMMANDS_IN`) until
somebody who speaks it has read `home.bg.json`.

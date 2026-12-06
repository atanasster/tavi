# The device contracts as JSON Schema

These files describe what crosses the lines between the owner and the things a device is made of: its sidecar, its motion controller and its screen. They are for a sidecar, firmware or renderer written in another language, which cannot use Tavi's Zod schemas. They are generated; do not edit them by hand.

| File | What it describes |
| --- | --- |
| `device.schema.json` | What a sidecar sends on `device.sock` (`DevicePayload`, the `device` command's payload), what the owner answers each action with (`x-tavi-answers` maps an action to its answer's schema), the events the owner sends a device (`DeviceEvent`), and the discovery file (`DeviceDiscovery`). |
| `device-wire.schema.json` | The frames on `device.sock`: `Hello`, `Ready`, `Request`, `Response` and `EventFrame`, and the `TextRef` an error's `i18n` carries. |
| `motion.schema.json` | The frames on a motion controller's line, each way (`OwnerMotionFrame`, `ControllerMotionFrame`), and the limits and envelope a controller names (`MotionLimits`, `MotionEnvelope`). |
| `display.schema.json` | The frames a screen is sent, what it says it can show, and what a person did on it. |
| `embodiment.schema.json` | A cue, where to attend, and the speech track a mouth and a head move with. |
| `sensors.schema.json` | An observation's `data` on the wire, and each sensor kind's own data (`x-tavi-kinds`). |
| `packs.schema.json` | `packs.json` in a release folder. |

Each file is JSON Schema draft 2020-12; each contract is under `$defs`. A schema describes what may be sent (the input side), so a field with a default may be left out.

## Rules a schema cannot say

Some checks are code, not shape: a card takes the approval slot only when it is an approval, camera ids are unique, a string is at most so many UTF-8 bytes. JSON Schema cannot express them, so each is written beside the node it constrains as `x-tavi-rules`, a list of `{ rule, text }`: `rule` is a stable id, `text` what it requires. A validator that ignores unknown keywords passes them over; an implementation should check them itself.

Two families also give a bound JSON Schema can check: a UTF-8 byte limit (`utf8-bytes`) gives `maxLength` equal to the byte limit, a correct upper bound in characters, and a key limit (`max-keys`, `text-ref.params`) gives `maxProperties`.

## Accept and reject vectors

`vectors/<contract>.json` holds cases for each schema file: a value, the definition it is checked against, whether Tavi takes it (`valid`), and for a case a rule decides, that rule. Run an implementation's own validator over them:

- A case with no `rule` gets the stated result from the schema alone.
- A case with a `rule` passes the schema alone, unless it is marked `bounded`: it breaks a `maxLength` or `maxProperties` the rule gives, and the schema refuses it too, even where Tavi drops the value rather than refuse it. An implementation that checks the rule itself gets the stated result.

Every rule has a case Tavi refuses, except the two whose value Tavi drops rather than refuses (an error's `i18n`), which have a case that shows it.

## Answers are open, payloads are closed

What a device sends is strict (`additionalProperties: false`): the owner refuses a field it does not know. What the owner answers is open: a later owner may add a field, and a sidecar should ignore one it does not know.

## Making them again

The files come from `@tavi/contracts` (`schema-rules.ts`, which also holds the rules):

```bash
pnpm --filter @tavi/contracts run build && node scripts/export-schemas.mjs
```

The vectors come from the table in `packages/contracts/test/fixtures/schema-vectors.mjs`. `tests/schemas.test.ts` fails when a file is not what the contracts give now, when a refinement has no rule, when a file is not valid draft 2020-12 under ajv, when Zod does not give a case's stated result, when ajv disagrees with a case no rule decides, and when a rule has no case.

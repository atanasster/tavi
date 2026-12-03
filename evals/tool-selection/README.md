# Tool-selection eval

An offline, deterministic check of how well Tavi's lexical tool rankers find
the right tool for an everyday request. `cases.json` holds the requests, each
with the tools that serve it; `selection.ts` scores them; `baseline.json` is
the last committed score.

The test (`apps/cli/test/tools/tool-selection-eval.test.ts`) builds the real
tool registry, ranks every case with `discoverTools` (what `tools.search`
returns) and `shortlistTools` (the router's lexical fallback), and fails when
recall falls below the baseline, or when a case the baseline found in the top
five is missed. The shortlist is scored as an attended chat builds it: its
deferred families left out until `tools.search` finds them, and with the
tools every list holds, so a case one of them serves counts as served. A change that raises recall updates the baseline in
the same commit:

```bash
TAVI_UPDATE_TOOL_SELECTION_BASELINE=1 pnpm --filter @tavi/cli exec vitest run test/tools/tool-selection-eval.test.ts
```

It measures ranking only, not whether a model then calls the tool well: that
takes a model in the loop.

## The voice profile

`voice-cases.json` holds 40 spoken requests, 20 in English and 20 in
Bulgarian, each served by a tool of the voice core (`tools.voiceCore`'s
default: `reminders.spoken`, `reminders.list`, `reminders.cancel`,
`memory.search`), the only tools a voice chat is offered. The same test ranks
them with `discoverTools` among the core alone and holds them to
`voice-baseline.json` (`SELECTION_PROFILES` in `selection.ts` names each
profile's files); the baseline update above rewrites both. A voice chat has no
shortlist, since its whole core is offered, so its shortlist recall is 1.

The lexical ranker reads the tools' English descriptions, so a Bulgarian
request finds none of them and its recall is the model's alone: that is what
the baseline records, and why a candidate model for a device is chosen by its
tool calls in both languages, not by this ranking.

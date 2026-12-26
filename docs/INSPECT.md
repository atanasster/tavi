# Watching the owner: `tavi inspect`

`tavi inspect` shows what the running owner is doing, as ids and numbers:
- each run as it opens;
- what each model call was given and what it cost;
- the memory a turn used and the memory it proposed;
- a turn's label changing;
- heartbeat ticks and routine runs;
- on a device, its sensor decisions, its spoken turns' timings and its load.

It is for the person who runs Tavi, and for tests and tools that check what Tavi did without reading its database.

```bash
tavi inspect                          # follow every event until Ctrl-C
tavi inspect --task <task-id>         # one task's events, and those tied to no task
tavi inspect --kinds model.call,memory.used --format json
tavi inspect snapshot                 # what can be read now, without having watched
```

The protocol is in [IPC.md](IPC.md#the-inspector-feed-from-an-attached-client), each field is described [below](#each-field), and the schema is [schemas/inspect.schema.json](schemas/inspect.schema.json).

## What it never shows

The feed carries no words a person or a model wrote:
- no instructions, prompt or reply;
- no memory's title, snippet or body, and no preference's value;
- no mailbox text;
- no tool's input or output.

To read a record, look it up by its id with `tavi memory get <id>`. A record you have forgotten then answers "not found".

The few free-text fields are scrubbed of anything that looks like a key or a token and cut to 256 bytes:
- a model's name;
- a call's operation;
- why recall was reduced;
- a heartbeat's wake reason and outcome;
- a device line's words.

The feed lists by id only the memory your own memory page shows. A chat's scratch memory, and a record only another person sees, count in the event's `hidden` and are never named.

It is local. The feed is a subscription on the owner's own socket, `ipc.sock` (`0600` in a `0700` folder), and nothing in it opens a network connection. The device socket and the `tavi ui` bridge refuse it, so the web canvas and the device cannot open it. `tavi remote connect` forwards the owner's socket over SSH with your own token, so you can also watch from your other computer.

Nothing is built while nobody watches. Each place that would emit an event asks first whether a watch wants that kind.

## The events

| Event | What it says |
| :--- | :--- |
| `task.seen` | A run opened: its task, parent, workspace, conversation and how it was admitted |
| `turn.context` | What a model call was given: per section (instructions, the device in a device's own chat, skills, preferences, profile, evidence, mailbox, tools, history), its tokens, how many items and whether it was cut; the records and preferences by id; the tools offered |
| `model.call` | A call's ledger row as it starts and settles: connection, model, purpose, state, timings, token usage, estimated cost, whether the model is local |
| `memory.used` | The records a turn's call answered with, by id and revision |
| `memory.proposed` | A proposal filed: its ids and kind, who proposed it, where it came from (`tool`, `capture`, `idle-review`, `consolidation`, `device`) and its integrity |
| `label.changed` | A turn's label, when it differs from the last one sent: what `tavi tasks label` answers, less each source's title |
| `heartbeat.tick` | A heartbeat check was recorded: when, why it woke and how it ended |
| `routine.run` | A routine's run changed state |
| `sensor.decision` | The line the device's `decisions.jsonl` got |
| `stage.timing` | The line the device's `stages.jsonl` got |
| `device.state` | The board's load changed: its QoS level and reasons, and the sensors' totals (sources, received, started, held back), never a source's name |

The feed does not copy a task's own events: its tool calls and results, its replies and approvals stay on the task's stream. A tool that follows a run subscribes to that stream itself, with the task id `task.seen` gives (`subscribe` on the socket, [IPC.md](IPC.md#following-a-task-from-an-attached-client)).

Each watch holds at most 256 events its terminal has not read. A slow reader loses the oldest, and the next event says how many were dropped.

## The snapshot

`tavi inspect snapshot` answers what can be read without having watched:
- each live task's id and label;
- each plugin's state;
- the newest model-call rows of those tasks, or of the task you name;
- the newest turn contexts the feed sent;
- the last heartbeat tick;
- on a device, its load.

A model call's context is stored nowhere else: the owner keeps the newest 20 the feed sent while some watch was open, until it restarts. A record forgotten since is named in them no more: it counts in `hidden`. A turn that ran while nobody watched has none; watch while it runs to see it.

## Each field

A frame on a watch carries one event:

| Field | What it is |
| :--- | :--- |
| `type` | Always `inspect` |
| `subscriptionId` | The watch it belongs to |
| `seq` | The watch's frame count, from 0 |
| `at` | When the owner made the event |
| `dropped` | How many events were dropped just before this one, because the reader fell behind |
| `event` | The event, below. Each has a `kind`, its name |

An id is a record's id. An `at`, `startedAt` or `finishedAt` is an ISO 8601 time. A `workspaceId` names the workspace the event belongs to.

### `task.seen`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `taskId`, `runId` | The run and its task |
| `parentTaskId` | The task that started it, if a task did |
| `admissionKind` | How the run opened: `start`, `reply`, `approval`, `deadline` or `cancel` |
| `threadId` | The conversation it belongs to, if it has one |

### `turn.context`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `taskId`, `runId`, `attemptId` | The run, and its model attempt |
| `step` | Which model call of the turn, from 1 |
| `tokenEstimate`, `budgetTokens` | The context's estimated tokens, and the budget it was built to |
| `sections[].name` | The section: `instructions`, `device` (in a device's own chat, what the model is told the device is), `skills`, `recommendedSkills`, `preferences`, `profile`, `evidence`, `mailbox`, `tools` or `history`. A later release may add a section under the same feed version: pass over a name you do not know |
| `sections[].tokens`, `sections[].count` | Its tokens and how many items it held |
| `sections[].truncated`, `sections[].omitted` | Whether it was cut, and how many items were left out |
| `evidence[].recordId`, `evidence[].revisionId` | A memory record the call was given, and which revision |
| `evidence[].kind` | The record's kind |
| `evidence[].conflict`, `evidence[].superseded` | Whether it conflicts with another record, and whether a newer one replaces it |
| `preferences[].key`, `preferences[].revisionId` | A preference the call was given, never its value, and the record it came from (none for the run's own) |
| `preferences[].source` | Where it was set: `run` for the run's own, else the scope that won |
| `preferences[].conflict` | Whether two settings of it disagree |
| `tools[].id`, `tools[].tokens` | A tool offered, and what its description took |
| `tools[].deferred` | Whether it was offered by name only, to be loaded when used |
| `history.messages`, `history.tokens` | The conversation the call was given |
| `history.compacted` | Whether older messages were summarised |
| `hidden` | Records and preferences counted but not listed (see above) |
| `memoryUnavailable` | Memory could not be read for this call |
| `reducedReason` | Why recall was reduced, if it was (scrubbed text) |

### `model.call`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `taskId`, `runId`, `attemptId` | The run that made it, if a task's run did |
| `callId` | The ledger row |
| `connectionId` | The connection it went through |
| `model` | The model's name (scrubbed text) |
| `purpose`, `operation` | What it was for, and the operation that asked (scrubbed text) |
| `step` | Which model call of the turn, from 1 |
| `state` | `started`, then `completed`, `failed`, `aborted` or `uncertain` |
| `startedAt`, `finishedAt`, `durationMs` | When it ran and for how long |
| `usage.inputTokens`, `usage.outputTokens`, `usage.cachedInputTokens`, `usage.reasoningTokens` | The tokens the provider counted |
| `estimatedUsd`, `priceRevision` | What it cost by Tavi's price table, and that table's revision |
| `systemHash`, `toolsHash` | Hashes of the instructions and tools sent, to tell calls apart without their text |
| `local` | Whether the model runs on this machine |

### `memory.used`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `taskId`, `admissionId` | The turn |
| `records[].recordId`, `records[].revisionId` | A record the call answered with |
| `preferences` | How many preferences applied (`turn.context` names them) |
| `hidden` | Records counted but not listed |

### `memory.proposed`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `recordId`, `revisionId` | The proposal |
| `memoryKind` | The record's kind |
| `author` | `operator` or `model` |
| `origin` | `tool`, `capture`, `idle-review`, `consolidation` or `device` (a sector the device learned to ignore speech from) |
| `integrity` | How far its content is trusted |
| `originTaskId` | The task it came from, if one |

### `label.changed`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `taskId` | The task |
| `label.integrity`, `label.confidentiality` | How far the turn's content is trusted, and who may see it |
| `label.sources`, `label.principals` | The kinds of source it read, and whose content it holds |
| `label.refs[].source`, `label.refs[].ref`, `label.refs[].host`, `label.refs[].at` | Each source read: its kind, its id, the host Tavi parsed and when. Never its title |
| `label.truncated` | Set when detail was dropped to fit |

### `heartbeat.tick`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `at` | The check |
| `wakeReason`, `outcome` | Why it woke and how it ended (scrubbed text) |

### `routine.run`

| Field | What it is |
| :--- | :--- |
| `workspaceId`, `routineId`, `runId` | The routine and its run |
| `state`, `at` | The state it moved to, and when |

### `sensor.decision`

| Field | What it is |
| :--- | :--- |
| `line` | The line `decisions.jsonl` got: up to 64 keys of numbers, booleans and short scrubbed words |

### `stage.timing`

| Field | What it is |
| :--- | :--- |
| `line` | The line `stages.jsonl` got, in the same form |

### `device.state`

| Field | What it is |
| :--- | :--- |
| `qos.level` | `normal`, `conserve` or `minimal` |
| `qos.reasons` | Why: `throttled`, `memory`, or none |
| `world` | The sensors' totals, in the same form as a line |

### The snapshot's fields

| Field | What it is |
| :--- | :--- |
| `v` | The feed's version |
| `tasks[].taskId`, `tasks[].workspaceId`, `tasks[].status` | A live task, or the one asked for |
| `tasks[].label` | Its label as `label.changed` gives it, or `null` |
| `plugins[].pluginId`, `plugins[].state` | Each plugin's state |
| `modelCalls` | The newest `model.call` events of those tasks |
| `contexts` | The newest `turn.context` events the feed sent |
| `heartbeat` | The last `heartbeat.tick` |
| `device` | On a device, its `device.state` |

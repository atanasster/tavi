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

The protocol is in [IPC.md](IPC.md#the-inspector-feed-from-an-attached-client), and each event's fields are in [schemas/inspect.schema.json](schemas/inspect.schema.json).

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
| `turn.context` | What a model call was given: per section (instructions, skills, preferences, profile, evidence, mailbox, tools, history), its tokens, how many items and whether it was cut; the records and preferences by id; the tools offered |
| `model.call` | A call's ledger row as it starts and settles: connection, model, purpose, state, timings, token usage, estimated cost, whether the model is local |
| `memory.used` | The records a turn's call answered with, by id and revision |
| `memory.proposed` | A proposal filed: its ids and kind, who proposed it, where it came from (`tool`, `capture`, `idle-review`, `consolidation`) and its integrity |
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

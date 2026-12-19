# Give Tavi a camera

Let a spoken device see: answer "what do you see?" by looking through its camera, greet whoever comes in, and go quiet when you flip its mute switch. What it sees stays with you: a picture is shown only to a model on a local connection and never saved. Try it all on your computer with a picture file standing in for the camera. About ten minutes.

> **Uses:** a local vision model (a `--local-only` connection) · the vision model for your machine (`tavi setup vision`) · the camera tool (`camera.look`, offered while the camera is watched) · sensor instructions (`sensor.onArrive`, `sensor.onLeave`, `sensor.onWave`) · the simulated camera (`tavi device simulate what.wav --out speech --camera table.jpg`)
> **Before you start:** [Talk to Tavi on a small device](talk-on-a-small-device.md), with `tavi serve --profile device` running; llama.cpp's `llama-server`, which serves a vision model, as in [Run on a local model](local-models.md)

## 1. Use a model that sees

The camera's pictures are shown only to a model on a local connection: one at 127.0.0.1 or `localhost`, or one you marked `--local-only` (keep that for a server on your own network). A model anywhere else is told the picture was not shown. To pick one for your machine, run `tavi setup vision`. It reads how much memory the machine has and names a small vision model under a permissive licence for it: Qwen3.5 2B on a 4 GB board, or for the tier you name with `--tier`. It prints the commands that download the model and its projector, check both against their pinned SHA-256, start `llama-server` on port 9941, and connect it as a connection of its own, `vision`, bound to the `vision` role (`tavi models add vision --base-url http://127.0.0.1:9941/v1 --model <model> --local-only` and `tavi models set-role vision --connection vision --model <model>`). On a 2 or 4 GB board, which runs one model, it also makes that model the default (`tavi models set-default --connection vision --model <model>`), because the camera's pictures go to Home's own model; on a larger machine your chat model and default stay as they are, and the `vision` role only describes the photos sent to a chat whose model reads none, so Home's model must still read images itself to look through a camera. It downloads and starts nothing itself, and says its choice is provisional until it has been measured on a board of that size. Any vision model you serve works the same way. Here it is Gemma 3 4B, your own choice under Gemma's own terms rather than a permissive licence, so `tavi setup vision` would not name it. Start it with its projector, which is what reads images: `llama-server -m gemma-3-4b-it-Q4_K_M.gguf --mmproj mmproj-gemma-3-4b-it-f16.gguf --alias gemma3-4b --port 8088 --jinja`. Add it as a connection and make it the default: `tavi models add local --base-url http://127.0.0.1:8088/v1 --model gemma3-4b --local-only` and `tavi models set-default --connection local --model gemma3-4b`. Home keeps a model of its own once it has one: if `tavi doctor`'s Vision line still names the old model, change Home's with `/model local gemma3-4b` in Home (`tavi chat --attach <home-task-id>`), which `set-default` does not touch. If you already have a connection named `local` from [Run on a local model](local-models.md), give this one another name, as `models add` replaces a connection of the same name. Tavi knows Gemma 3 4B reads images, as it knows Qwen-VL, LLaVA and other vision models by their names; a model it does not know as one is told the picture was not shown. Then measure what a picture costs your board to read: `tavi models bench local --vision` (or `tavi setup vision --connection local`) sends the model a test picture at three sizes and keeps the timings, and from then on the camera asks for the largest picture the model reads within four seconds (`camera.glanceBudgetMs`). `tavi doctor` shows the size on its Vision line.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/01-use-a-model-that-sees-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/01-use-a-model-that-sees.svg" alt="tavi models add local: a connection to 127.0.0.1 with localOnly true">
</picture>

## 2. Ask what it sees

A spoken turn is offered only a few tools, and `camera.look` joins them while the device watches its camera; a workspace that lists its own (`tools.voiceCore`) adds it there. Make a WAV of the question, as in the device guide (`what.wav`, with "What do you see" in `what.txt`), and run `tavi device simulate what.wav --out speech --camera table.jpg`. The simulated device has a camera that answers each look with `table.jpg`, any JPEG or PNG of up to 512 KiB. Home looks, and the device says what the model saw. With your local vision model, Home takes the picture as soon as you finish asking, before the model is asked, so the model reads your question and the picture in one go; if the camera takes a moment, the device says "Let me look." The output counts the pictures the camera took, with each one's size and the zone asked for. Ask for "a closer look" and Home asks for a larger picture, unless the board is busy; ask about "the left side" and it asks for that zone. Add `--camera-age 3000` and the picture is too old to be shown: Home says the camera was slow.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/02-ask-what-it-sees-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/02-ask-what-it-sees.svg" alt="tavi device simulate --camera table.jpg: What do you see heard, a turn that completed, and the camera took 1 picture">
</picture>

## 3. Greet whoever comes in

The device's camera also notices when someone arrives, leaves or waves, and says only that. Nothing happens until you say what Home should be asked: `tavi config set sensor.onArrive "Greet whoever came in, in one short sentence."`. Try it with `tavi device simulate sensor:person.appeared sensor:person.appeared --out speech`: the first arrival starts a turn and the device greets them. The second, a moment later, starts nothing and is shown as `debounced`, so someone pacing in a doorway is greeted once a minute at most. Past six turns in an hour an arrival is shown as `rate-limited` and starts nothing either. Restarting the owner resets both counts: they are kept in its memory only. In quiet hours (outside the heartbeat's active hours, else 22:00 to 08:00) an arrival is shown as `quiet-hours` and starts nothing; set your own with `tavi config set sensor.quietHours 23:00-07:00`, or `off`. `sensor.onLeave` and `sensor.onWave` work the same way.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/03-greet-whoever-comes-in-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/03-greet-whoever-comes-in.svg" alt="tavi device simulate sensor:person.appeared twice: the first a turn that completed, the second started nothing (debounced)">
</picture>

## 4. Turn the camera off

The device's mute switch turns off its microphone and its camera together. Try it with `tavi device simulate sensor:mute.on sensor:person.appeared sensor:mute.off --out speech`. While the switch is on, an arrival starts nothing and a look is refused. On a board, the sidecar also stops listening and says "Microphone off." and, when you flip it back, "I'm listening.", so a muted device never seems broken. The simulated device shows only what Tavi does: it still sends what you give it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/04-turn-the-camera-off-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-camera/04-turn-the-camera-off.svg" alt="tavi device simulate sensor:mute.on: noted, muted; an arrival that started nothing (muted); then noted, listening">
</picture>

## What Tavi will and won't do

The camera takes a picture only when Home calls `camera.look` and the mute switch is off. The picture is kept in the owner's memory for ten minutes at most, never written to its database or a file, and shown only to a model on a local connection. Home's history keeps only that it looked and what it said. Arrivals, departures and waves reach Tavi as those words alone, never as a picture, a face or a name. An event never talks over a person or a reply that is still going. The counts that keep it from repeating itself are kept in memory, so a restart forgets them. The device's sidecar (`tavi-device`), which holds the camera on a real board, is not shipped with Tavi yet: until it is, the simulated device stands in for it.

## Related

- [Talk to Tavi on a small device](talk-on-a-small-device.md)
- [Run on a local model](local-models.md)
- Reference: [DEVICE.md](../../DEVICE.md#what-the-device-sees), [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings), [PRIVACY.md](../../PRIVACY.md#a-spoken-device)

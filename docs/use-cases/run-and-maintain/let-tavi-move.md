# Let Tavi move

Give a spoken device motors: it turns, drives and points its camera when you ask, through a small controller board that keeps every motor within its limits. Each move waits for a press of the device's button, and saying "stop" stops everything at once. Try it on your computer with a simulated controller first. About ten minutes.

> **Uses:** the simulated controller (`tavi device simulate-controller --listen motion.sock`) · the reflexes (`tavi config set motion.reflexes faceVoice,stopOnPickup,expressive`) · the controller flag (`tavi serve --profile device --motion-controller motion.sock`) · the motion tools (`motion.look_at`, `motion.turn`, `motion.move`, `motion.stop`) · a permission rule (`tavi permissions add --tool motion.look_at --decision allow`)
> **Before you start:** [Talk to Tavi on a small device](talk-on-a-small-device.md), whose WAV files and simulated device this guide uses

## 1. Ask it to turn

On a board, the motors are run by a microcontroller (an ESP32 or an RP2040 on USB) that Tavi talks to over a serial line. To try it without one, start a simulated controller in a second terminal: `tavi device simulate-controller --listen ~/voice/motion.sock`. It says its limits (pan ±90°, tilt ±30°, turn ±180°, move ±100 cm), then each goal it is given and how it ended, until you stop it with Ctrl-C. It speaks protocol version 3, so it also prints what Tavi is doing (`cue thinking -, acknowledge g1` as you finish speaking: its head shows no mood, so it is not sent one) and moves its head a little on its own; start it with `--protocol 2` to stand in for an older board that moves only when asked. Like the real one, it stops every motor when Tavi has been silent for its deadman, 300 ms (a real board names its own, at most half a second when it has wheels). Restart Tavi with the controller: `tavi serve --profile device --motion-controller ~/voice/motion.sock`. Offer a spoken turn the motion tools: `tavi config set tools.voiceCore reminders.spoken,reminders.list,reminders.cancel,memory.search,motion.look_at,motion.turn,motion.move,motion.stop`. Make a WAV of "Turn to your left" (`turn.wav`, with its words in `turn.txt`) and run `tavi device simulate turn.wav --out speech --approve button`. Home asks to turn, the device asks for its button, the simulated button is pressed, and the controller's terminal says `turn -90°: done`.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-move/01-ask-it-to-turn-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-move/01-ask-it-to-turn.svg" alt="tavi device simulate turn.wav --approve button: Turn to your left heard, a turn that completed, and motion.turn approved by the button">
</picture>

## 2. Check that a spoken yes moves nothing

Run it again with `--approve voice`: `tavi device simulate turn.wav --out speech --approve voice`. A spoken "yes" never approves a move, because anyone in the room, or a radio, can say it. The device asks for its button instead, nobody presses it, and the move is declined. The controller is given nothing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-move/02-check-that-a-spoken-yes-moves-nothing-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-move/02-check-that-a-spoken-yes-moves-nothing.svg" alt="tavi device simulate turn.wav --approve voice: motion.turn declined by voice">
</picture>

## 3. Drive it into something

A controller stops a move when something is in the way, and says so. In the controller's terminal, stop it with Ctrl-C and start it again with `tavi device simulate-controller --listen ~/voice/motion.sock --block-after-cm 20`, so a move longer than 20 cm is blocked halfway. Make `forward.wav` ("Drive forward half a metre") and run `tavi device simulate forward.wav --out speech --approve button`. Tavi connects to the new controller on its own, the move ends `blocked`, and the device says it could not get there.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-move/03-drive-it-into-something-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-move/03-drive-it-into-something.svg" alt="tavi device simulate forward.wav --approve button: Drive forward half a metre heard, motion.move approved by the button, and a reply that something was in the way">
</picture>

## 4. Let it look around without asking

Pointing the camera is harmless enough to allow: `tavi permissions add --tool motion.look_at --decision allow --note "Look around without asking"`. Make `up.wav` ("Look up at the ceiling") and run `tavi device simulate up.wav --out speech`: the device looks up with no button. A short command such as "look left" or "look 60 degrees to the right" no longer waits for the model either: the device reads it itself, looks, and says "Looking left." Turning and driving still wait for the button, and `tavi permissions rm <rule-id>` takes the rule away again ([Review what Tavi is allowed to do](saved-permissions.md)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-move/04-let-it-look-around-without-asking-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-move/04-let-it-look-around-without-asking.svg" alt="tavi device simulate up.wav: Look up at the ceiling heard, a turn that completed with no approval asked">
</picture>

## What Tavi will and won't do

Tavi never drives a motor itself: it asks the controller for a goal (look at, turn, move) and is told how it ended, done, blocked by something in the way, held at a limit, or stopped. Every move waits for the device's button or the web UI unless you add a rule for it, and a spoken "yes" never approves one. Saying "stop", or talking over the device while it moves, stops the motors at once with no model, tool or approval in the way; `motion.stop` itself never needs approval. Lifting the device stops it too: the controller stops its motors on its own (`stopOnPickup`, on by default) and Tavi ends the turn that was moving it; try it with `tavi device simulate-controller --listen ~/voice/motion.sock --pickup-after 3000`. **A version 3 head moves on its own.** With a controller that speaks protocol version 3 and declares an envelope, the head now moves a little without being asked: it nods as you finish speaking, glances away while Tavi thinks, looks toward your voice, and sways a little with Tavi's own as it speaks, from the moment each piece begins to sound (guessed from the words, syllable by syllable, unless the device measures it). This is the `expressive` reflex, on by default: head only (never the wheels), inside the smaller of the controller's envelope and Tavi's own (±20° pan, ±10° tilt, 30° a second), and never after a "stop" or talking over it until the next turn starts, while the device is lifted, in quiet hours, asleep or when the board is under load; muted, it does not look toward a voice. It never comes from what the model writes. Turn it off with `tavi config set motion.reflexes stopOnPickup`; an older controller moves exactly as before. A light ring or a head the device's own software drives follows the same cues and holds (`tavi device simulate up.wav --out speech --cues` prints them in the transcript). To see the sway, watch the controller's terminal as Tavi answers: each piece it says arrives as a `speech` line, and `--measured-track` sends the loudness of the audio made for each piece in place of the guess. With `tavi config set motion.reflexes faceVoice,stopOnPickup,expressive` the controller also turns the head fully toward whoever speaks, by itself and never while the device is muted. The controller stops on its own when Tavi goes silent for its deadman (at most half a second on a board with wheels), and its emergency stop button cuts the motors' power in hardware. The controller's firmware is not shipped with Tavi: [DEVICE.md](../../DEVICE.md#writing-a-controllers-firmware) specifies what it must do, and `tavi device check-controller /dev/ttyACM0` checks a board against it, printing how fast it stops and how long its deadman really is.

## Related

- [Talk to Tavi on a small device](talk-on-a-small-device.md)
- [Give Tavi a camera](give-tavi-a-camera.md)
- [Put small devices around your home](put-small-devices-around-your-home.md), for a head or an arm that a small board carries
- [Review what Tavi is allowed to do](saved-permissions.md)
- Reference: [DEVICE.md](../../DEVICE.md#moving), [SECURITY-MODEL.md](../../SECURITY-MODEL.md#credentials), [CLI.md](../../CLI.md#tavi-device)

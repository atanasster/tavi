# Give Tavi a screen

Give a spoken device a screen: a face that listens, thinks and speaks with it, the words it hears and says, and a card you tap to approve what it asked for. Try it on your computer with a simulated screen first. About ten minutes.

> **Uses:** the simulated screen (`tavi device simulate hello.wav --out speech --display panel`) · a rule that asks (`tavi permissions add --tool 'reminders.*' --decision ask`) · approving on the screen (`--approve tap`, `--approve stale-tap`) · a touch to wake it (`touch:wake`) · the screen's unit (`tavi service unit --display`) · the screen's check (`tavi device check-display /dev/ttyACM0`)
> **Before you start:** [Talk to Tavi on a small device](talk-on-a-small-device.md), whose WAV files and simulated device this guide uses

## 1. Watch a turn on the screen

With Tavi running as a device (`tavi serve --profile device`), make a WAV of "Say hello in one short sentence" (`hello.wav`, with its words in `hello.txt`) and run `tavi device simulate hello.wav --out speech --display panel`. Beside the simulated device, a simulated touch panel attaches on a connection of its own, as the board's screen would, and is sent everything the owner shows on it. Open `speech/transcript.txt`: each frame it was sent is a `[screen]` line, so the turn reads as the screen showed it. It starts idle, turns to listening as you speak, shows your words as they were heard (`[screen] person: "Say hello in one short sentence"`), thinks, and shows Tavi's words as each piece starts to sound. The `[face]` lines are the sixteen numbers the face heads for at each change: its eyes open wider as it listens and look up and away as it thinks.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/01-watch-a-turn-on-the-screen-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/01-watch-a-turn-on-the-screen.svg" alt="tavi device simulate hello.wav --display panel: Say hello in one short sentence heard, a turn that completed, and what was said">
</picture>

## 2. Approve with a tap

A spoken reminder is set without asking, so first have Tavi ask for it: `tavi permissions add --tool 'reminders.*' --decision ask --note "Ask on the screen"`. Make `plants.wav` ("Remind me to water the plants in ten minutes") and run `tavi device simulate plants.wav --out speech --display panel --approve tap`. Home asks to create the reminder, and the screen shows an approval card with its title and nothing of what the call would send. The simulated finger waits until the card is armed (a card cannot be tapped in its first 300 ms, so a tap meant for what was there before does not land on it), taps it, and the owner takes the tap as the confirm button: the output says the reminder was approved by a touch on the screen. A call that cannot be undone, or that moves the device, is confirmed by holding the card for 800 ms; `--approve hold` holds it. When you are done, `tavi permissions rm <rule-id>` takes the rule away again ([Review what Tavi is allowed to do](saved-permissions.md)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/02-approve-with-a-tap-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/02-approve-with-a-tap.svg" alt="tavi device simulate plants.wav --approve tap: Remind me to water the plants in ten minutes heard, and the reminder approved by a touch on the screen">
</picture>

## 3. See a late tap refused

Make `windows.wav` ("Remind me to close the windows in half an hour") and run it with `--approve stale-tap`: `tavi device simulate windows.wav --out speech --display panel --approve stale-tap`. This time the finger taps the card as the screen showed it before it last changed. Each touch names the version of the screen it was made on, and the owner refuses one made on a card that has gone or changed since, so a tap meant for one question never answers another. The output lists the refused touch (`refused (stale)`), then the hold that answers the card as it is now.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/03-see-a-late-tap-refused-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/03-see-a-late-tap-refused.svg" alt="tavi device simulate windows.wav --approve stale-tap: a touch on a card that had changed refused, then the reminder approved by a hold on the screen">
</picture>

## 4. Wake it with a touch

A tap on the screen wakes the device as its wake word does. Run `tavi device simulate touch:wake hello.wav --out speech --display panel`: `touch:wake` taps the screen before you speak, the owner tells the device to listen, and the turn goes on as before. `touch:stop` stops whatever the device is doing, as saying "stop" does.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/04-wake-it-with-a-touch-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/04-wake-it-with-a-touch.svg" alt="tavi device simulate touch:wake hello.wav: a touch the owner took, then Say hello in one short sentence heard and answered">
</picture>

## 5. Try a smaller screen

Not every screen is a touch panel. `--display round` is a round one; `--display mono` is a display of two lines of sixteen characters with no Cyrillic, which is sent no face and the captions cut at a word to fit, in Latin letters; and `--display eink` is an e-ink frame that does not animate, so it is sent no attention and no voice. Run `tavi device simulate hello.wav --out speech --display mono` and read `speech/transcript.txt` again: the same turn, as a small screen shows it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/05-try-a-smaller-screen-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/give-tavi-a-screen/05-try-a-smaller-screen.svg" alt="tavi device simulate hello.wav --display mono: Say hello in one short sentence heard, a turn that completed, and what was said">
</picture>

## What Tavi will and won't do

The screen draws what the owner decides it may show, and nothing is hidden on the screen itself. Your own words and a message's body go only to a screen at the device, and only while the device sees no one else in the room; when someone comes in, they are taken off the screen. Tavi's mood on the face comes from what happened, never from what the model writes: sad for a while after a turn failed, happy as a long one ends, surprised when it is picked up, relaxed in quiet hours. A screen at the device may wake it, stop it, and answer an approval the device was asked, exactly as the confirm button does, recorded as a touch; a card made from a tool's output or a message never takes the approval slot. Listening and thinking are never covered by a card, and a screen that hears nothing from the owner for three seconds shows that it lost it rather than a face that looks alive. On a board, the screen runs as a user of its own with the panel and the touch screen and nothing else: no microphone, no camera, no network. `tavi service unit --display` renders its unit and the udev rules for its devices, and `tavi doctor` says whether the panel and the touch screen are there and open to it. The renderer is not shipped with Tavi: [DEVICE.md](../../DEVICE.md#writing-a-display) specifies what a screen must do, and `tavi device check-display /dev/ttyACM0` checks one against it, asking you to tap or hold its cards and reading what comes back.

## Related

- [Talk to Tavi on a small device](talk-on-a-small-device.md)
- [Let Tavi move](let-tavi-move.md)
- [Give Tavi a camera](give-tavi-a-camera.md)
- Reference: [DEVICE.md](../../DEVICE.md#a-screen), [CLI.md](../../CLI.md#tavi-device)

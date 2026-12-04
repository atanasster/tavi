# Let Tavi know when you are busy

Let Tavi notice from your computer when you are away, on a call or in Do Not Disturb, so the heartbeat keeps what can wait until you are back, and tell it yourself from a Shortcut or a script when your computer cannot. About five minutes.

> **Uses:** the OS probes (`tavi config set sensor.os idle,mic,power,focus`) · the health check (`tavi doctor`) · reporting from your own automation (`tavi sensor report os.focus on`) · the heartbeat ([HEARTBEAT.md](../../HEARTBEAT.md))
> **Before you start:** Tavi running on your computer ([Install Tavi](../get-started/install.md)), with the heartbeat on ([Tune the heartbeat](../automation/heartbeat.md))

## 1. Turn on what your computer can tell

Each probe is off until you turn it on: `tavi config set sensor.os idle,mic,power,focus`. **idle** is how long since you last touched the keyboard or mouse, **mic** whether another program records from the microphone (a call), **power** whether it runs on its battery and how full, and **focus** Do Not Disturb. Tavi reads each about once a minute with the system's own tools, and keeps only the answer: never a window's title, a program's name or anything you typed.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/01-turn-on-what-your-computer-can-tell-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/01-turn-on-what-your-computer-can-tell.svg" alt="tavi config set sensor.os idle,mic,power,focus: the setting saved">
</picture>

## 2. See which ones your computer answers

Run `tavi doctor`. It lists each probe you turned on: read, waiting for its first reading, or unavailable here and why. Not every computer answers every probe cheaply: macOS has no quick way to say the microphone is in use or that a Focus is on, and Windows none for Do Not Disturb. A probe whose tool is missing or fails is marked unavailable once and is not tried again until you change the setting or restart Tavi.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/02-see-which-ones-your-computer-answers-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/02-see-which-ones-your-computer-answers.svg" alt="tavi doctor: one line for each OS probe, read or unavailable">
</picture>

## 3. Tell it yourself when your computer cannot

Where a probe is unavailable, your own automation can say it instead: `tavi sensor report os.focus on` when a Focus turns on, and `tavi sensor report os.focus off` when it ends. On a Mac, a Shortcut set to run when a Focus starts and stops does it with **Run Shell Script**; a phone can do the same over SSH. `os.mic` and `os.meeting` work the same way. Only these kinds can be reported. A report holds until you report it off, or for twelve hours if you never do.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/03-tell-it-yourself-when-your-computer-cannot-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/03-tell-it-yourself-when-your-computer-cannot.svg" alt="tavi sensor report os.focus on: noted">
</picture>

## 4. Let the heartbeat wait for you

While you are away, on a call or busy, what the heartbeat would tell you later waits: it reaches Home once you are back, or in the next window's summary, whichever comes first. Something urgent is still sent at once. Turn a probe off by leaving it out (`tavi config set sensor.os idle`), or all of them with `tavi config set sensor.os none`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/04-let-the-heartbeat-wait-for-you-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/let-tavi-know-when-you-are-busy/04-let-the-heartbeat-wait-for-you.svg" alt="tavi config set sensor.os none: the probes off">
</picture>

## What Tavi will and won't do

Tavi reads only what you turned on, and only the answer: idle seconds, whether the microphone is in use, battery and heat, Do Not Disturb. It never reads a window's title, a program's name or what is on screen, and none of it leaves your computer or is written to disk. A spoken device's owner (`--profile device`) runs no OS probes at all.

## Related

- [Tune the heartbeat](../automation/heartbeat.md)
- [Give Tavi a camera](give-tavi-a-camera.md)
- [Check that Tavi is healthy](health-check.md)
- Reference: [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings), [CLI.md](../../CLI.md#tavi-sensor), [HEARTBEAT.md](../../HEARTBEAT.md)

# Talk to Tavi on a small device

Make Tavi something you talk to: a small board with a microphone and a speaker that runs its own model, hears you, answers aloud, and asks for a button press before it does anything you would want to see first. Try the whole conversation on your computer first, with no hardware, then get the board ready. About fifteen minutes.

On the board, a separate program, the device's **sidecar** (`tavi-device`), does the hearing and speaking: wake word, speech to text, and the voice. It is not shipped with Tavi yet (a smaller board that runs no Tavi of its own needs none: [Put small devices around your home](put-small-devices-around-your-home.md)). Until it is, the simulated device in step 2 stands in for it, and everything on Tavi's side is ready for it.

> **Uses:** the device profile (`tavi serve --profile device`) · the device's checks (`tavi device status`) · the simulated device (`tavi device simulate time.wav --out speech`) · the sidecar check (`tavi device check-sidecar`) · the device units (`tavi service unit --device`) · turn-taking settings (`voice.followUpMs`, `voice.endpointMs`)
> **Before you start:** a board running Tavi on a local model ([Run Tavi on a small device](low-memory-devices.md)); for the try-out, Tavi on your Linux or Mac computer is enough

## 1. Start Tavi as a device

Start the owner as `tavi serve --profile device`. Besides the device profile's lean settings, it opens a second, smaller door beside its own: the **device endpoint**, in `<data-dir>/device`, which the device's sidecar (the program that hears and speaks) talks through. That door takes what a device says and nothing else, so the sidecar cannot change settings, read other chats or approve what it was not asked. Run `tavi device status`: it checks the folder, asks the owner how the device should take turns as the sidecar would, and says which language it will speak.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/01-start-tavi-as-a-device-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/01-start-tavi-as-a-device.svg" alt="tavi device status: the device folder with mode 750, the owner answering on the device endpoint, English, and listening 6000 ms after speaking">
</picture>

## 2. Talk to it without a microphone

Make a WAV file of what you would say, with its words in a text file of the same name: on a Mac, `say -o time.wav --data-format=LEI16@16000 "What time is it"` and `echo "What time is it" > time.txt`. Make a second one, `hello.wav` and `hello.txt`, that asks for something only the model can answer, such as "Say hello in one short sentence". Then run `tavi device simulate time.wav hello.wav --out speech`. The simulated device says it is starting up and sends each file as you would say it. "What time is it" is answered at once, with no model call. The other one becomes a turn in your Home chat, spoken back a sentence at a time while the model is still writing. Each reply is written to `speech/` as a WAV file, and `speech/transcript.txt` lists what was heard (`>`) and said (`<`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/02-talk-to-it-without-a-microphone-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/02-talk-to-it-without-a-microphone.svg" alt="tavi device simulate: the start-up phrase, the time answered at once, and a turn that completed with the sentences the device said">
</picture>

## 3. Talk over a reply

You can interrupt the device while it talks. Ask for something long (`story.wav`: "Tell me a short story about a lighthouse, in five sentences"), and make a WAV of what you would say over it (`wait.wav`: "Wait, stop"). Run `tavi device simulate story.wav wait.wav --out speech --interrupt-after 1`: once the reply has said its first sentence, the second file is spoken over it. The turn stops and the device says nothing more. What it had said is kept in Home. A "mm-hm" or "yeah" over the reply would not stop it: that means "go on".

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/03-talk-over-a-reply-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/03-talk-over-a-reply.svg" alt="tavi device simulate --interrupt-after 1: the first sentence said, then Wait, stop over the reply, which stopped it">
</picture>

## 4. Get the board ready

On the board, the sidecar takes the simulator's place, and two service units keep both running. Run `tavi service unit --device` to see the sidecar's unit. It runs as an account of its own, `tavi-device`, with the sound and video devices and nothing else: no network, no other devices, and nothing it may write but its models. The owner's unit, from `tavi service unit --user tavi --device-dir /run/tavi-device`, makes the folder the two share before each start. Install the sidecar's unit only once you have the sidecar itself at `/usr/local/bin/tavi-device`: without it, systemd retries it every two seconds. Check the hardware now with `tavi device test-mic` and `tavi device test-speaker`. The speech models come with the sidecar's release, as a manifest that names each model and its checksum: make its state folder once, `sudo install -d -o tavi-device -g tavi-device -m 0750 /var/lib/tavi-device`, then fetch them as the sidecar's account, `sudo -u tavi-device tavi device setup --manifest models.json`, which keeps each only when its checksum matches. The device profile already answers under the spoken instructions, so its replies are short and say numbers in words. For setup and approvals the board has a web UI: `tavi device ui --port 8790` prints its link, and from a laptop `ssh -L 8790:127.0.0.1:8790 tavi@board` forwards the port so the link opens there. It stops by itself once no tab has been open for 15 minutes. [DEVICE.md](../../DEVICE.md#setting-up-a-device) has every step. Before you trust a sidecar you built or downloaded, stop the owner and run `tavi device check-sidecar --device-dir /run/tavi-device`, then start the sidecar: the check stands in for the owner, asks you to say the wake word and a sentence, talk over the reply and press the button for an approval, and says `ok`, `FAIL` or `skip` for each thing a sidecar must do ([DEVICE.md](../../DEVICE.md#conformance)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/04-get-the-board-ready-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/talk-on-a-small-device/04-get-the-board-ready.svg" alt="tavi service unit --device: the sidecar's unit as user tavi-device, with PrivateNetwork, AF_UNIX only, DevicePolicy closed and the sound and video devices allowed">
</picture>

## What Tavi will and won't do

The owner never hears audio: it receives only the words of what you said, kept as your Home chat's messages, and the sidecar's unit gives it no network to send anything else. When a spoken turn needs your approval, the device is told what to say and which request its confirm button answers. A spoken "yes" approves only something a voice may approve (creating or snoozing a reminder, but not one that would run an instruction when it fires), because anyone in the room, or a radio, can say "yes". Anything else needs the button or the web UI on your phone, and a spoken "no" always counts. Try it with `tavi device simulate door.wav --out speech --approve voice` (or `--approve button`), where `door.wav` asks for something that needs your approval. Stopping a reply never cuts a change short: a tool already changing something finishes, and its result is kept. The device is told to listen for 6 seconds after it has spoken, without its wake word (`tavi config set voice.followUpMs 8000` changes that), and it speaks English or Bulgarian, as the workspace does.

## Related

- [Run Tavi on a small device](low-memory-devices.md)
- [Put small devices around your home](put-small-devices-around-your-home.md)
- [Run on a local model](local-models.md)
- [Keep Tavi running in the background](../get-started/keep-tavi-running.md)
- Reference: [DEVICE.md](../../DEVICE.md), [CLI.md](../../CLI.md#tavi-device), [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings)

# Generate spoken audio locally

Turn notes, scripts, or summaries into spoken audio files on your own computer using a text-to-speech program you installed (such as `espeak-ng` or Piper) inside Tavi's sandbox — with no cloud voice API. macOS's own `say` does not work there: it writes a clip with no sound in it. About five minutes.

> **Uses:** **Home** · working folders · sandboxed commands (`sandbox.run`) · approval cards
> **Before you start:** a local model connected ([Connect to a local model server on your network](../run-and-maintain/lan-model-server.md)) · Tavi running with `tavi serve --fs-root ~/code` ([Attach a folder to a chat](../files-and-code/attach-a-folder.md)) · a speech synthesizer that is a program of its own (`espeak-ng` or Piper) and FFmpeg (`brew install ffmpeg`)

## 1. Attach an output folder and ask for spoken audio

Open a chat with your output folder attached and ask Tavi to synthesize a short script into a local audio file using the program you installed (for example, `espeak-ng -w audio/brief.wav "…"`). The pictures here try macOS's `say`, to show what a clip that did not work looks like.

![New chat with a folder attached, asking Tavi to run say into audio/brief.aiff and report the file's size](../../assets/use-cases/photos-and-video/local-voice-and-tts/01-attach-an-output-folder-and-ask-for-spoken-audio.webp)

## 2. Approve the local synthesis command

Tavi pauses on an approval card showing the `sandbox.run` command and target filename. Choose **Allow once** (or **Allow for this chat** if you plan to convert the clip next).

![Approval card for sandbox.run: the say command from your message, with Allow once, Allow for this chat, Always allow and Deny](../../assets/use-cases/photos-and-video/local-voice-and-tts/02-approve-the-local-synthesis-command.webp)

## 3. Check the generated audio file

Tavi runs the synthesizer offline inside the sandbox and says whether the file is there and how large it is. Ask for its duration too: a synthesizer can end without an error and leave a clip with no sound. That is what `say` does here, since the sandbox keeps it from the parts of macOS that hold its voices.

<!-- cover -->
![Tavi's answer: say ran and wrote a 4 KB file, but with no sound in it, because the sandbox kept say from its voices](../../assets/use-cases/photos-and-video/local-voice-and-tts/03-check-the-generated-audio-file.webp)

## 4. Convert the clip with FFmpeg

In the same chat, ask Tavi to convert the generated audio to a standard WAV or MP3 clip with `ffmpeg` and report its duration. Approve the conversion command if prompted, and listen to the finished clip. A clip with no sound stays one: FFmpeg says that nothing was encoded.

![Tavi's answer after FFmpeg: the MP3 is 226 bytes with no sound, since the clip it was made from had none](../../assets/use-cases/photos-and-video/local-voice-and-tts/04-convert-the-clip-with-ffmpeg.webp)

## What Tavi will and won't do

Audio synthesis and conversion run locally inside Tavi's sandbox with no network access, so your scripts and voice files stay on your machine. Tavi never runs shell commands without an explicit approval card first ([SANDBOX.md](../../SANDBOX.md)).

## Related

- [Transcribe a video locally](transcribe-a-video.md)
- [Generate and grade media with local tools](local-media-generation.md)
- [Talk to Tavi on a small device](../run-and-maintain/talk-on-a-small-device.md)
- Reference: [SANDBOX.md](../../SANDBOX.md), [VIDEO.md](../../VIDEO.md)

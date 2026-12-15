# Generate spoken audio locally

Turn notes, scripts, or summaries into spoken audio files on your own computer using local text-to-speech tools (such as macOS `say`, `espeak-ng`, `sherpa-onnx`, or Piper) inside Tavi's sandbox — with no cloud voice API. About five minutes.

> **Uses:** **Home** · working folders · sandboxed commands (`sandbox.run`) · approval cards
> **Before you start:** a local model connected ([Connect to a local model server on your network](../run-and-maintain/lan-model-server.md)) · Tavi running with `tavi serve --fs-root ~/code` ([Attach a folder to a chat](../files-and-code/attach-a-folder.md)) · a local speech synthesizer (`say` on macOS, `espeak-ng` or Piper on Linux) and FFmpeg (`brew install ffmpeg`)

## 1. Attach an output folder and ask for spoken audio

Open a chat with your output folder attached and ask Tavi to synthesize a short script into a local audio file using your installed TTS command (for example, `say -o brief.aiff` on macOS or `espeak-ng -w brief.wav` on Linux).

![New chat asking Tavi to synthesize a spoken brief into an audio file in the working folder](../../assets/use-cases/photos-and-video/local-voice-and-tts/01-attach-an-output-folder-and-ask-for-spoken-audio.webp)

## 2. Approve the local synthesis command

Tavi pauses on an approval card showing the `sandbox.run` command and target filename. Choose **Allow once** (or **Allow for this chat** if you plan to convert the clip next).

![Approval card for sandbox.run showing the local TTS synthesis command](../../assets/use-cases/photos-and-video/local-voice-and-tts/02-approve-the-local-synthesis-command.webp)

## 3. Check the generated audio file

Tavi runs the synthesizer offline inside the sandbox and confirms the output file exists in your working folder along with its size.

<!-- cover -->
![Transcript showing the completed sandbox.run synthesis call and confirmation of the generated audio file](../../assets/use-cases/photos-and-video/local-voice-and-tts/03-check-the-generated-audio-file.webp)

## 4. Convert the clip with FFmpeg

In the same chat, ask Tavi to convert the generated audio to a standard WAV or MP3 clip with `ffmpeg` and report its duration. Approve the conversion command if prompted, and verify the finished clip.

![Follow-up turn showing Tavi converting the synthesized clip with FFmpeg](../../assets/use-cases/photos-and-video/local-voice-and-tts/04-convert-the-clip-with-ffmpeg.webp)

## What Tavi will and won't do

Audio synthesis and conversion run locally inside Tavi's sandbox with no network access, so your scripts and voice files stay on your machine. Tavi never runs shell commands without an explicit approval card first ([SANDBOX.md](../../SANDBOX.md)).

## Related

- [Transcribe a video locally](transcribe-a-video.md)
- [Generate and grade media with local tools](local-media-generation.md)
- [Talk to Tavi on a small device](../run-and-maintain/talk-on-a-small-device.md)
- Reference: [SANDBOX.md](../../SANDBOX.md), [VIDEO.md](../../VIDEO.md)

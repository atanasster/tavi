# Have a text read aloud into an audio file

Ask Tavi to read a note, a script or a summary aloud, and get an audio file you can play: its own voices speak on your computer, in English and Bulgarian, and the voice sends nothing anywhere. About five minutes, most of it one download.

> **Uses:** **Home** · working folders · `audio.speak` · approval cards
> **Before you start:** macOS or Linux · Tavi running with `tavi serve --fs-root ~/code` ([Attach a folder to a chat](../files-and-code/attach-a-folder.md)) · the speech add-on (`tavi plugins install speech`) · espeak-ng (`brew install espeak-ng`, or `sudo apt install espeak-ng`) · for the last step, transcription set up ([Transcribe a video locally](transcribe-a-video.md))

## 1. Set up the voices

In a terminal, run `tavi setup speech --voices`. It lists the two voices, a Bulgarian and an English one, with whose they are and how large, and fetches nothing yet. Run it again with `--yes` to fetch them: 127 MB, once. It also says whether the speech add-on or espeak-ng is still missing. (`tavi setup voice` is a different thing: it sets up reading the voice messages people send you.)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/photos-and-video/local-voice-and-tts/01-set-up-the-voices-dark.svg">
  <img src="../../assets/use-cases/photos-and-video/local-voice-and-tts/01-set-up-the-voices.svg" alt="tavi setup speech --voices: the Bulgarian and the English voice with their sizes and licences, nothing fetched yet, and the command that fetches 127 MB">
</picture>

## 2. Attach a folder and ask for the clip

Open a new chat, attach the folder the clip should go to as read-write, and ask in your own words: name the text, or a text or Markdown file in the folder, and where the audio file goes. Markdown is read as its words, without its marks, code blocks or link addresses. Name a file and its text goes to the voice only; a text you type in the chat is read by the chat's model first, like any message.

![New chat with the notices folder attached, asking Tavi to read notices/water.md aloud into notices/water.wav](../../assets/use-cases/photos-and-video/local-voice-and-tts/02-attach-a-folder-and-ask-for-the-clip.webp)

## 3. Allow the file

A file in a folder of yours is written only when you say so: Tavi stops on a card that names the new file, the voice, about how long the clip will be, and how the text begins. Choose **Allow once**, or **Allow for this chat** if more clips will follow. A file that is already there is never replaced.

![Approval card: Read text aloud into notices/water.wav, English voice, about 6 s of speech, the notice's first words, with Allow once, Allow for this chat, Always allow and Deny](../../assets/use-cases/photos-and-video/local-voice-and-tts/03-allow-the-file.webp)

## 4. Listen to the clip

Tavi says where the clip is and how long it runs. Open the `audio.speak` line above the answer and press **Play** to hear it in the page, or **Download** to save it; the file is also in your folder, as a WAV file any player opens. A long text takes a while: ten thousand characters, the most one file holds, is about nine minutes of speech and took a little over half a minute to make on the computers it was measured on.

<!-- cover -->
![The audio.speak line open on its card: notices/water.wav, its length, a player with the clip playing, and Download](../../assets/use-cases/photos-and-video/local-voice-and-tts/04-listen-to-the-clip.webp)

## 5. Check what was said

To check a clip without listening to all of it, ask Tavi to transcribe it: whisper.cpp reads it back on this computer. A name or a rare word a voice got wrong shows up there.

![Tavi's answer after audio.transcribe: the notice's two sentences, the water off on Saturday and the cans to fill on Friday evening](../../assets/use-cases/photos-and-video/local-voice-and-tts/05-check-what-was-said.webp)

## What Tavi will and won't do

The voices run in a sandboxed program on your computer that reads its models, writes nothing and reaches no network. They speak English and Bulgarian. When you do not name the language, it is told by the text's letters, Cyrillic or Latin, so name it for a text that mixes them; a text in a third language is not refused, and the wrong voice reads it badly. Nothing is cut: a text longer than ten thousand characters is refused, to be read in parts. A clip with no sound in it is never saved; you get an error in its place. And when something is missing (the add-on, the voices, espeak-ng, or on Linux the sandbox), Tavi says which, with the command for each. The file is a WAV file; for an MP3, see [Generate and grade media with local tools](local-media-generation.md), where FFmpeg converts one.

## Related

- [Transcribe a video locally](transcribe-a-video.md)
- [Generate and grade media with local tools](local-media-generation.md)
- [Talk to Tavi on a small device](../run-and-maintain/talk-on-a-small-device.md)
- Reference: [TOOLS-AND-SKILLS.md](../../TOOLS-AND-SKILLS.md), [CLI.md](../../CLI.md#tavi-setup-speech), [DEVICE.md](../../DEVICE.md#setting-speech-up)

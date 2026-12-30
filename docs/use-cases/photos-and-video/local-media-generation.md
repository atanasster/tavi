# Generate and grade media with local tools

Use Tavi on a local model to drive local media pipelines — such as FFmpeg color-palette grading, headless Blender 3D renders, or a local ComfyUI, image, or music-generation server attached via MCP. About five minutes.

> **Uses:** **Home** · working folders · sandboxed commands (`sandbox.run`) · **Settings → Apps** (MCP servers)
> **Before you start:** a local model connected ([Connect to a local model server on your network](../run-and-maintain/lan-model-server.md)) · Tavi running with `tavi serve --fs-root ~/code` ([Attach a folder to a chat](../files-and-code/attach-a-folder.md)) · FFmpeg (`brew install ffmpeg`) and any local media tool you want to drive (such as Blender or an MCP image/music server)

## 1. Attach your media folder and describe the edit

Open a chat with your media folder attached and ask Tavi to apply a color-palette grade or generate a test asset using local FFmpeg (for example, recoloring `clip.mp4` or `still.png` with a warm cinematic palette into `graded.png`).

![New chat asking Tavi to apply a local FFmpeg color grade to an image in the media folder](../../assets/use-cases/photos-and-video/local-media-generation/01-attach-your-media-folder-and-describe-the-edit.webp)

## 2. Approve the local media command

Review the `sandbox.run` approval card showing the exact `ffmpeg` (or `blender`) filter and output path, then choose **Allow once**. Tavi may first ask to list the folder and look for FFmpeg, as here: allow that once too, and the card with the edit follows.

![Approval card for sandbox.run: Tavi first lists the media folder and looks for FFmpeg, with Allow once, Allow for this chat, Always allow and Deny](../../assets/use-cases/photos-and-video/local-media-generation/02-approve-the-local-media-command.webp)

## 3. Review the output file

Tavi runs the command locally inside the sandbox and reports the created file's path, format, and dimensions in your working folder.

<!-- cover -->
![Transcript showing the completed sandbox.run call and the graded output file details](../../assets/use-cases/photos-and-video/local-media-generation/03-review-the-output-file.webp)

## 4. Connect a dedicated local media server

To give Tavi native one-step tools for local image, video, 3D, or music generation (such as ComfyUI, Flux, or a local audio model), open **Settings → Apps** and add its MCP server. Once reviewed and enabled, its tools appear alongside Tavi's built-in tools.

![Settings, Apps page showing where local MCP media servers are added and managed](../../assets/use-cases/photos-and-video/local-media-generation/04-connect-a-dedicated-local-media-server.webp)

## What Tavi will and won't do

Local shell commands run inside Tavi's confined sandbox without network access and can only read or write inside your attached working folder. Any MCP server you add starts disabled until you review its tools and enable it ([MCP.md](../../MCP.md), [SANDBOX.md](../../SANDBOX.md)).

## Related

- [Have a text read aloud into an audio file](local-voice-and-tts.md)
- [Transcribe a video locally](transcribe-a-video.md)
- [Add an MCP server](../connected-apps/add-an-mcp-server.md)
- Reference: [MCP.md](../../MCP.md), [SANDBOX.md](../../SANDBOX.md)

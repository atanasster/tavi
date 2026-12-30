# Combine a local server with per-chat model choices

Keep your workspace default and private work on your local model server (such as `qwen4-35b` on `ser8`), while using the canvas's model picker to choose another model on your server — or an optional cloud model for non-local chats — whenever a task calls for different speed or context. About five minutes.

> **Uses:** **Settings → Models** · **Home** · **Chat model** picker · local-only isolation (`--local-only`)
> **Before you start:** a local model server connected ([Connect to a local model server on your network](lan-model-server.md)) with two or more models available (for example `qwen4-35b` and `gpt-oss-20b` on `ser8`)

## 1. Keep your default on your local server

Open **Settings → Models** and confirm that **Default** and every chat job (**Main**, **Extraction**, **Compaction**, **Fast**) point at your local server (`ser8` / `qwen4-35b`). New chats start locally by default, with zero cloud calls.

![Settings, Models showing the default and the chat jobs pinned to qwen4-35b on ser8](../../assets/use-cases/run-and-maintain/hybrid-local-and-cloud/01-keep-your-default-on-your-local-server.webp)

## 2. Start a private local chat

Open **Home** and send a message. Because the chat starts on a `--local-only` connection, Tavi stamps it as local: its replies, summaries, compaction, and memories stay on your local server and never fall back to a remote model.

![Home chat showing a local reply from qwen4-35b on ser8](../../assets/use-cases/run-and-maintain/hybrid-local-and-cloud/02-start-a-private-local-chat.webp)

## 3. Open the chat model picker

Click **Chat model** above the message box to see every discovered model on your local server (such as `qwen4-35b`, `gpt-oss-20b`, and `gemma4-26b`) alongside any other connections you added.

<!-- cover -->
![Chat model picker open above the composer listing models discovered on ser8](../../assets/use-cases/run-and-maintain/hybrid-local-and-cloud/03-open-the-chat-model-picker.webp)

## 4. Check the local-only boundary

Choose **New**, then **New chat**, when you want a fresh conversation on a different model. A chat that already ran on a local model refuses to move to a cloud connection on its own — only starting a new chat on a cloud connection sends that chat to a remote provider.

![New chat ready in the canvas with the Chat model selector showing the local server model](../../assets/use-cases/run-and-maintain/hybrid-local-and-cloud/04-check-the-local-only-boundary.webp)

## What Tavi will and won't do

A chat started on a local connection keeps its text and memories local: remote chats never recall memories stamped from a local chat, routing never asks a remote provider about a local chat, and a local chat never falls back to a cloud model if your local server is busy ([PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections)).

## Related

- [Connect to a local model server on your network](lan-model-server.md)
- [Pick a model for one chat](../chat/pick-a-model-per-chat.md)
- [Turn on model routing](model-routing.md)
- Reference: [PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections), [ROUTER.md](../../ROUTER.md)

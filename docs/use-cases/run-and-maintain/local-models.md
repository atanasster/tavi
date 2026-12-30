# Run on a local model

Point Tavi at a model running on your own computer, so your chats, their summaries and the notes they leave never go to a cloud provider. The example is llama.cpp's `llama-server`; Ollama and LM Studio work the same way. About ten minutes, once the model is downloaded.

> **Uses:** model connections (`tavi models list`, `test`) · roles (`tavi models roles`, `set-default`) · **Settings → Models**
> **Before you start:** Tavi running in the background with `tavi start` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)) · a local model server with a model that can call tools, for example `llama-server -m qwen3-8b.gguf --alias qwen3-8b --port 8088 --jinja` (`--jinja` lets the model call tools)

> **The short way:** Welcome's model step does all of this for Ollama. **A model on this computer** picks one that fits and downloads it, and **A model on another computer at home** finds one ([Setting up Tavi](../../ONBOARDING.md#a-model-at-home)). The steps below are for a server you start yourself.

## 1. Add the connection

Run `tavi models add local --base-url http://127.0.0.1:8088/v1 --model qwen3-8b --local-only --first-byte-timeout 300`. `llama-server` takes no key, so you name none: Tavi stores a placeholder for this connection alone, under its own name (`credentialRef: local`). An address on this computer makes the connection local (`local: true` in the answer, with or without the flag); `--local-only` records it as declared too (`localOnly: true`). With Ollama, LM Studio, or `llama-server` on its default port (9931 in current builds) you can skip this step: `tavi setup model` finds a running one and connects it the same way (`--preset llamacpp` for `llama-server`). On that default address Tavi also asks `llama-server` to reuse the prompt it already holds, and reads the context length you started it with (`-c`); give it 16K (`-c 16384`), or 64K (`-c 65536`) if you turn every tool on with `tavi config set tools.profile full`. A large model can take a while to start answering, and `--first-byte-timeout` gives it five minutes instead of one before Tavi gives up on a call. On Ollama, start Tavi with `tavi serve --local-keep-alive -1` so the model stays loaded between chats instead of reloading after five idle minutes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/local-models/01-add-the-connection-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/local-models/01-add-the-connection.svg" alt="tavi models add local: the connection local at http://127.0.0.1:8088/v1, its own placeholder key local, localOnly true, the model qwen3-8b and a 300-second first-byte timeout">
</picture>

## 2. Test it

Run `tavi models test local`. Tavi sends the model one short request, on your computer, and checks that it answers and can call a tool, and that its server gives it enough context for a chat: a model that cannot is caught here, not in your first chat. `wait` says how long a new chat's first answer takes to begin, in milliseconds.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/local-models/02-test-it-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/local-models/02-test-it.svg" alt="tavi models test local: qwen3-8b, ok true, able to chat and call tools">
</picture>

## 3. Make it the default

Run `tavi models set-default --connection local --model qwen3-8b`. From the next turn, new chats run on it, and so does every role that has no model of its own.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/local-models/03-make-it-the-default-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/local-models/03-make-it-the-default.svg" alt="tavi models set-default: the workspace default is local, qwen3-8b">
</picture>

## 4. Check that every role stays local

Open **Settings → Models**. Every job (a role, in the terminal) should say **Uses default** or name a local model. One still bound to a cloud model sends its own work there (a heartbeat check on `fast`, say), so press **Change…** on it and choose **Use the default**, or a local model. **Embedding** stays **Not set** unless you bind a local embedding model.

<!-- cover -->
![Settings, Models: the Default on qwen3-8b from the local connection, Main, Extraction, Compaction and Fast using it, and Embedding not set](../../assets/use-cases/run-and-maintain/local-models/04-check-that-every-role-stays-local.webp)

## What Tavi will and won't do

A chat that starts on a local model stays local: its replies, summaries, titles and memory stay on local models, it falls back only to other local models, and routing never asks about it. If you later make a cloud model the default, that chat keeps its local model; only choosing a cloud model for it yourself sends its conversation out ([PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections)).

## Related

- [Connect to a local model server on your network](lan-model-server.md)
- [Combine a local server with per-chat model choices](hybrid-local-and-cloud.md)
- [Add a provider and pick models per role](switch-models.md)
- [Run Tavi on a small device](low-memory-devices.md): a compact tool list and prompt for a 16K local model
- [Turn on model routing](model-routing.md)
- [Connect your first model, OpenAI-compatible or Anthropic](../get-started/first-model.md)
- Reference: [LOW-MEMORY.md](../../LOW-MEMORY.md), [PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections), [CONFIGURATION.md](../../CONFIGURATION.md#configuring-models-and-credentials)

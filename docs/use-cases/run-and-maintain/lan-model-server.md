# Connect to a local model server on your network

Point Tavi on your laptop or low-power host at an OpenAI-compatible model server running on another machine on your LAN or Tailscale network (such as `llama-swap` or `llama-server` on a mini PC), with local embeddings and zero cloud egress. About five minutes.

> **Uses:** **Settings → Models** · **Add a model connection** · workspace roles (`main`, `extraction`, `compaction`, `fast`, `embedding`) · **Home**
> **Before you start:** Tavi running in the background with `tavi serve` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)) · an OpenAI-compatible model server reachable on your LAN or tailnet (for example `http://ser8:9931/v1` running `llama-swap` with a tool-capable model such as `qwen4-35b`)

## 1. Open the Custom connection form

Open **Settings → Models**, choose **Add connection**, and pick **Custom**. Any server that speaks the OpenAI API — including `llama-swap`, `llama-server`, Ollama, or vLLM on another computer — connects here.

![Add a model connection modal with Custom selected](../../assets/use-cases/run-and-maintain/lan-model-server/01-open-the-custom-connection-form.webp)

## 2. Enter your server address as local-only

Turn off **Server requires a key** if your server is keyless, and turn on **Local only: chats on this server never go to a cloud model** so Tavi treats every chat on this host as local-only. Fill in **Address** (`http://ser8:9931/v1`), **Label** (`SER8`), **Connection name** (`ser8`), and **Seconds to wait for an answer to begin** (`600` so cold loads and large-prompt prefill never time out), then choose **Connect and discover models**.

![Connect Custom form filled with the server's address on the network, a label, a connection name, the seconds to wait, and Local only on](../../assets/use-cases/run-and-maintain/lan-model-server/02-enter-your-server-address-as-local-only.webp)

## 3. Pick your chat model and bind local embeddings

Back on **Settings → Models**, set **Default** to your chat model (`qwen4-35b`) and make sure **Main**, **Extraction**, **Compaction**, and **Fast** all use it so single-model servers like `llama-swap` never unload and reload mid-turn. If your server also hosts a persistent embedding model (`qwen3-embed`), bind **Embedding** to it for hybrid local memory recall.

<!-- cover -->
![Settings, Models showing the SER8 local connection, all chat jobs on qwen4-35b, and Embedding on qwen3-embed](../../assets/use-cases/run-and-maintain/lan-model-server/03-pick-your-chat-model-and-bind-local-embeddings.webp)

## 4. Verify in a chat

Open **Home**, send a short prompt, and check the model line under Tavi's reply. If your model takes a minute or two to cold-load on the server, set a longer wait from the terminal (`tavi models add ser8 --base-url http://ser8:9931/v1 --model qwen4-35b --local-only --first-byte-timeout 600`).

![Home chat showing a reply from qwen4-35b on the local SER8 server](../../assets/use-cases/run-and-maintain/lan-model-server/04-verify-in-a-chat.webp)

## What Tavi will and won't do

Checking **Local only** (or passing `--local-only`; the connection's own dialog shows and changes it later) stamps every chat and memory created on this connection as local-only: Tavi never routes those chats to a cloud provider, never falls back to a remote model, and never lets a remote chat recall memories written on your local server ([PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections)).

## Related

- [Run on a local model](local-models.md)
- [Combine a local server with per-chat model choices](hybrid-local-and-cloud.md)
- [Add a provider and pick models per role](switch-models.md)
- Reference: [CONFIGURATION.md](../../CONFIGURATION.md#configuring-models-and-credentials), [PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections)

# Use a model on another computer at home

Have Tavi think with a model on a computer of yours that can run one, such as a desktop with a good graphics chip, so that a small computer or a Raspberry Pi needs none. What you say in a chat goes to that computer and to no model provider. About three minutes, once the model is there.

> **Uses:** setup (Welcome) · a model server on your network, such as Ollama, LM Studio or llama.cpp's `llama-server`
> **Before you start:** Tavi started ([Install Tavi with one command](install.md)) · the other computer on, with a model that can use tools (in LM Studio or llama.cpp, give it a context of 16K tokens or more; with Ollama, Tavi sees to that itself) · its server open to your network: in Ollama's settings turn on **Expose Ollama to the network**, or start it with `OLLAMA_HOST=0.0.0.0`

## 1. Choose a model at home

In **Welcome**, say who will use Tavi and choose **Continue**. Then choose **A model on another computer at home**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/use-a-model-at-home/01-choose-a-model-at-home-dark.webp">
  <img src="../../assets/use-cases/get-started/use-a-model-at-home/01-choose-a-model-at-home.webp" alt="Choose the model Tavi thinks with: a model on this computer, and a model on another computer at home, above the providers">
</picture>

## 2. Say where it is

Choose **Look for it**: Tavi asks the computers on your network and lists the model servers that answer: choose yours. Or type the other computer's name or address, and choose **Connect**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/use-a-model-at-home/02-say-where-it-is-dark.webp">
  <img src="../../assets/use-cases/get-started/use-a-model-at-home/02-say-where-it-is.webp" alt="The other computer's address typed in, above Look for it and Connect">
</picture>

## 3. Verify the model

Choose the **Main model** where the computer has more than one, then choose **Verify**. Tavi asks it for a short answer, tries a tool, and checks that it has room for a chat. The first time can take a minute, while the model loads. When it says **Inference ready**, choose **Continue**. If it adds that the model didn't call a tool, choose another one: Tavi needs tools for most of what it does.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/use-a-model-at-home/03-verify-the-model-dark.webp">
  <img src="../../assets/use-cases/get-started/use-a-model-at-home/03-verify-the-model.webp" alt="The main model chosen from the other computer, above Verify">
</picture>

## 4. Ask your first question

Type a question and choose **Ask**. The line under the answer names the model that gave it.

<!-- cover -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/get-started/use-a-model-at-home/04-ask-your-first-question-dark.webp">
  <img src="../../assets/use-cases/get-started/use-a-model-at-home/04-ask-your-first-question.webp" alt="An answer in the chat, and under it the model on the other computer that gave it">
</picture>

## What Tavi will and won't do

A chat on this model stays on it: its replies, summaries and memory are never sent to a cloud model, and Tavi falls back to none. A web search or an app you connect still goes out when a chat uses it. The network between the two computers carries your words unencrypted, so use one you trust. While the other computer is off, Tavi cannot answer.

## Related

- [Open the web canvas and walk through Welcome](web-canvas-tour.md)
- [Connect to a local model server on your network](../run-and-maintain/lan-model-server.md): the same from Settings, with more to set
- [Run on a local model](../run-and-maintain/local-models.md)
- Reference: [ONBOARDING.md](../../ONBOARDING.md#a-model-at-home), [PRIVACY.md](../../PRIVACY.md#model-calls-and-local-connections)

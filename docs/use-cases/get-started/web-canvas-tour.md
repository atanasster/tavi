# Open the web canvas and walk through Welcome

Open Tavi in your browser, connect a model and ask your first question: about two minutes. Your name, where you keep tasks and web search can follow then or later; only the model is required.

> **Uses:** the web canvas (`tavi ui`) · setup (Welcome) · the **Setup checklist** on Home
> **Before you start:** Tavi installed and started ([Install Tavi with one command](install.md)) · a key from a model provider such as OpenRouter, or a model on a computer at home

## 1. Open the canvas

`tavi start` opens it, the first time and whenever you want it again. If you run `tavi serve` yourself, `tavi ui` opens it too, and stays running in its terminal. Your browser opens on **Welcome** the first time, which asks who will use Tavi here. **Just me** goes on to the model; **My household** first makes your account, so that others can have one too.

![Welcome: who will use Tavi here, just me or my household, above Continue](../../assets/use-cases/get-started/web-canvas-tour/01-open-the-canvas.webp)

## 2. Connect a model

Choose a provider. For **OpenRouter** (one key for many models), choose **Sign in with OpenRouter**, or **Paste a key instead**, paste your key and choose **Connect**. Tavi then proposes a main model and a fast one. Choose **Verify**: it checks each with one short request. When the main model is ready, choose **Continue**.

![OpenRouter chosen: Sign in with OpenRouter, or Paste a key instead](../../assets/use-cases/get-started/web-canvas-tour/02-connect-a-model.webp)

## 3. Ask your first question

Type a question and choose **Ask**, or choose **Try it** on one of the ideas below, which only fills in the message box for you to change and send. Under the first answer, **Add a person** and **Add a device** are the next things to do at home; both can wait.

<!-- cover -->
![Tavi's first answer in the chat, and under it Add a person and Add a device](../../assets/use-cases/get-started/web-canvas-tour/03-ask-your-first-question.webp)

## 4. Tell Tavi about you

Go to **Home**. Its **Setup checklist** has what is left; choose **About you**. Type your name, check your time zone, and choose **Save**. Tavi uses them to address you and to say times in your zone, and Welcome moves on to the next step.

![About you: the name Alex typed in, the time zone Europe/London, and Save](../../assets/use-cases/get-started/web-canvas-tour/04-tell-tavi-about-you.webp)

## 5. Choose where you keep tasks

Choose **Use Tavi's list** to keep to-dos in Tavi, with nothing to set up, or **Connect** your task app. Skip **Message Tavi from your phone** for now: pairing a phone has a guide of its own. Skip **Understand voice messages** too; it downloads a speech model, which you can add later.

![Where do you keep tasks: Tavi's own list, or Todoist with a Connect button](../../assets/use-cases/get-started/web-canvas-tour/05-choose-where-you-keep-tasks.webp)

## 6. Turn on web search

Choose a **Search provider**. Tavily works without a key to start with; choose **Add and test**, and Tavi runs one search to check it. If it answers `rate limited`, too many people share its free use just then. Tavily is added all the same, and searches once the limit has passed: go on with **Skip** (or **Continue**, if Welcome shows that), and test it later in **Settings → Abilities → Web search**. If you run Tavi in a terminal (`tavi serve`), Welcome then shows **Keep Tavi running** with the command to run in a terminal; choose **Skip** to go on, and see [Keep Tavi running in the background](keep-tavi-running.md).

![Web search: Tavily chosen as the search provider, above Add and test](../../assets/use-cases/get-started/web-canvas-tour/06-turn-on-web-search.webp)

## What Tavi will and won't do

Every step but the model can be skipped and done later: skipped steps stay on the checklist on **Home** and in `tavi onboard`. Your key is stored in Tavi's credentials file and is never shown again or sent into a chat. With **Just me**, the canvas only listens on this computer (`127.0.0.1`).

## Related

- [Finish setup with the onboarding checklist](setup-checklist.md)
- [Have your first conversation in the terminal](first-chat.md)
- Reference: [ONBOARDING.md](../../ONBOARDING.md), [WEB-UI.md](../../WEB-UI.md)

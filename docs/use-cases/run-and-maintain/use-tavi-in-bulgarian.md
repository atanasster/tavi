# Use Tavi in Bulgarian

Choose Bulgarian once and the whole workspace follows it: setup, the web canvas, Tavi's answers, your Telegram chat and the terminal. About five minutes.

> **Uses:** the workspace's language (`tavi config set workspace.locale bg`) · **Settings → Account** in the canvas · channels (Telegram)
> **Before you start:** Tavi installed ([Install Tavi and put it on your PATH](../get-started/install.md)) · for step 4, your Telegram bot, paired to you ([Connect a Telegram bot](../channels/pair-telegram.md))

## 1. Choose Bulgarian when you set up

Run `tavi onboard`. On a first run it asks for the language before anything else, under **Language / Език**, with English selected, so Enter keeps English. Choose **Български**: Tavi saves it, says **Език: Български**, and asks the rest of setup in Bulgarian; a few informational lines stay in English.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/01-choose-bulgarian-when-you-set-up-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/01-choose-bulgarian-when-you-set-up.svg" alt="tavi onboard: the Language / Език question with English and Български, Език: Български once chosen, and the question about the model provider that follows in Bulgarian">
</picture>

## 2. Change it in Settings

To change it later, open **Settings → Account** (**Настройки → Профил** in Bulgarian), or **Settings → People** where people sign in to your Tavi, and pick from **Language** (**Език**). The pick is saved at once and the page redraws in the new language. From the terminal, `tavi config set workspace.locale bg` does the same, and `tavi config set workspace.locale en` goes back to English.

![Settings → Account in Bulgarian: Настройки and Профил in the menu, and the Език picker set to Български](../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/02-change-it-in-settings.webp)

## 3. Chat in Bulgarian

On the canvas, open **Чат** and write to Home as you would to anyone, such as `Предложи ми разходка от 30 минути в събота сутрин, в два реда.` The canvas's own words are Bulgarian, dates read "вт, 29 сеп", and Tavi answers in Bulgarian unless you write to it in another language.

<!-- cover -->
![Home on the canvas in Bulgarian: the question about a Saturday walk and Tavi's two-line answer in Bulgarian](../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/03-chat-in-bulgarian.webp)

## 4. Write to Tavi from Telegram

Send your bot a message in Bulgarian, such as `Какво да сготвя довечера? Отговори в два реда.` Tavi answers in Bulgarian, and what it sends on its own is Bulgarian too: approval requests with the buttons **Веднъж** and **Откажи**, questions, reminders and the heartbeat. You can approve by typing `одобри` and refuse with `откажи` and your reason; the English words work as well. The conversation shows on the canvas too.

![The Telegram conversation on the canvas: the Bulgarian question sent from the phone and Tavi's answer in Bulgarian](../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/04-write-to-tavi-from-telegram.webp)

## 5. Use the terminal in Bulgarian

The terminal follows the same setting: `tavi chat`, its approval cards and keys (**д — одобри**, **н — откажи**), and the text of `tavi onboard status`, `tavi doctor`, `tavi tasks` and `tavi needs`. The English keys y and n keep working. `--help`, usage errors and `--format json` stay in English, since scripts read them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/05-use-the-terminal-in-bulgarian-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/use-tavi-in-bulgarian/05-use-the-terminal-in-bulgarian.svg" alt="tavi onboard status in Bulgarian: Настройка: готови 3 от 8, the model, Telegram and Опитай нещо steps ticked, and the open steps, web search with the command that sets it up">
</picture>

## What Tavi will and won't do

One language covers the whole workspace and every surface, your channels included. What the model reads stays in English: its instructions, tool descriptions and notices. It is only asked to answer in your language, and what you or a run wrote is shown as it was written. These docs, CLI `--help` and `--format json` stay in English, and a third-party plugin speaks Bulgarian only if its author shipped a Bulgarian pack. The details are in [LANGUAGES.md](../../LANGUAGES.md#what-follows-the-language).

## Related

- [Change a workspace setting](workspace-settings.md)
- [Open the web canvas and walk through Welcome](../get-started/web-canvas-tour.md)
- [Connect a Telegram bot](../channels/pair-telegram.md)
- Reference: [LANGUAGES.md](../../LANGUAGES.md), [CONFIGURATION.md](../../CONFIGURATION.md#workspace-settings)

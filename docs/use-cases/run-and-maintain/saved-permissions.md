# Review what Tavi is allowed to do

See every rule that lets a tool run without asking you, take back what you allowed for a chat, and add a rule of your own. About five minutes.

> **Uses:** permission rules (`tavi permissions list`, `add`, `rm`) · chat grants (`tavi permissions grants`, `revoke`) · the untrusted-content guard (`tavi permissions taint`) · **Settings → Permissions** in the canvas
> **Before you start:** a model connected ([Connect your first model](../get-started/first-model.md)) · Tavi running in the background with `tavi start` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)) · the canvas open ([Open the web canvas and walk through Welcome](../get-started/web-canvas-tour.md)) · approval cards met in [Approve, reject or always-allow a tool call](../chat/approve-tool-calls.md)

## 1. Open the rules

Open **Settings → Permissions**. **You always allow** lists what Tavi does without asking, including a few things it sets up for you (reminders, your to-do list, web searches); **Ask again** takes one back. What you made it always ask about, or never do, is under **Always asked, or never done**, and the rules Tavi comes with are folded under **Rules Tavi comes with** and their count, so open it to see them. A rule's **Details** hold its pattern, as `tavi permissions list` prints it.

![You always allow: suggesting memories and skills, reminders, the to-do list and web searches, each with Ask again; then the page down to Rules Tavi comes with, opened on what it never asks about and what it asks every time](../../assets/use-cases/run-and-maintain/saved-permissions/01-open-the-rules.webp)

## 2. Check the untrusted-content guard

Under **Protection**, **Orders hidden in pages, mail and files** says **Asks you**: once a web page, an email or a search result is in a chat, a call that could send data out, use a credential or save something waits for you, whatever the rules allow. Keep it there; the page can only make it stricter, and `tavi permissions taint` shows it in the terminal.

![Protection: orders hidden in pages, mail and files set to Asks you, looking for tricks with known patterns, and hiding keys and passwords turned on](../../assets/use-cases/run-and-maintain/saved-permissions/02-check-the-untrusted-content-guard.webp)

## 3. See what a chat was allowed

When you choose **Allow for this chat** on an approval card, the same call (here, writing `notes.txt`) runs unasked for the rest of that chat. Each one is listed under **For one chat, or until tomorrow**, with the chat it belongs to.

![For one chat, or until tomorrow: write files in its folders, only notes.txt, in one chat, with an Ask again button](../../assets/use-cases/run-and-maintain/saved-permissions/03-see-what-a-chat-was-allowed.webp)

## 4. Revoke a grant

Choose **Ask again** beside it, or run `tavi permissions revoke <grant-id>`. The chat's next call to that tool waits for your approval again. `tavi permissions grants` then shows none left.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/saved-permissions/04-revoke-a-grant-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/saved-permissions/04-revoke-a-grant.svg" alt="tavi permissions grants: no chat grants">
</picture>

## 5. Add a rule of your own

To be asked before every browser step, run `tavi permissions add --tool 'browser.*' --decision ask --note "Ask before every browser step"`. Deny and ask rules win over allow rules, so this holds even after you allow the browser on a card. `tavi permissions rm <rule-id>` takes it away again. A rule can also loosen one tool alone: on a [device that moves](let-tavi-move.md), `tavi permissions add --tool motion.look_at --decision allow --note "Look around without asking"` lets it point its camera unasked, while turning and driving still wait for its button.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/saved-permissions/05-add-a-rule-of-your-own-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/saved-permissions/05-add-a-rule-of-your-own.svg" alt="tavi permissions add: added a rule, ask browser.*">
</picture>

## 6. Override a shipped rule

A rule shipped with Tavi can't be removed, for example `tavi permissions rm shipped-browser-submit` is refused. Add a deny or ask rule of your own instead, as in step 5: it wins over the shipped one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/run-and-maintain/saved-permissions/06-override-a-shipped-rule-dark.svg">
  <img src="../../assets/use-cases/run-and-maintain/saved-permissions/06-override-a-shipped-rule.svg" alt="tavi permissions rm shipped-browser-submit: rule shipped-browser-submit is shipped with tavi; override it with a deny or ask rule">
</picture>

## What Tavi will and won't do

The canvas never widens what runs unasked: it takes back only what you allowed, and adding a rule, or removing a deny or ask rule, is done in the terminal, as in step 5. A short built-in list of destructive commands is refused whatever the rules say, and a call marked critical is asked about even when a rule allows it. See [SECURITY-MODEL.md](../../SECURITY-MODEL.md) for the order the checks run in.

## Related

- [Approve, reject or always-allow a tool call](../chat/approve-tool-calls.md)
- [Change a workspace setting](workspace-settings.md)
- Reference: [CLI.md](../../CLI.md#tavi-permissions), [WEB-UI.md](../../WEB-UI.md#settings)

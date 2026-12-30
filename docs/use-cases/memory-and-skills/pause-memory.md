# Pause memory or turn suggestions off

Choose how much Tavi learns: turn memory off in one chat, stop Tavi suggesting things to remember, or pause memory everywhere for a while. Nothing you kept is deleted by any of these. About three minutes.

> **Uses:** memory settings (Settings → **Memory**, `tavi memory config`) · `/memory` in a chat · the **Memory on** button in the chat panel's **Setup** tab
> **Before you start:** a model connected ([Connect your first model](../get-started/first-model.md)) · Tavi running in the background with `tavi start` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)) · the canvas open ([Open the web canvas and walk through Welcome](../get-started/web-canvas-tour.md))

## 1. See what memory is doing

In any chat, type `/memory`. The answer says whether memory is on, whether Tavi may suggest things to remember (**capture suggest**), what it does with sensitive topics, and how many suggestions wait for you.

![The chat with the /memory answer above the message box: Memory on, capture suggest, sensitive skip](../../assets/use-cases/memory-and-skills/pause-memory/01-see-what-memory-is-doing.webp)

## 2. Turn memory off in one chat

Choose **Show this chat's panel** (top right), then the **Setup** tab, and open **Memory**. At its top, choose **Memory on**. It turns to **Memory off**: from the next message nothing is recalled into this chat and nothing said in it is remembered. Choose it again to turn memory back on; `/memory off` and `/memory on` do the same.

![The chat with its panel on Setup's Memory section, the button at its top reading Memory off](../../assets/use-cases/memory-and-skills/pause-memory/02-turn-memory-off-in-one-chat.webp)

## 3. Stop Tavi suggesting memories

Open **Settings → Memory** and, under **Remembering**, turn off **Learn from chats**. Tavi stops proposing things to remember in every chat, but still uses what you kept, and what you save yourself is still kept.

<!-- cover -->
![Settings, Memory: under Remembering, Use memory on and Learn from chats off: Tavi remembers only what you write down yourself](../../assets/use-cases/memory-and-skills/pause-memory/03-stop-tavi-suggesting-memories.webp)

## 4. Pause memory everywhere

Turn off **Use memory**, the row above it. While it's paused, no chat recalls or learns anything, and your kept memories wait unchanged. `/memory pause` in a chat does the same.

![Settings, Memory, with Use memory off: paused, Tavi recalls and learns nothing in any chat, and what it has kept stays](../../assets/use-cases/memory-and-skills/pause-memory/04-pause-memory-everywhere.webp)

## 5. Turn it back on from the terminal

Run `tavi memory config enabled on`, then `tavi memory config capture suggest` for suggestions. `tavi memory config` lists every setting, each marked **(set)** or **(default)**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/memory-and-skills/pause-memory/05-turn-it-back-on-from-the-terminal-dark.svg">
  <img src="../../assets/use-cases/memory-and-skills/pause-memory/05-turn-it-back-on-from-the-terminal.svg" alt="tavi memory config: enabled on, capture off (set), and the other settings at their defaults">
</picture>

## What Tavi will and won't do

None of these switches deletes a memory: they only change what Tavi reads and proposes from now on. What a chat says while memory is off or paused is never reviewed for memory later, even after you turn it back on. Only you, the workspace's owner, can pause memory; anyone can turn it off in their own chat. The details are in [MEMORY.md](../../MEMORY.md#b3-the-memory-settings-section).

## Related

- [Teach Tavi a fact, and make it forget one](remember-and-forget.md)
- [Review memories Tavi proposed](review-memories.md)
- [Chat without leaving a trace](../chat/private-chats.md)
- Reference: [MEMORY.md](../../MEMORY.md), [CLI.md](../../CLI.md#tavi-memory-config)

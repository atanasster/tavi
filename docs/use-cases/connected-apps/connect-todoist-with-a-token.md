# Connect Todoist with an API token

Connect Todoist by pasting your own Todoist API token instead of signing in through the browser, make it Tavi's task home, and let Tavi add tasks there once you approve. About ten minutes.

> **Uses:** Todoist (`mcp.todoist`: `add-tasks`, `find-tasks`) · **Settings → Apps** · the credential store (`tavi credentials list`) · the task home (`tasks.home`) · approvals
> **Before you start:** a model connected ([Connect your first model](../get-started/first-model.md)) · Tavi running in the background with `tavi serve` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)) · the canvas open ([Open the web canvas and walk through Welcome](../get-started/web-canvas-tour.md)) · credentials encrypted (`tavi credentials encrypt`, [Store and rotate API keys](../run-and-maintain/credentials.md#6-encrypt-an-older-store)) · a Todoist account, connected one way: with a token here, or by signing in ([Connect your own task app](connect-your-task-app.md)), not both

## 1. Pick Todoist, with a token

Open **Settings → Apps → Find an app**, pick **Todoist**, and choose **Use a token instead**. It reaches the same server as signing in, Doist's own, but with a token you paste. If you signed in to Todoist already, open its page instead: **Use a token instead**, under **Other ways to connect**, asks first, then removes that sign-in and adds this one as `mcp.todoist`, its tools to review again. Choose **Next**.

![Connect Todoist (API token): What it can do, with where the calls go, Personal or Shared, Sign in with your account, and Next](../../assets/use-cases/connected-apps/connect-todoist-with-a-token/01-pick-todoist-with-a-token.webp)

## 2. Paste your token

In Todoist, open **Settings → Integrations → Developer** and copy your API token; the sheet's **Open Todoist's settings** goes there. Paste it and choose **Save and test**: Tavi stores it encrypted, never shows it again, and asks Todoist's server for its tools with it. `tavi credentials set plugins.mcp.todoist.apiToken --file todoist-token.txt`, then `tavi plugins config mcp.todoist --set apiToken=plugins.mcp.todoist.apiToken` and `tavi mcp probe mcp.todoist`, does the same ([MCP.md](../../MCP.md#todoist) has the commands that approve and turn it on). If the test says the server refused its credentials, check the token and paste it again: until one works Todoist is not added, and closing the sheet leaves nothing behind.

![Connect Todoist (API token): Your key, with Open Todoist's settings, the Your Todoist API token field, and Save and test](../../assets/use-cases/connected-apps/connect-todoist-with-a-token/02-paste-your-token.webp)

## 3. Review and turn on its tools

Once the test answers, choose **Review its tools**. Todoist offers about fifty tools. Finding and reading only read; changing and completing tasks stay in your own account; adding tasks, comments or reminders Todoist itself marks as reaching outside it (**reaches others**); and deleting a task, project, section or comment (`delete-object`) is always **high** risk. Some say **Look closely: its description reads like instructions to Tavi**, with **What it does** on **Choose…**, because their descriptions name Todoist's other tools: read each, and when it only does that, take the one marked **(suggested)**. Choose **Approve**, then **Turn on**.

![Review mcp.todoist@1.0.0: complete-tasks and delete-object, each with what it does and its risk, delete-object's high, and Approve 1.0.0](../../assets/use-cases/connected-apps/connect-todoist-with-a-token/03-review-and-turn-on-its-tools.webp)

## 4. Make it your task home

Run `tavi config set tasks.home mcp:todoist`. From now on Tavi sends your to-dos to Todoist, and its own list keeps only its follow-ups.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/connected-apps/connect-todoist-with-a-token/04-make-it-your-task-home-dark.svg">
  <img src="../../assets/use-cases/connected-apps/connect-todoist-with-a-token/04-make-it-your-task-home.svg" alt="tavi config get tasks.home: tasks.home = mcp:todoist (set)">
</picture>

## 5. Add a task you approve

In a new chat, ask `Add a to-do: Tavi guide test, due tomorrow.` The card names Todoist's `add-tasks` and the task it adds; choose **Allow once**, and the task is in your Todoist.

<!-- cover -->
![Needs your approval: Todoist (API token): add-tasks, mcp.todoist.add_tasks at medium risk, the task Tavi guide test due tomorrow, approved as external, and Allow once, Allow for this chat and Deny](../../assets/use-cases/connected-apps/connect-todoist-with-a-token/05-add-a-task-you-approve.webp)

## What Tavi will and won't do

The token reaches your whole Todoist account and does not expire on its own: Tavi keeps it encrypted and sends it only to Todoist's server. To cut Tavi off, issue a new token in Todoist's settings, or remove the app. Tavi reads your tasks without asking, but every task it adds, changes or completes waits for your approval (adding one is marked **external**, as Todoist marks it), and deleting a task, project, section or comment asks at a higher level. What Todoist returns is treated as untrusted, personal data ([MCP.md](../../MCP.md#todoist)).

## Related

- [Connect your own task app (e.g. Todoist)](connect-your-task-app.md): the other way in; Tavi keeps one, and Todoist's page offers to switch
- [Connect Google Maps](google-maps.md)
- Reference: [MCP.md](../../MCP.md#todoist), [APPS.md](../../APPS.md), [CONFIGURATION.md](../../CONFIGURATION.md)

# Connect your own task app (e.g. Todoist)

Keep your to-dos where you already keep them: connect Todoist with one sign-in, make it Tavi's task home, and let Tavi add tasks there once you approve. About ten minutes.

> **Uses:** Todoist (`mcp.todoist`: `add-tasks`, `find-tasks`) · **Settings → Apps** · the task home (`tasks.home`) · approvals
> **Before you start:** a model connected ([Connect your first model](../get-started/first-model.md)) · Tavi running in the background with `tavi start` ([Keep Tavi running in the background](../get-started/keep-tavi-running.md)) · the canvas open ([Open the web canvas and walk through Welcome](../get-started/web-canvas-tour.md)) · credentials encrypted (`tavi credentials encrypt`, [Store and rotate API keys](../run-and-maintain/credentials.md#6-encrypt-an-older-store)) · a Todoist account, connected one way: by signing in here, or with a token ([Connect Todoist with an API token](connect-todoist-with-a-token.md)), not both

## 1. Pick Todoist

Open **Settings → Apps → Find an app** and pick **Todoist**. Its server is Doist's own, and its client registers itself, so there is no client of yours to make. Nothing is added until you sign in. If you connected Todoist with a token already, open its page instead: **Sign in with your account**, under **Other ways to connect**, asks first, then deletes that token and adds this one as `mcp.todoist`, its tools to review again.

![Settings → Apps → Find an app: the apps for tasks, Todoist among them, each a row with what it is for](../../assets/use-cases/connected-apps/connect-your-task-app/01-pick-todoist.webp)

## 2. Sign in to Todoist

In the connect sheet, keep **Personal** and choose **Next**, then **Sign in to Todoist**. Sign in on Todoist's page in the window that opens and allow the access; the sheet then says it is connected.

![Connect Todoist, Review tools: Connected Todoist, with Review its tools and Later](../../assets/use-cases/connected-apps/connect-your-task-app/02-sign-in-to-todoist.webp)

## 3. Review and turn on its tools

Choose **Review its tools**. Todoist offers about fifty tools. Finding and reading only read; changing and completing tasks stay in your own account; adding tasks, comments or reminders Todoist itself marks as reaching outside it (**reaches others**); and deleting a task, project, section or comment (`delete-object`) is always **high** risk. Some say **Look closely: its description reads like instructions to Tavi**, with **What it does** on **Choose…**, because their descriptions name Todoist's other tools: read each, and when it only does that, take the one marked **(suggested)**. Choose **Approve**, then **Turn on**.

![Review mcp.todoist@1.0.0: complete-tasks and delete-object, each with what it does and its risk, delete-object's high, and Approve 1.0.0](../../assets/use-cases/connected-apps/connect-your-task-app/03-review-and-turn-on-its-tools.webp)

## 4. Make it your task home

Run `tavi config set tasks.home mcp:todoist`. From now on Tavi sends your to-dos to Todoist, and its own list keeps only its follow-ups. Nothing is copied over: ask in a chat to move what is in Tavi's list.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../assets/use-cases/connected-apps/connect-your-task-app/04-make-it-your-task-home-dark.svg">
  <img src="../../assets/use-cases/connected-apps/connect-your-task-app/04-make-it-your-task-home.svg" alt="tavi config get tasks.home: tasks.home = mcp:todoist (set)">
</picture>

## 5. Add a task you approve

In a new chat, ask `Add a to-do: Tavi guide test, due tomorrow.` The card names Todoist's `add-tasks` and the task it adds; choose **Allow once**, and the task is in your Todoist.

<!-- cover -->
![Needs your approval: Todoist: add-tasks, mcp.todoist.add_tasks at medium risk, the task Tavi guide test due tomorrow, approved as external, and Allow once, Allow for this chat and Deny](../../assets/use-cases/connected-apps/connect-your-task-app/05-add-a-task-you-approve.webp)

## What Tavi will and won't do

Tavi reads your tasks without asking, but every task it adds, changes or completes waits for your approval (adding one is marked **external**, as Todoist marks it), and deleting a task, project, section or comment asks at a higher level. What Todoist returns is treated as untrusted, personal data. There is no sync between Tavi's own list and Todoist ([AUTOMATION.md](../../AUTOMATION.md#to-dos)).

## Related

- [Connect Todoist with an API token](connect-todoist-with-a-token.md): the other way in; Tavi keeps one, and Todoist's page offers to switch
- [Connect Google Calendar](connect-google-calendar.md)
- [Add any MCP server, sandboxed](add-an-mcp-server.md)
- Reference: [MCP.md](../../MCP.md#todoist), [APPS.md](../../APPS.md), [CONFIGURATION.md](../../CONFIGURATION.md)

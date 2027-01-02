// First: before any schema parses (see the module).
import "./lib/jitless.js";

import { adoptStyleNonce } from "./lib/csp-nonce.js";

import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import { connectThroughBridge } from "@tavi/client/browser";
import type { PeopleMeResult } from "@tavi/contracts";

import { App } from "./App.js";
import { createCanvasStore } from "./features/chat/store/store.js";
import type { RememberedTask, TaskMemory } from "./features/chat/store/types.js";
import type { PageNavigation } from "./features/shell/route.js";
import { MAIN_ADMIN } from "./features/shell/Workspace.js";
import { ConnectingShell } from "./features/startup/ConnectingShell.js";
import { loadSummary } from "./features/center/api.js";
import { takeUpLanguage } from "./features/startup/language.js";
import { accountsAt } from "./features/startup/accounts.js";
import { forgetPerson, leaveNotice, namesSeen, openedFor, rememberPerson, takeNotice } from "./features/startup/person.js";
import { SignIn } from "./features/startup/SignIn.js";
import { startPage, watchForNewLink } from "./features/startup/start.js";
import { isPhone } from "./hooks/page.js";
import { browserLocale, setLocale, storedLocale } from "./lib/i18n.js";
import { delay } from "./lib/delay.js";
import { ask } from "./lib/ipc.js";
import { readStoredJson, removeStored, writeStoredJson } from "./lib/storage.js";
import { lazyModule } from "./ui/lazy-module.js";
import { ViewBoundary } from "./ui/ViewBoundary.js";
import "./styles/index.css";
import { randomId } from "./lib/random-id.js";

/** The page a link of the household's opens: once in a person's life here, so not part of the first load. */
const joinPage = lazyModule(() => import("./features/startup/Join.js").then((module) => module.Join));

/** The canvas acts in workspace `default`, as `tavi chat` does by default; `tavi ui` has no flag for it yet. */
const WORKSPACE = "default";
/** How long the first drawing waits for the home to say its language, at most: a slow owner still gets its page. */
const LANGUAGE_WAIT_MS = 1_000;

/** The tab's own storage, when the browser lets the page have it. */
const tabStorage = ((): Storage | undefined => {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
})();

/** The page's last task, kept in the tab's storage so a reload continues it. */
const TASK_KEY = "tavi.task";
const memory: TaskMemory = {
  load: () => {
    const parsed = readStoredJson(TASK_KEY, "session") as Partial<RememberedTask> | null | undefined;
    return typeof parsed?.taskId === "string" && typeof parsed.conversationId === "string"
      ? { taskId: parsed.taskId, conversationId: parsed.conversationId }
      : undefined;
  },
  save: (task) => writeStoredJson(TASK_KEY, task, "session"),
  clear: () => removeStored(TASK_KEY, "session"),
};

/** The address bar, as `route.ts` reads and writes it. */
const navigation: PageNavigation = {
  location: window.location,
  history: {
    pushState: (data, unused, url) => window.history.pushState(data, unused, url),
    replaceState: (data, unused, url) => window.history.replaceState(data, unused, url),
  },
  addEventListener: (type, listener) => window.addEventListener(type, listener),
  removeEventListener: (type, listener) => window.removeEventListener(type, listener),
};

// Before anything renders: a select's scroll lock injects its style with this nonce.
adoptStyleNonce();

const root = document.getElementById("root");
if (root !== null) {
  const view = createRoot(root);
  // The app's frame at once, before the language loads and the owner answers: the page never starts as a bare line.
  view.render(<ConnectingShell phone={isPhone()} />);
  watchForNewLink({
    location: window.location,
    addEventListener: (type, listener) => window.addEventListener(type, listener),
    reload: () => window.location.reload(),
  });
  const accounts = accountsAt(window.location.origin, (url, init) => window.fetch(url, init));
  const { state, tab, signOut } = accounts;
  // The language the page last showed, its catalogue loaded before the first render so a
  // Bulgarian page does not open in English; the workspace's own arrives with the center summary.
  void setLocale(storedLocale(), { keep: false }).finally(() =>
    startPage({
      ...(tabStorage === undefined ? {} : { storage: tabStorage }),
      location: window.location,
      history: window.history,
      fetch: (url, init) => window.fetch(url, init),
      connect: (secret) => connectThroughBridge({ origin: window.location.origin, secret }),
      message: (text) =>
        view.render(
          <main className="message">
            <p>{text}</p>
          </main>,
        ),
      connecting: (text) => view.render(<ConnectingShell text={text} phone={isPhone()} />),
      speaks: async (client) => await takeUpLanguage(async () => await loadSummary(client, WORKSPACE), setLocale, LANGUAGE_WAIT_MS),
      accounts: {
        state,
        tab,
        remember: rememberPerson,
        reload: () => window.location.reload(),
        opened: openedFor,
        who: async (client) => {
          const me = await ask<PeopleMeResult>(client, "people", { action: "me" });
          return me.ok ? me.value.person.principalId : undefined;
        },
        met: () => namesSeen().length > 0,
        pause: (ms) => delay(ms),
        speak: () => setLocale(storedLocale(browserLocale()), { keep: false }),
        answerLink: (link, home) =>
          new Promise((onAnswered) =>
            view.render(
              <ViewBoundary resetKey="join" what="page" onRetry={joinPage.retry}>
                <Suspense fallback={<ConnectingShell phone={isPhone()} />}>
                  <joinPage.Route {...link} home={home} accounts={accounts} onSignedIn={onAnswered} onLeave={() => onAnswered(undefined)} />
                </Suspense>
              </ViewBoundary>,
            ),
          ),
        ask: (notice, home, code) => {
          const said = takeNotice() ?? notice;
          return new Promise((onSignedIn) =>
            view.render(<SignIn names={namesSeen()} notice={said} home={home} code={code} accounts={accounts} onSignedIn={onSignedIn} />),
          );
        },
      },
      render: (client, personId) =>
        view.render(
          <StrictMode>
            <ViewBoundary resetKey="canvas" what="canvas">
              <App
                store={createCanvasStore(client, {
                  workspaceId: WORKSPACE,
                  principal: personId ?? MAIN_ADMIN,
                  signedIn: personId !== undefined,
                  mintKey: () => `ui-${randomId()}`,
                  memory,
                })}
                client={client}
                workspaceId={WORKSPACE}
                principal={personId ?? MAIN_ADMIN}
                navigation={navigation}
                account={
                  personId !== undefined
                    ? {
                        signOut: async () => {
                          const outcome = await signOut();
                          if (outcome.ok) {
                            forgetPerson();
                            if (outcome.value !== undefined) leaveNotice(outcome.value);
                            window.location.replace("/");
                          }
                          return outcome;
                        },
                      }
                    : undefined
                }
              />
            </ViewBoundary>
          </StrictMode>,
        ),
    }),
  );
}

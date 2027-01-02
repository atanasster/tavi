import type { ClientState, TaviClient } from "@tavi/client/browser";
import { TaviError } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import { takeUpLanguage } from "../../../src/features/startup/language.js";
import { SESSION_SECRET_KEY, startPage, watchForNewLink, type PageHost, type PageStorage } from "../../../src/features/startup/start.js";

/** The page's start: scrub, exchange, connect, render — in that order. */

function host(overrides: Partial<PageHost> & { readonly hash?: string } = {}) {
  const steps: string[] = [];
  const client = { state: "ready" } as unknown as TaviClient;
  const page: PageHost = {
    location: { origin: "http://127.0.0.1:4100", pathname: "/", hash: overrides.hash ?? "#tok" },
    history: { replaceState: () => void steps.push("scrub") },
    fetch: () => {
      steps.push("exchange");
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ secret: "s3cret" }) });
    },
    connect: (secret) => {
      steps.push(`connect ${secret}`);
      return Promise.resolve(client);
    },
    message: (text) => void steps.push(`message ${text}`),
    render: (rendered) => void steps.push(rendered === client ? "render" : "render another"),
    ...overrides,
  };
  return { page, steps };
}

describe("startPage", () => {
  it("scrubs the link, exchanges it, connects with the secret, then renders", async () => {
    const { page, steps } = host();
    await startPage(page);
    expect(steps).toEqual(["scrub", "exchange", "message Connecting to the owner…", "connect s3cret", "render"]);
  });

  it("takes up the home's language once it is connected, and draws nothing of the canvas before", async () => {
    let said: (() => void) | undefined;
    const { page, steps } = host({
      speaks: async (spoken) => {
        steps.push(spoken === undefined ? "asks nobody" : "asks its language");
        await new Promise<void>((resolve) => {
          said = resolve;
        });
        steps.push("speaks it");
      },
    });
    const started = startPage(page);
    await vi.waitFor(() => expect(said).toBeDefined());
    expect(steps.at(-1)).toBe("asks its language");
    said?.();
    await started;
    expect(steps.slice(-3)).toEqual(["asks its language", "speaks it", "render"]);
  });

  it("speaks the language that the home says, waits for it only so long, and keeps its own where the home does not say", async () => {
    const spoken: string[] = [];
    const speak = async (locale: string) => void spoken.push(locale);
    await takeUpLanguage(async () => ({ ok: true, value: { locale: "bg" } }), speak, 1_000);
    expect(spoken).toEqual(["bg"]);
    // A home with no language set, and one that refuses: the page stays in the language that it has.
    await takeUpLanguage(async () => ({ ok: true, value: {} }), speak, 1_000);
    await takeUpLanguage(async () => ({ ok: false, message: "not yours to read" }), speak, 1_000);
    expect(spoken).toEqual(["bg"]);
    // One that does not answer is given up on, and the page is drawn.
    vi.useFakeTimers();
    try {
      let isDrawn = false;
      const waited = takeUpLanguage(async () => await new Promise<never>(() => undefined), speak, 1_000).then(() => (isDrawn = true));
      await vi.advanceTimersByTimeAsync(999);
      expect(isDrawn).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await waited;
      expect(spoken).toEqual(["bg"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says it is connecting inside the app's frame when the page draws one, and stops on a bare line otherwise (UI-30)", async () => {
    const framed = host({ connecting: (text) => void framed.steps.push(`frame ${text}`) });
    await startPage(framed.page);
    expect(framed.steps).toEqual(["scrub", "exchange", "frame Connecting to the owner…", "connect s3cret", "render"]);
    const none = host({ hash: "", connecting: (text) => void none.steps.push(`frame ${text}`) });
    await startPage(none.page);
    expect(none.steps).toEqual([expect.stringContaining("message Run `tavi start` on Tavi's computer")]);
  });

  it("stops with a message when there is no link, the link is refused, or the owner cannot be reached", async () => {
    const none = host({ hash: "" });
    await startPage(none.page);
    expect(none.steps).toEqual([expect.stringContaining("message Run `tavi start` on Tavi's computer")]);

    const refused = host({ fetch: () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) }) });
    await startPage(refused.page);
    expect(refused.steps).toEqual(["scrub", expect.stringContaining("used or has expired")]);

    const unreachable = host({ connect: () => Promise.reject(new Error("no tavi owner is serving")) });
    await startPage(unreachable.page);
    expect(unreachable.steps.at(-1)).toBe("message Could not reach the owner: no tavi owner is serving");
    expect(unreachable.steps).not.toContain("render");
  });

  it("keeps the session in the tab's storage, so a reload reuses it rather than ask for a new link", async () => {
    const kept = new Map<string, string>();
    const storage: PageStorage = {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
      removeItem: (key) => void kept.delete(key),
    };
    const first = host({ storage });
    await startPage(first.page);
    expect(kept.get(SESSION_SECRET_KEY)).toBe("s3cret");
    // Reloaded: no fragment, no exchange — the kept secret connects.
    const reloaded = host({ hash: "", storage });
    await startPage(reloaded.page);
    expect(reloaded.steps).toEqual(["message Connecting to the owner…", "connect s3cret", "render"]);
    // The session has ended since: forgotten, and a new link asked for.
    const ended = host({ hash: "", storage, connect: () => Promise.reject(new Error("session refused")) });
    await startPage(ended.page);
    expect(ended.steps.at(-1)).toContain("This tab's sign-in has ended");
    expect(kept.has(SESSION_SECRET_KEY)).toBe(false);
  });

  it("works as before when the tab's storage refuses", async () => {
    const refusing: PageStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => undefined,
    };
    const linked = host({ storage: refusing });
    await startPage(linked.page);
    expect(linked.steps.at(-1)).toBe("render");
    const reloaded = host({ hash: "", storage: refusing });
    await startPage(reloaded.page);
    expect(reloaded.steps).toEqual([expect.stringContaining("message Run `tavi start` on Tavi's computer")]);
  });
});

describe("startPage where people sign in", () => {
  const ANA = { id: "p1", name: "Ana" };

  interface Told {
    readonly tab?: string;
    /** Somebody has signed in on this browser before. */
    readonly met?: boolean;
    /** The tab was somebody else's until now. */
    readonly anothers?: boolean;
    /** Whoever opened a link went to the sign-in page instead of answering it. */
    readonly left?: boolean;
  }
  type State = { mode: "solo" | "hub"; person?: { id: string; name: string }; home?: string } | undefined;

  /** A page over a bridge that answers each of `states` in turn, and the last from then on. */
  function signingIn(state: State | readonly State[], overrides: Parameters<typeof host>[0] & Told = {}) {
    const { tab, met = false, anothers = false, left = false, ...given } = overrides;
    const listeners: ((state: ClientState) => void)[] = [];
    const client = { failure: undefined as unknown, onState: (listener: (state: ClientState) => void) => void listeners.push(listener) };
    let states: readonly State[] = Array.isArray(state) ? state : [state as State];
    let pauses = 0;
    const page = host({
      hash: "",
      connect: (secret) => {
        page.steps.push(`connect ${secret}`);
        return Promise.resolve(client as unknown as TaviClient);
      },
      render: (_client, personId) => void page.steps.push(personId === undefined ? "render solo" : `render hub as ${personId}`),
      history: { replaceState: (_data, _unused, url) => void page.steps.push(`address ${url ?? "-"}`) },
      accounts: {
        state: () => {
          const [now] = states;
          if (states.length > 1) states = states.slice(1);
          return Promise.resolve(now);
        },
        tab: () => Promise.resolve(tab === undefined ? undefined : { secret: tab, person: ANA }),
        met: () => met,
        speak: () => Promise.resolve(),
        ask: (notice, _home, code) => {
          page.steps.push(`ask ${notice ?? "-"}${code === undefined ? "" : ` with ${code === "" ? "a code cut short" : code}`}`);
          return Promise.resolve({ secret: "typed", person: ANA });
        },
        answerLink: ({ kind, token }, home) => {
          page.steps.push(`${kind} ${token?.slice(0, 3) ?? "cut short"} of ${home ?? "-"}`);
          return Promise.resolve(left ? undefined : { secret: "joined", person: { id: "p2", name: "Sam" } });
        },
        remember: ({ name }) => {
          page.steps.push(`remember ${name}`);
          return anothers;
        },
        opened: (personId) => {
          page.steps.push(`opened ${personId}`);
          return anothers;
        },
        who: () => Promise.resolve("operator"),
        reload: () => void page.steps.push("reload"),
        // Past a few there is nothing more to see: a page that goes on asking waits for good.
        pause: () => ((pauses += 1) > 5 ? new Promise(() => undefined) : Promise.resolve()),
      },
      ...given,
    });
    return {
      ...page,
      pauses: () => pauses,
      close: async (failure: unknown, ...then: readonly State[]): Promise<void> => {
        if (then.length > 0) states = then;
        client.failure = failure;
        for (const listener of listeners) listener("closed");
        // Everything here answers at once: a few turns see it through.
        for (let turn = 0; turn < 60; turn += 1) await Promise.resolve();
      },
    };
  }

  it("asks a browser nobody is signed in on, and renders for who signed in", async () => {
    const { page, steps } = signingIn({ mode: "hub" });
    await startPage(page);
    expect(steps).toEqual(["ask -", "remember Ana", "message Connecting to the owner…", "connect typed", "render hub as p1"]);
  });

  it("opens a new tab of a signed-in browser without asking", async () => {
    const { page, steps } = signingIn({ mode: "hub", person: ANA }, { tab: "for this tab" });
    await startPage(page);
    expect(steps).toEqual(["remember Ana", "message Connecting to the owner…", "connect for this tab", "render hub as p1"]);
    // Ended between the two answers: it asks after all.
    const ended = signingIn({ mode: "hub", person: ANA });
    await startPage(ended.page);
    expect(ended.steps[0]).toBe("ask -");
  });

  const INVITE = `#join=${"t".repeat(43)}`;

  it("answers a household's link before anything else, out of the address first, whoever is signed in here", async () => {
    const { page, steps } = signingIn({ mode: "hub", person: ANA, home: "The Hill" }, { hash: INVITE, tab: "Ana's" });
    await startPage(page);
    expect(steps).toEqual([
      "address /",
      "invite ttt of The Hill",
      "remember Sam",
      "message Connecting to the owner…",
      "connect joined",
      "render hub as p2",
    ]);
    const reset = signingIn({ mode: "hub" }, { hash: `#reset=${"r".repeat(43)}`, left: true });
    await startPage(reset.page);
    expect(reset.steps.slice(1, 4)).toEqual(["reset rrr of -", "ask -", "remember Ana"]);
  });

  it("asks with the code another device's link brought, out of the address first, whoever is signed in here", async () => {
    const { page, steps } = signingIn({ mode: "hub", person: ANA }, { hash: "#code=BCDFGHJK", tab: "Ana's" });
    await startPage(page);
    expect(steps.slice(0, 3)).toEqual(["address /", "ask - with BCDFGHJK", "remember Ana"]);
    const short = signingIn({ mode: "hub" }, { hash: "#code=BCD" });
    await startPage(short.page);
    expect(short.steps[1]).toBe("ask - with a code cut short");
    const solo = signingIn({ mode: "solo" }, { hash: "#code=BCDFGHJK" });
    await startPage(solo.page);
    expect(solo.steps).toEqual(["address /", expect.stringContaining("This link opens nothing now")]);
  });

  it("takes a link that was cut short for the household's all the same, never for a terminal's", async () => {
    const { page, steps } = signingIn({ mode: "hub" }, { hash: "#join=short" });
    await startPage(page);
    expect(steps.slice(0, 2)).toEqual(["address /", "invite cut short of -"]);
  });

  it("waits for an owner that is away before a link, and says when nobody can sign in", async () => {
    const away = signingIn([undefined, { mode: "hub" }], { hash: INVITE });
    await startPage(away.page);
    expect(away.steps.slice(1, 3)).toEqual([expect.stringContaining("Tavi is not answering"), "invite ttt of -"]);
    const solo = signingIn({ mode: "solo" }, { hash: INVITE });
    await startPage(solo.page);
    expect(solo.steps).toEqual(["address /", expect.stringContaining("This link opens nothing now")]);
  });

  it("asks for a terminal link as before while the hub is off, or when no owner answers", async () => {
    for (const state of [{ mode: "solo" } as const, undefined]) {
      const { page, steps } = signingIn(state);
      await startPage(page);
      expect(steps).toEqual([expect.stringContaining("message Run `tavi start` on Tavi's computer")]);
    }
  });

  it("says why it asks when the link was used or the kept session is over", async () => {
    const refused = signingIn(
      { mode: "hub" },
      { hash: "#tok", fetch: () => Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) }) },
    );
    await startPage(refused.page);
    // The link is scrubbed from the address first.
    expect(refused.steps.slice(0, 2)).toEqual(["address /", expect.stringMatching(/^ask This link was used/u)]);

    const kept = new Map([[SESSION_SECRET_KEY, "old"]]);
    const over = signingIn(
      { mode: "hub" },
      {
        storage: {
          getItem: (key) => kept.get(key) ?? null,
          setItem: (key, value) => void kept.set(key, value),
          removeItem: (key) => void kept.delete(key),
        },
        connect: (secret) =>
          secret === "old" ? Promise.reject(new Error("refused")) : Promise.resolve({ onState: () => undefined } as unknown as TaviClient),
      },
    );
    await startPage(over.page);
    expect(over.steps[1]).toMatch(/^ask You were signed out/u);
    expect(kept.get(SESSION_SECRET_KEY)).toBe("typed");
  });

  const REFUSED = new TaviError("NOT_AUTHORIZED", "the bridge refused this page's session");
  const DROPPED = new TaviError("UNAVAILABLE", "the owner went away");

  it("waits for an owner that is away where somebody has signed in, and goes on by itself", async () => {
    const { page, steps, pauses } = signingIn([undefined, undefined, { mode: "hub", person: ANA }], { met: true, tab: "for this tab" });
    await startPage(page);
    expect(steps.slice(0, 3)).toEqual([
      expect.stringContaining("message Tavi is not answering"),
      expect.stringContaining("message Tavi is not answering"),
      "remember Ana",
    ]);
    expect(steps.at(-1)).toBe("render hub as p1");
    expect(pauses()).toBe(2);
  });

  it("leaves the address of whoever had the tab before", async () => {
    const typed = signingIn({ mode: "hub" }, { anothers: true });
    await startPage(typed.page);
    expect(typed.steps.slice(0, 3)).toEqual(["ask -", "remember Ana", "address /"]);
    const exchanged = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ secret: "s3cret" }) });
    const linked = signingIn({ mode: "hub" }, { hash: "#tok", anothers: true, fetch: exchanged });
    await startPage(linked.page);
    expect(linked.steps.slice(-3)).toEqual(["opened operator", "address /", "render hub as operator"]);
    // With nobody signing in, whose tab it was is no question.
    const solo = signingIn({ mode: "solo" }, { hash: "#tok", anothers: true, fetch: exchanged });
    await startPage(solo.page);
    expect(solo.steps).not.toContain("opened operator");
  });

  it("starts over at once when the bridge refuses the session, with no owner to ask", async () => {
    const ended = signingIn({ mode: "hub" });
    await startPage(ended.page);
    await ended.close(REFUSED, undefined);
    expect(ended.steps.at(-1)).toBe("reload");
    expect(ended.pauses()).toBe(0);
  });

  it("starts over when it closed while the page was still being drawn", async () => {
    const kept = new Map([[SESSION_SECRET_KEY, "kept"]]);
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: () => undefined, removeItem: () => undefined };
    let answer: (state: State) => void = () => undefined;
    const page = signingIn({ mode: "hub" }, { storage });
    const accounts = page.page.accounts;
    if (accounts === undefined) throw new Error("no accounts");
    const starting = startPage({ ...page.page, accounts: { ...accounts, state: () => new Promise((resolve) => (answer = resolve)) } });
    await page.close(REFUSED);
    answer({ mode: "hub", person: ANA });
    await starting;
    await page.close(REFUSED);
    expect(page.steps.filter((step) => step === "reload")).toEqual(["reload"]);
  });

  it("waits for the owner to say whose a kept session is, and starts over when it closes first", async () => {
    const kept = { hash: "", storage: { getItem: () => "kept", setItem: () => undefined, removeItem: () => undefined } };
    const slow = signingIn({ mode: "hub", person: ANA }, kept);
    const { accounts } = slow.page;
    if (accounts === undefined) throw new Error("no accounts");
    let asked = 0;
    await startPage({ ...slow.page, accounts: { ...accounts, who: () => Promise.resolve((asked += 1) < 3 ? undefined : "p1") } });
    expect(slow.steps.slice(-3)).toEqual([expect.stringContaining("message"), expect.stringContaining("message"), "render hub as p1"]);
    expect(slow.pauses()).toBe(2);

    const gone = signingIn({ mode: "hub", person: ANA }, kept);
    const connect = async (secret: string) => Object.assign(await gone.page.connect(secret), { state: "closed" });
    await startPage({ ...gone.page, connect, accounts: { ...accounts, ...gone.page.accounts, who: () => Promise.resolve(undefined) } });
    expect(gone.steps.at(-1)).toBe("reload");
    expect(gone.steps.join()).not.toContain("render");
  });

  it("starts over once an owner that was away is back, or the person is signed in no more", async () => {
    const away = signingIn({ mode: "hub" });
    await startPage(away.page);
    await away.close(DROPPED, undefined, undefined, { mode: "hub", person: ANA });
    expect(away.steps.filter((step) => step === "reload")).toEqual(["reload"]);
    expect(away.pauses()).toBe(2);
    const later = signingIn({ mode: "hub" });
    await startPage(later.page);
    await later.close(DROPPED, { mode: "hub", person: ANA }, { mode: "hub", person: { id: "p2", name: "Sam" } });
    expect(later.steps.at(-1)).toBe("reload");
  });

  it("does not load the page again and again for a connection that fails with the person still signed in", async () => {
    const failing = signingIn({ mode: "hub" });
    await startPage(failing.page);
    await failing.close(DROPPED, { mode: "hub", person: ANA });
    expect(failing.steps).not.toContain("reload");
    // A link's page has no sign-in that could have ended.
    const linked = signingIn(
      { mode: "hub" },
      { hash: "#tok", fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ secret: "s3cret" }) }) },
    );
    await startPage(linked.page);
    await linked.close(DROPPED);
    expect(linked.steps).not.toContain("reload");
  });

  it("keeps the account of a page the owner could not say the mode of, where people sign in", async () => {
    const kept = new Map([[SESSION_SECRET_KEY, "kept"]]);
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: () => undefined, removeItem: () => undefined };
    for (const [met, drawn] of [
      [true, "render hub as operator"],
      [false, "render solo"],
    ] as const) {
      const { page, steps } = signingIn(undefined, { storage, met });
      await startPage(page);
      expect(steps.at(-1)).toBe(drawn);
    }
  });
});

describe("watchForNewLink", () => {
  const TOKEN = "18kCYRWNCKB9-RYpKhxqgLYc7x-LQB2RFesJcFxkXlw";

  function watched(pathname: string) {
    const location = { pathname, hash: "" };
    let changed: (() => void) | undefined;
    let reloads = 0;
    watchForNewLink({
      location,
      addEventListener: (_type, listener) => {
        changed = listener;
      },
      reload: () => {
        reloads += 1;
      },
    });
    return {
      open: (hash: string) => {
        location.hash = hash;
        changed?.();
      },
      reloads: () => reloads,
    };
  }

  it("loads the page again when a new link is opened in the tab", () => {
    const tab = watched("/");
    tab.open(`#${TOKEN}`);
    expect(tab.reloads()).toBe(1);
  });

  it("leaves an anchor, an emptied fragment, or a page off the root alone", () => {
    const root = watched("/");
    root.open("#rule-shell");
    root.open("");
    expect(root.reloads()).toBe(0);
    const settings = watched("/settings/permissions");
    settings.open(`#${TOKEN}`);
    expect(settings.reloads()).toBe(0);
  });
});

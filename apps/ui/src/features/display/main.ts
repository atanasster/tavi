import type { DisplayCard, DisplayLanClientMessage, DisplayLanServerMessage } from "@tavi/contracts";
import { type FaceInputs, faceStep, initialFace } from "@tavi/contracts/face";

import { drawFace } from "./face-canvas.js";
import {
  armed,
  DISPLAY_SOCKET_PATH,
  disconnected,
  expire,
  faceTap,
  frameInputs,
  INITIAL_SCREEN,
  inputOf,
  LIVENESS_MS,
  marksOf,
  pageCapabilities,
  type ScreenState,
  take,
} from "./screen.js";

/**
 * The face as a page a tablet opens (`/display/` on the web canvas's address): a screen on the LAN. It pairs once with
 * the code `tavi display pair` printed, keeps its token in this browser, and draws the face from `faceStep` on a
 * canvas, with the caption and the cards it is allowed. A tap on the face wakes the device, or stops it while it
 * thinks or speaks; a question is answered with its buttons once it is armed. With reduced motion asked for, the face
 * holds still and only changes state.
 */

const TOKEN_KEY = "tavi.display.token";
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000] as const;

const WORDS = {
  en: {
    pair: "Type the code tavi display pair printed",
    pairButton: "Pair",
    connecting: "Connecting…",
    lost: "Not connected. Trying again…",
    badCode: "That is not the code shown. Check it and try again, or ask for a new one.",
    unpaired: "This screen is not paired. Pair it again.",
    muted: "muted",
    error: "error",
    asleep: "asleep",
    quiet: "quiet hours",
    minutes: (count: number) => `${String(count)} min`,
    face: "Tavi's face: tap to wake, or to stop",
  },
  bg: {
    pair: "Въведете кода от tavi display pair",
    pairButton: "Сдвояване",
    connecting: "Свързване…",
    lost: "Няма връзка. Нов опит…",
    badCode: "Това не е показаният код. Проверете го и опитайте пак или поискайте нов.",
    unpaired: "Този екран не е сдвоен. Сдвоете го отново.",
    muted: "без звук",
    error: "грешка",
    asleep: "спи",
    quiet: "тихи часове",
    minutes: (count: number) => `${String(count)} мин`,
    face: "Лицето на Tavi: докоснете за събуждане или спиране",
  },
} as const;
const words = WORDS[navigator.language.toLowerCase().startsWith("bg") ? "bg" : "en"];

const element = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`the display page has no #${id}`);
  return found as T;
};
const canvas = element<HTMLCanvasElement>("face");
const caption = element<HTMLParagraphElement>("caption");
const cardBox = element<HTMLDivElement>("card");
const marks = element<HTMLParagraphElement>("marks");
const notice = element<HTMLParagraphElement>("notice");
const pairForm = element<HTMLFormElement>("pair");
const codeInput = element<HTMLInputElement>("code");
canvas.setAttribute("aria-label", words.face);
element<HTMLLabelElement>("code-label").textContent = words.pair;
element<HTMLButtonElement>("pair-button").textContent = words.pairButton;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const context = canvas.getContext("2d");
let screen: ScreenState = INITIAL_SCREEN;
let face = initialFace((Math.random() * 2 ** 32) >>> 0);
let pending: FaceInputs = {};
let reducedMotionNow: boolean | undefined = reducedMotion.matches;
let socket: WebSocket | undefined;
let attempts = 0;
let shownCards = "";
/** Why the owner refused this screen, kept so the close after it does not hide it. */
let refusedWith: string | undefined;
/** When the owner's side was last heard from: silent for `LIVENESS_MS`, the screen has lost it (rule 6). */
let heardAt = 0;
/** Whether the open socket's screen is attached: only then does silence mean the owner was lost. */
let attachedNow = false;
const lightScheme = window.matchMedia("(prefers-color-scheme: light)");
let ink = getComputedStyle(canvas).color;
lightScheme.addEventListener("change", () => {
  ink = getComputedStyle(canvas).color;
});

const send = (message: DisplayLanClientMessage) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};
const say = (text: string) => {
  if (notice.textContent !== text) notice.textContent = text;
  notice.hidden = text === "";
};
const socketUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${DISPLAY_SOCKET_PATH}`;
/** Nothing is heard from the owner: the face sleeps and dims until it attaches again. */
const lose = () => {
  const taken = disconnected(screen);
  screen = taken.state;
  pending = { ...pending, ...taken.face };
  canvas.classList.add("away");
};

function connect(): void {
  const token = localStorage.getItem(TOKEN_KEY);
  pairForm.hidden = token !== null;
  if (token === null) {
    say("");
    return;
  }
  if (refusedWith === undefined) say(words.connecting);
  const opened = new WebSocket(socketUrl());
  socket = opened;
  heardAt = performance.now();
  opened.addEventListener("open", () => {
    send({ type: "hello", token, capabilities: pageCapabilities(window.innerWidth, window.innerHeight, reducedMotion.matches) });
  });
  opened.addEventListener("message", (event) => receive(JSON.parse(String(event.data)) as DisplayLanServerMessage));
  opened.addEventListener("close", (event) => {
    if (socket !== opened) return;
    socket = undefined;
    attachedNow = false;
    lose();
    if (event.code === 4401 && localStorage.getItem(TOKEN_KEY) === null) return;
    say(refusedWith ?? words.lost);
    const wait = RECONNECT_MS[Math.min(attempts, RECONNECT_MS.length - 1)] ?? 10_000;
    attempts += 1;
    setTimeout(connect, wait);
  });
}

function receive(message: DisplayLanServerMessage): void {
  heardAt = performance.now();
  if (message.type === "beat") return;
  if (message.type === "refused") {
    if (message.reason === "unpaired") {
      localStorage.removeItem(TOKEN_KEY);
      pairForm.hidden = false;
      refusedWith = words.unpaired;
    } else if (message.reason === "bad-code") refusedWith = words.badCode;
    else refusedWith = message.message;
    say(refusedWith);
    return;
  }
  if (message.type === "paired") {
    localStorage.setItem(TOKEN_KEY, message.token);
    socket?.close();
    socket = undefined;
    connect();
    return;
  }
  if (message.type === "attached") {
    // Only an attached screen counts as connected: one refused at once keeps backing off.
    attempts = 0;
    attachedNow = true;
    refusedWith = undefined;
    canvas.classList.remove("away");
    say("");
  }
  if (message.type === "answer") return;
  const taken = take(screen, message, performance.now());
  screen = taken.state;
  pending = { ...pending, ...taken.face };
  render();
}

/** The caption, the marks and the card, as the screen holds them now. */
function render(): void {
  const at = performance.now();
  screen = expire(screen, at);
  // Written only as it changes: both are live regions, read aloud on each write.
  const text = screen.caption?.caption.text ?? "";
  if (caption.textContent !== text) caption.textContent = text;
  caption.hidden = screen.caption === undefined;
  const shownMarks = marksOf(screen, at, words).join(" · ");
  if (marks.textContent !== shownMarks) marks.textContent = shownMarks;
  const key = screen.cards.map((shown) => `${shown.card.cardId}@${String(shown.card.rev)}`).join(",");
  if (key !== shownCards) {
    shownCards = key;
    showCard(screen.cards[0]?.card);
  }
}

function showCard(card: DisplayCard | undefined): void {
  cardBox.replaceChildren();
  cardBox.hidden = card === undefined;
  if (card === undefined) return;
  const title = document.createElement("h2");
  title.id = "card-title";
  title.textContent = card.title;
  cardBox.append(title);
  if (card.body !== undefined) {
    const body = document.createElement("p");
    body.textContent = card.body;
    cardBox.append(body);
  }
  // A screen on the LAN is paired: it answers a question with a choice, and dismisses nothing (a card goes in its time).
  if (card.choices === undefined) return;
  const buttons = document.createElement("div");
  buttons.className = "choices";
  for (const choice of card.choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = choice.label;
    button.addEventListener("click", () => {
      const shown = screen.cards.find((entry) => entry.card.cardId === card.cardId);
      if (shown === undefined || !armed(shown, performance.now())) return;
      send({ type: "input", input: inputOf(screen, { action: "select", cardId: card.cardId, choiceId: choice.id }) });
    });
    buttons.append(button);
  }
  cardBox.append(buttons);
}

// Heard nothing for the liveness time while attached: the socket is closed, so the face sleeps and it attaches again.
setInterval(() => {
  if (attachedNow && socket?.readyState === WebSocket.OPEN && performance.now() - heardAt > LIVENESS_MS) socket.close();
}, LIVENESS_MS / 3);

pairForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const code = codeInput.value.replace(/\D/g, "");
  if (code.length !== 6) return;
  codeInput.value = "";
  refusedWith = undefined;
  const pair = { type: "pair", code } satisfies DisplayLanClientMessage;
  // One socket for every code typed: the owner counts its tries, and holds few sockets for screens.
  if (socket?.readyState === WebSocket.OPEN) {
    send(pair);
    return;
  }
  socket?.close();
  const opened = new WebSocket(socketUrl());
  socket = opened;
  opened.addEventListener("open", () => opened.send(JSON.stringify(pair)));
  opened.addEventListener("message", (event) => receive(JSON.parse(String(event.data)) as DisplayLanServerMessage));
  opened.addEventListener("close", () => {
    if (socket !== opened) return;
    socket = undefined;
    say(refusedWith ?? words.lost);
  });
});

const tapFace = () => {
  if (socket === undefined) return;
  send({ type: "input", input: inputOf(screen, { action: faceTap(screen) }) });
};
canvas.addEventListener("click", tapFace);
canvas.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  tapFace();
});

reducedMotion.addEventListener("change", () => {
  reducedMotionNow = reducedMotion.matches;
});

function size(): void {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * ratio);
  canvas.height = Math.round(canvas.clientHeight * ratio);
}
window.addEventListener("resize", size);
size();

let last = performance.now();
function frame(now: number): void {
  const stepped = faceStep(face, frameInputs(pending, reducedMotionNow), now - last);
  last = now;
  pending = {};
  reducedMotionNow = undefined;
  face = stepped.state;
  if (context !== null) drawFace(context, stepped.face, canvas.width, canvas.height, ink);
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
connect();

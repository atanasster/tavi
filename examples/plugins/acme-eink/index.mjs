import { createServer } from "node:http";

/**
 * An e-ink frame as one of Tavi's screens (docs/PLUGINS.md, "A screen"): a
 * panel that cannot draw the face, and polls for an image when it wakes. The
 * plugin is sent the scene, fitted to what its manifest declares and never
 * anything private, keeps what the frame should show now, and answers each
 * poll of `/frame.svg` with that picture: the agent's state in words, its mood
 * as a glyph, the last caption it may show while it lasts, and the marks.
 * Plain JavaScript with no imports but Node's own; its words are in its
 * language packs (`locales/en.json`, `locales/bg.json`).
 */

const WIDTH = 800;
const HEIGHT = 480;
/** What a frame wakes to see: drawn on its own, so it is only told what changed. */
export const INITIAL_VIEW = Object.freeze({
  attached: false,
  rev: -1,
  lifecycle: "idle",
  expression: "neutral",
  caption: undefined,
  status: undefined,
});

/**
 * `view` after `frame` arrived at `now` (ms). A frame at a rev already seen is
 * dropped; a scene is the whole of it. The caption is kept with when it ends,
 * so a poll after its lifetime does not show it (the owner's rule: everything
 * shown has a lifetime, and the screen lets it go, owner or no owner).
 */
export function take(view, frame, now) {
  const rev = frameRev(frame);
  const fresh = frame.type === "scene" ? frame.scene.epoch !== view.epoch || rev > view.rev : rev > view.rev;
  if (!fresh) return view;
  switch (frame.type) {
    case "scene": {
      const { scene } = frame;
      return {
        attached: true,
        epoch: scene.epoch,
        rev,
        lifecycle: scene.cue.lifecycle,
        expression: scene.cue.affect.expression,
        caption: scene.caption === undefined ? undefined : captionOf(scene.caption, now),
        status: scene.status === undefined ? undefined : { ...scene.status, at: now },
      };
    }
    case "cue":
      return { ...view, rev, lifecycle: frame.cue.lifecycle, expression: frame.cue.affect.expression };
    case "caption":
      return { ...view, rev, caption: captionOf(frame.caption, now) };
    case "status":
      return { ...view, rev, status: { ...frame.status, at: now } };
    case "clear":
      // The owner took the caption back (a sentence talked over before it sounded): it goes. A card's clear leaves it.
      return frame.clear.what === "card" ? { ...view, rev } : { ...view, rev, caption: undefined };
    default:
      return { ...view, rev };
  }
}

/** Let go by the owner: the frame says it is not connected, never a face that looks alive. */
export function letGo(view) {
  return { ...view, attached: false };
}

const frameRev = (frame) =>
  frame.type === "scene"
    ? frame.scene.rev
    : frame.type === "caption"
      ? frame.caption.rev
      : frame.type === "card"
        ? frame.card.rev
        : frame.type === "status"
          ? frame.status.rev
          : frame.type === "clear"
            ? frame.clear.rev
            : frame.rev;

const captionOf = (caption, now) => ({ text: caption.text, endsAt: now + caption.ttlMs });

/** The picture the frame shows at `now`, in `t`'s words (`ctx.t`). */
export function render(view, now, t) {
  const state = view.attached ? t(`state.${view.lifecycle}`) : t("state.away");
  const caption = view.attached && view.caption !== undefined && view.caption.endsAt > now ? view.caption.text : undefined;
  const marks = [];
  if (view.attached && view.status?.quiet === true) marks.push(t("mark.quiet"));
  const left = view.status?.timer === undefined ? 0 : view.status.at + view.status.timer.endsInMs - now;
  if (view.attached && left > 0) marks.push(t("mark.timer", { minutes: String(Math.ceil(left / 60_000)) }));
  const lines = caption === undefined ? [] : wrap(caption, 40, 4);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`,
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="#fff"/>`,
    `<g fill="none" stroke="#000" stroke-width="8" stroke-linecap="round">${glyph(view.attached ? view.expression : "away", view.lifecycle)}</g>`,
    `<text x="400" y="250" font-family="sans-serif" font-size="40" text-anchor="middle">${escape(state)}</text>`,
    ...lines.map(
      (line, index) =>
        `<text x="400" y="${String(320 + index * 38)}" font-family="sans-serif" font-size="30" text-anchor="middle">${escape(line)}</text>`,
    ),
    marks.length === 0
      ? ""
      : `<text x="780" y="40" font-family="sans-serif" font-size="24" text-anchor="end">${escape(marks.join(" · "))}</text>`,
    "</svg>",
  ].join("");
}

/** A face drawn once for each mood: two eyes and a mouth, closed eyes while it sleeps. */
function glyph(expression, lifecycle) {
  if (expression === "away" || lifecycle === "asleep") return '<path d="M330 110 h40 M430 110 h40"/><path d="M370 180 h60"/>';
  const eyes =
    expression === "surprised"
      ? '<circle cx="350" cy="110" r="18"/><circle cx="450" cy="110" r="18"/>'
      : '<circle cx="350" cy="110" r="10"/><circle cx="450" cy="110" r="10"/>';
  const brows =
    expression === "angry"
      ? '<path d="M325 75 l45 15 M475 75 l-45 15"/>'
      : expression === "sad"
        ? '<path d="M325 90 l45 -15 M475 90 l-45 -15"/>'
        : "";
  const mouth =
    expression === "happy" || expression === "relaxed"
      ? '<path d="M360 170 q40 30 80 0"/>'
      : expression === "sad"
        ? '<path d="M360 190 q40 -30 80 0"/>'
        : expression === "surprised"
          ? '<circle cx="400" cy="180" r="14"/>'
          : '<path d="M365 180 h70"/>';
  return eyes + brows + mouth;
}

/** At most `lines` lines of at most `columns` characters, cut at words; the owner already fitted it to them. */
function wrap(text, columns, lines) {
  const out = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (word === "") continue;
    const next = line === "" ? word : `${line} ${word}`;
    if (next.length <= columns) line = next;
    else {
      if (line !== "") out.push(line);
      line = word.slice(0, columns);
    }
    if (out.length === lines) return out;
  }
  if (line !== "" && out.length < lines) out.push(line);
  return out;
}

const escape = (text) => text.replace(/[&<>"]/g, (character) => `&#${String(character.charCodeAt(0))};`);

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

let view = INITIAL_VIEW;
/** Closes the poll server: set by `start`, run when the plugin stops. */
let server;

export function register(ctx) {
  ctx.provideDisplay({
    frame: (frame) => {
      view = take(view, frame, Date.now());
    },
    closed: () => {
      view = letGo(view);
    },
  });
}

export async function start(ctx) {
  const port = typeof ctx.config.port === "number" ? ctx.config.port : 8791;
  const host = typeof ctx.config.host === "string" && ctx.config.host !== "" ? ctx.config.host : "127.0.0.1";
  // A credential setting: its value is read through `secret`, never kept in the settings.
  const token = (await ctx.secret("token")) || undefined;
  // With a token, the picture is at /<token>/frame.svg: a guess at the address on the network shows nothing.
  const path = token === undefined ? "/frame.svg" : `/${encodeURIComponent(token)}/frame.svg`;
  if (token === undefined && !LOOPBACK.has(host))
    ctx.log.warn("the frame's picture is open to anyone on the network: set a token", { host });
  server = createServer((request, response) => {
    if (request.method !== "GET" || request.url?.split("?")[0] !== path) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
    response.end(render(view, Date.now(), ctx.t));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const bound = server.address();
  ctx.log.info("the e-ink frame polls this address", {
    url: `http://${host}:${String(typeof bound === "object" && bound !== null ? bound.port : port)}${token === undefined ? path : "/<token>/frame.svg"}`,
  });
  ctx.signal.addEventListener("abort", () => server?.close(), { once: true });
}

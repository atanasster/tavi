import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { LOCALE_NAMES } from "@tavi/contracts/i18n";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "./support/process.js";

/**
 * The web canvas's bundle budget: its first load (the entry chunk `index.html`
 * loads, the chunks it modulepreloads and the stylesheets it links) and all of
 * its JavaScript, gzipped, as `apps/ui/scripts/analyze.mjs` measures the build
 * in `apps/ui/dist`. A dependency or a static import that grows the first load
 * fails here rather than in someone's browser.
 *
 * Each budget is about 15% over the size measured when it was set (first load
 * 341 KiB: entry 313 KiB plus its stylesheet 28 KiB; all JavaScript 680 KiB;
 * on 2026-10-29), raised on 2026-11-22 for languages: the English catalogue
 * (every word the canvas says, which views used to carry inline in their own,
 * often lazy, chunks) is in the first load, about 75 KiB, and the Bulgarian one
 * is a chunk of its own, about 90 KiB, fetched only when Bulgarian is chosen
 * (first load then 437 KiB, all JavaScript 901 KiB), and the first load's by 15 KiB on 2026-12-24
 * for the words of a household: signing in, joining from a link and who lives here (first load
 * then 502 KiB; the pages themselves are chunks of their own), and all JavaScript's by 20 KiB the same day, for those
 * pages (people, devices, the addresses Tavi opens from, sharing a chat) and their words in both languages (then 1046 KiB).
 * On 2026-12-25 the first load's was raised by 10 KiB and all JavaScript's by 35 KiB for the home's own boards: finding one,
 * proving its code and saying what it is to be, with the reader of its label's QR code, a chunk of its own of 16 KiB that is
 * fetched when a label is scanned (first load then 517 KiB, all JavaScript 1080 KiB). On 2026-12-26 by 5 KiB
 * and 10 KiB, for chats that write to each other and to devices, and what a page says of them (then 525 KiB and 1095 KiB),
 * and the same day by 5 KiB and 15 KiB, for bringing a device in from its code to its name in one window, and saying on every
 * page that one asks to be added (then 532 KiB and 1110 KiB). On 2026-12-28 the first load's by 5 KiB, for a conversation
 * that draws each turn's steps and the agents it started where they happened, which were views of their own before, and the
 * chat panel's Setup (then 538 KiB; the panel's Files tab is a chunk of its own),
 * and the same day by 5 KiB more, for the words of what a device measures: its room, what is comfortable there, and a reading
 * put right (then 541 KiB), and all JavaScript's by 5 KiB, for saying of each kind of reading when a device's screen shows it
 * (then 1120 KiB). The same day both by 5 KiB, for a device's doors, alarms and presence sensors: their kinds and what is said
 * of each, also when it is not heard, and what is asked before a board whose alarm sounds is taken out (then 547 KiB and
 * 1126 KiB). On 2026-12-29 the first load's by 5 KiB and all JavaScript's by 10 KiB, for the words of Settings' overview and
 * of its search: one line on each page, and what else people call a setting, in both languages (then 552 KiB and 1136 KiB), and all
 * JavaScript's by 5 KiB the same day, for a page for each app and each person, and a sheet that adds an app only once it is
 * agreed to (then 1141 KiB), and by 5 KiB more, for a sentence for what each saved permission lets Tavi do, in both
 * languages (then 1146 KiB), and by 5 KiB more, for a page for each connection to a provider and one for a channel's rooms, where
 * what was typed by its id is picked by its name (then 1152 KiB). The first load's by 5 KiB the same day, for finding the number on
 * a device's screen among three: what is said at each step of it (then 556 KiB, and 1154 KiB in all). All JavaScript's by 5 KiB
 * the same day, for whose a device is, chosen on its page and as it is let in (then 1157 KiB).
 * On 2026-12-30 the first load's by 25 KiB and all JavaScript's by 55 KiB, for the list beside the chat: sections by who is in
 * a chat, devices in it with what they measure, a menu on every row, and their words; its less used parts (a device's views, a
 * chat's name and icon, a chat with a purpose, arranging the list, a section's page) are chunks of their own. Setup's
 * first questions and a model at home came the same day (first load then 580 KiB, all JavaScript 1206 KiB).
 * The same day all JavaScript's by 5 KiB more, for why a light or a plug is not added or not switched, in both languages (then
 * 1217 KiB). On 2026-12-31 the first load's by 5 KiB and all JavaScript's by 20 KiB, for adding a light or a plug: each thing it asks,
 * each stage, what is likely where one fails, what other apps have a person press, and the rooms' switches, in both languages; the
 * window itself is a chunk of its own (then 589 KiB and 1235 KiB). The same day by 5 KiB and 10 KiB, for a home's Home Assistant:
 * signing in to it, the list of what it brings with a tick and a room each, and their words in both languages (then 591 KiB and
 * 1242 KiB). On 2027-01-01 by 5 KiB and 15 KiB, for what an answer was about of the home: a chat's turns keep it and the page
 * checks it as it reads them, and its words in both languages; the card that draws it, with its controls, a reading's last day
 * and what reads the home for them, is a chunk of its own (then 597 KiB and 1261 KiB). The same day all JavaScript's by 5 KiB
 * more, for one card of a light or a plug in a chat and in Settings: its head with the switch and how bright it is, its rows,
 * and what a press did; the card is a chunk of its own, which both fetch (then 599 KiB and 1266 KiB).
 * To re-measure: `pnpm --filter @tavi/canvas analyze` prints every
 * chunk's size; raise a budget only for growth that is meant, and say what it
 * bought in the commit.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/ui/dist");
const built = existsSync(join(dist, "index.html"));
if (!built && process.env["CI"]) {
  // In CI a missing build is a failure, not a skip: a skipped budget would leave the run green.
  throw new Error(`web bundle budget: ${dist} has no build in CI; build @tavi/canvas before this suite`);
}
if (!built) {
  // Said, not silent: a budget that does not run should be visible in the suite's output.
  console.warn(`web bundle budget skipped: ${dist} has no build; run \`pnpm run build\` (or \`pnpm --filter @tavi/canvas build\`)`);
}

const KIB = 1024;
const FIRST_LOAD_GZIP_BUDGET = 600 * KIB;
const TOTAL_JS_GZIP_BUDGET = 1270 * KIB;

interface BundleReport {
  readonly entry: string;
  readonly firstLoad: readonly string[];
  readonly firstLoadGzip: number;
  readonly totalJsGzip: number;
}

describe.skipIf(!built)("web canvas bundle budget", () => {
  // Measured in a hook, not while the suite is collected: a skipped suite's body still runs.
  let report: BundleReport;
  beforeAll(() => {
    report = JSON.parse(
      run(process.execPath, [join(root, "apps/ui/scripts/analyze.mjs"), "--json"], { encoding: "utf8", cwd: root }),
    ) as BundleReport;
  });

  it("keeps the first load within its gzipped budget", () => {
    const said = `${report.firstLoad.join(" + ")} is ${(report.firstLoadGzip / KIB).toFixed(1)} KiB gzipped`;
    expect(report.firstLoad, said).toContain(report.entry);
    expect(report.firstLoadGzip, said).toBeGreaterThan(0);
    expect(report.firstLoadGzip, said).toBeLessThanOrEqual(FIRST_LOAD_GZIP_BUDGET);
  });

  it("keeps all of the canvas's JavaScript within its gzipped budget", () => {
    expect(report.totalJsGzip, `all JavaScript is ${(report.totalJsGzip / KIB).toFixed(1)} KiB gzipped`).toBeLessThanOrEqual(
      TOTAL_JS_GZIP_BUDGET,
    );
  });

  it("keeps every other language's words out of the first load", () => {
    // The first load speaks English; a language's catalogue (ui and core) is a chunk fetched only when it is chosen.
    // The language picker's own names ("Български") are the one exception, so Cyrillic is a fair probe for Bulgarian.
    const names = new Set(Object.values(LOCALE_NAMES));
    const stray = report.firstLoad
      .filter((file) => file.endsWith(".js"))
      .flatMap((file) =>
        [...readFileSync(join(dist, "assets", file), "utf8").matchAll(/\p{Script=Cyrillic}[\p{Script=Cyrillic}\s\p{P}]*/gu)]
          .map((match) => match[0].trim())
          .filter((run) => !names.has(run))
          .map((run) => `${file}: ${run.slice(0, 60)}`),
      );
    expect(stray, "Bulgarian words in the first load: import the bg catalogue lazily").toEqual([]);
  });
});

/**
 * The face page a screen on the network opens (`/display/`), built apart from the canvas (`vite.display.config.ts`):
 * everything it loads, gzipped, within 10 KiB, and none of the canvas's React. Measured at 6.8 KiB when it was set.
 */
const FACE_PAGE_GZIP_BUDGET = 10 * KIB;
const facePage = join(dist, "display");

describe.skipIf(!built)("the face page's budget", () => {
  it("loads within 10 KiB gzipped, with no React", () => {
    const assets = readdirSync(join(facePage, "assets"));
    const files = [join(facePage, "index.html"), ...assets.map((name) => join(facePage, "assets", name))];
    const gzipped = files.reduce((total, file) => total + gzipSync(readFileSync(file)).byteLength, 0);
    expect(gzipped, `the face page is ${(gzipped / KIB).toFixed(1)} KiB gzipped`).toBeLessThanOrEqual(FACE_PAGE_GZIP_BUDGET);
    for (const name of assets.filter((file) => file.endsWith(".js")))
      expect(readFileSync(join(facePage, "assets", name), "utf8"), name).not.toMatch(
        /react\.(?:production|development)|__SECRET_INTERNALS/,
      );
  });
});

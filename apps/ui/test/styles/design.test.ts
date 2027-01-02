import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DOCKED_MIN_WIDTH, PHONE_MAX_WIDTH, PHONE_QUERY, SHORT_MAX_HEIGHT, WIDE_MIN_WIDTH } from "../../src/lib/breakpoints.js";
import { canvasCss, stylesheet } from "../css.js";

/**
 * The design rules the canvas takes from ai-finance (`docs/brand.md`): an
 * icon is drawn SVG in the current colour, never an emoji or a glyph whose
 * font the platform picks; a surface is one colour, never a gradient; and
 * every colour is a token in `styles/tokens.css`, so a theme is one edit.
 */
const root = join(import.meta.dirname, "..", "..", "src");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
const sources = files(root);
const read = (path: string) => readFileSync(path, "utf8");

describe("the canvas keeps ai-finance's design rules", () => {
  it("sizes a form's long text to what it holds, up to a limit, so none of it is cut off", () => {
    const rule = /\.settings-fields > label > textarea \{[^}]*\}/.exec(canvasCss())?.[0];
    expect(rule).toContain("field-sizing: content");
    expect(rule).toContain("max-height: var(--height-scroll-sm)");
  });

  it("draws a form's refusal as a refusal: `.settings-fields p` would make it help text", () => {
    expect(/\.settings-fields \.failure \{[^}]*\}/.exec(canvasCss())?.[0]).toContain("color: hsl(var(--destructive))");
  });

  it("says beside each tick what it is for, where a table has no room for its columns", () => {
    const narrow = /@container \(max-width: 560px\) \{([\s\S]*?)\n\}/.exec(read(join(root, "styles/setting-rows.css")))?.[1];
    expect(/\.tick-table thead \{([^}]*)\}/.exec(narrow ?? "")?.[1]).toContain("display: none");
    expect(/\.tick-words \{([^}]*)\}/.exec(narrow ?? "")?.[1]).toContain("display: inline");
  });

  it("turns a setting on and off with a switch, never a bare tick, on every page of Settings and in its dialogs", () => {
    const pages = ["features/settings", "features/apps"].flatMap((folder) => files(join(root, folder)));
    expect(pages.filter((path) => read(path).includes('type="checkbox"'))).toEqual([]);
  });

  it("keeps the panel's button away from the open chats on a phone, and the routes' names on one row", () => {
    const phone = [...canvasCss().matchAll(/@media \(--phone\) \{([\s\S]*?)\n\}/g)].map((match) => match[1] ?? "").join("\n");
    expect(/\.body:has\(> \.sidebar:not\(\.center-nav\)\) > \.chat-panel-rail \{([^}]*)\}/.exec(phone)?.[1]).toContain("display: none");
    const views = /\n {2}\.views \{([^}]*)\}/.exec(phone)?.[1];
    expect(views).toContain("flex-wrap: nowrap");
    expect(views).toContain("overflow-x: auto");
  });

  it("keeps a pull past the top of the chat, or of the open chats, from reloading the page on a phone", () => {
    const phone = [...canvasCss().matchAll(/@media \(--phone\) \{([\s\S]*?)\n\}/g)].map((match) => match[1] ?? "").join("\n");
    for (const scrolled of [/\n {2}\.runs \{([^}]*)\}/, /\n {2}\.sidebar:not\(\.center-nav\) > \.sidebar-body \{([^}]*)\}/])
      expect(scrolled.exec(phone)?.[1]).toContain("overscroll-behavior-y: contain");
  });

  it("wraps a failed tool call's message rather than scrolling it out of sight in a box no keyboard can reach", () => {
    const rule = /\.tool \.failure,\n\.tools > \.failure \{[^}]*\}/.exec(canvasCss())?.[0];
    expect(rule).toContain("white-space: pre-wrap");
    expect(rule).toContain("overflow-wrap: anywhere");
    expect(rule).not.toContain("overflow-x");
  });

  it("keeps a page scroller's scrollbar room, so its centred column sits still between a short page and a long one (Mac mini UI check)", () => {
    // A rule may name the page alone or in a shared selector list (`.center,\n.ideas-page {`).
    const css = canvasCss().replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/\n([^{}\s][^{}]*)\{([^}]*)\}/g)].map(([, selectors, body]) => ({
      selectors: selectors!.split(",").map((part) => part.trim()),
      body: body!,
    }));
    for (const selector of [".settings", ".center", ".ideas-page", ".welcome-page", ".runs"]) {
      const bodies = rules.filter((rule) => rule.selectors.includes(selector)).map((rule) => rule.body);
      expect(bodies.join(""), selector).toContain("scrollbar-gutter: stable");
    }
  });

  it("draws no emoji and no glyph icons", () => {
    // Emoji, and the dingbats, carets and triangles the old icons were set in.
    // An arrow in a sentence ("turn → tool") is punctuation and is not caught.
    const glyphs = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2303}\u{2304}\u{25B8}\u{25BE}]/u;
    const offenders = sources.filter((path) => /\.(tsx?|css)$/.test(path)).filter((path) => glyphs.test(read(path)));
    expect(offenders.map((path) => path.slice(root.length + 1))).toEqual([]);
  });

  it("paints no gradient", () => {
    const offenders = sources.filter((path) => path.endsWith(".css")).filter((path) => /gradient\(/.test(read(path)));
    expect(offenders).toEqual([]);
  });

  it("names every colour through a token", () => {
    // A literal colour outside the token block is a theme that will not follow.
    const literal = /#[0-9a-f]{3,8}\b|\brgb\((?!\s*0 0 0)/i;
    const offenders = sources
      .filter((path) => path.endsWith(".css"))
      .flatMap((path) =>
        read(path)
          .split("\n")
          .map((line, index) => ({ path, line, index })),
      )
      .filter(({ line }) => literal.test(line) && !line.includes("box-shadow") && !line.includes("--shadow"));
    expect(offenders.map(({ path, index }) => `${path.slice(root.length + 1)}:${index + 1}`)).toEqual([]);
  });

  it("draws hairlines through the --line-* tokens", () => {
    // `hsl(var(--border) / N%)` outside the token block is a divider strength
    // the scale does not know about.
    const offenders = sources
      .filter((path) => path.endsWith(".css"))
      .flatMap((path) =>
        read(path)
          .split("\n")
          .map((line, index) => ({ path, line, index })),
      )
      .filter(({ line }) => /hsl\(var\(--border\) \/ \d+%\)/.test(line) && !line.trim().startsWith("--line"));
    expect(offenders.map(({ path, index, line }) => `${path.slice(root.length + 1)}:${index + 1} ${line.trim()}`)).toEqual([]);
  });

  it("pairs every dark token with a light one", () => {
    const css = stylesheet("tokens.css");
    const blocks = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map(
      (match) => new Set([...match[1]!.matchAll(/--([a-z0-9-]+):/g)].map((token) => token[1])),
    );
    const [light, dark] = blocks;
    expect(light).toBeDefined();
    expect(dark).toBeDefined();
    for (const token of dark!) expect(light!.has(token), `--${token} is dark-only`).toBe(true);
  });
});

describe("a need's stripe is seen", () => {
  /** WCAG relative luminance of an `H S% L%` token. */
  const luminance = (token: string): number => {
    const [h, s, l] = token
      .trim()
      .split(/\s+/)
      .map((part) => Number.parseFloat(part)) as [number, number, number];
    const sat = s / 100;
    const light = l / 100;
    const a = sat * Math.min(light, 1 - light);
    const channel = (n: number) => {
      const k = (n + h / 30) % 12;
      const value = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
  };
  const ratio = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (high + 0.05) / (low + 0.05);
  };
  it("keeps the warning stripe at least 3:1 against a card, light and dark", () => {
    const css = stylesheet("tokens.css");
    const blocks = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((match) =>
      Object.fromEntries([...match[1]!.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((token) => [token[1], token[2]])),
    );
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const tokens of blocks.slice(0, 2)) {
      expect(ratio(tokens["warning"] ?? "", tokens["card"] ?? "")).toBeGreaterThanOrEqual(3);
    }
  });
});

it("styles every part of the question card, with phone-sized targets", () => {
  const css = canvasCss();
  for (const part of [
    ".need-meta",
    ".need-context",
    ".need-options",
    ".need-option",
    ".need-own",
    ".need-footer",
    ".need-undo",
    ".need-receipt",
  ]) {
    expect(css, part).toMatch(new RegExp(`${part.replace(".", "\\.")}[\\s,{:]`));
  }
  // On a phone an option row is a thumb's height; a small button keeps its look (its touch room is invisible).
  const phone = [...css.matchAll(/@media \(--phone\) \{([\s\S]*?)\n\}/g)].map((match) => match[1] ?? "").join("\n");
  expect(phone).toMatch(/\.need-option \{\s*min-height: var\(--size-touch-row\);/);
  expect(phone).not.toMatch(/\.button-sm[^{]*\{\s*min-height: var\(--size-touch\);/);
  expect(stylesheet("tokens.css")).toMatch(/--size-touch: 44px;/);
  expect(stylesheet("tokens.css")).toMatch(/--size-touch-row: 48px;/);
});

describe("a recurring row's switch on a phone", () => {
  it("keeps its look, with a touch target's height and width around it", () => {
    const phone = [...stylesheet("schedule.css").matchAll(/@media \(--phone\) \{([\s\S]*?)\n\}/g)]
      .map((match) => match[1] ?? "")
      .join("\n");
    const area = /\.switch::before \{([^}]*)\}/.exec(phone)?.[1] ?? "";
    expect(area).toMatch(/position: absolute;/);
    expect(area).toMatch(/width: max\(100%, var\(--size-touch\)\);/);
    expect(area).toMatch(/height: var\(--size-touch\);/);
  });
});

describe("a control's text is the size of the text it sits in", () => {
  const rule = (selector: string) => new RegExp(`\\n${selector} \\{([^}]*)\\}`).exec(stylesheet("controls.css"))?.[1] ?? "";

  it("sizes a button, a field and a menu option by the control tokens, not the page's", () => {
    expect(rule("button")).toContain("font-size: var(--text-control);");
    expect(rule("\\.button-sm")).toContain("font-size: var(--text-control-sm);");
    expect(rule("\\.select-option")).toContain("font-size: var(--text-control);");
    expect(stylesheet("controls.css")).toMatch(/:where\(input:not[^{]*\{[^}]*font-size: var\(--text-control\);/);
  });

  it("marks the option and the menu's entry that the keyboard is on, with a tint and a ring", () => {
    const marked =
      /\n\.select-option\[data-highlighted\],\n\.row-menu-item:hover,\n\.row-menu-item:focus-visible \{([^}]*)\}/.exec(
        stylesheet("controls.css"),
      )?.[1] ?? "";
    expect(marked).toContain("background: hsl(var(--accent));");
    expect(marked).toContain("outline-color: hsl(var(--ring));");
  });

  it("makes a field exactly as tall as the button beside it", () => {
    expect(stylesheet("tokens.css")).toContain("--field-height: var(--control-height);");
  });

  it("never lets a field take its block's font back (`font: inherit` beat the field's size, and a field grew past its button)", () => {
    const css = canvasCss().replace(/\/\*[\s\S]*?\*\//g, "");
    const offenders = [...css.matchAll(/\n([^{}\n@][^{}]*)\{([^}]*)\}/g)]
      .filter(([, selectors, body]) => /\b(input|textarea|select)\b/.test(selectors!) && /\bfont: inherit;/.test(body!))
      .map(([, selectors]) => selectors!.trim());
    expect(offenders).toEqual([]);
  });

  it("types into a field at 16px on a touch screen, where iOS zooms into a smaller one, and gives a button a touch target's room", () => {
    const touch = /@media \(hover: none\) and \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(stylesheet("controls.css"))?.[1] ?? "";
    expect(touch).toMatch(/textarea \{\s*font-size: var\(--text-lg\);/);
    expect(touch).toMatch(/::after \{[^}]*inset: min\(0px, calc\(50% - var\(--size-touch\) \/ 2\)\);/);
    expect(stylesheet("tokens.css")).toContain("--text-lg: 16px;");
  });
});

describe("the header's Keyboard button", () => {
  it("leaves a touch screen and a phone-width window, where it would take a row of its own", () => {
    expect(stylesheet("dialogs.css")).toMatch(/@media \(hover: none\) and \(pointer: coarse\) \{\s*\.bar-keys \{\s*display: none;/);
    expect(stylesheet("dialogs.css")).toMatch(/@media \(--phone\) \{\s*\.bar-keys \{\s*display: none;/);
  });
});

describe("the layout's breakpoints are one set of numbers", () => {
  // `breakpoints.css` names each step once as `@custom-media`, which Lightning
  // CSS writes out at build time; this holds the definitions to
  // `breakpoints.ts`, which the script reads, and every other query to a name.
  const defined = new Map(
    [...stylesheet("breakpoints.css").matchAll(/@custom-media (--[a-z-]+) ([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]),
  );
  const queries = [
    ...canvasCss()
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/@media ([^{]+)\{/g),
  ].map((match) => match[1]!.trim());

  it("defines the steps from breakpoints.ts", () => {
    expect(Object.fromEntries(defined)).toEqual({
      "--phone": PHONE_QUERY,
      "--overlay": `(min-width: ${PHONE_MAX_WIDTH + 1}px) and (max-width: ${DOCKED_MIN_WIDTH - 1}px)`,
      "--undocked": `(max-width: ${DOCKED_MIN_WIDTH - 1}px)`,
      "--wide": `(min-width: ${WIDE_MIN_WIDTH}px)`,
      "--short": `(max-height: ${SHORT_MAX_HEIGHT}px)`,
    });
    expect(PHONE_QUERY).toBe(`(max-width: ${PHONE_MAX_WIDTH}px)`);
  });

  it("gives a short window's height to the transcript, and a phone's whole page to its open Chats", () => {
    const short = (name: string) => stylesheet(name).slice(stylesheet(name).indexOf("@media (--short)"));
    expect(short("composer.css")).toMatch(/\.composer textarea \{\s*flex: 1 1 0;\s*width: auto;\s*min-height: var\(--control-height\);/);
    expect(short("composer.css")).toMatch(/\.composer-hint \{\s*display: none;/);
    // Hidden, not gone: a chat that was scrolled is where it was once the list is folded.
    expect(stylesheet("strip.css")).toMatch(/\.body:has\(> \.sidebar:not\(\.center-nav\)\) > \.main \{[^}]*visibility: hidden;/);
    // The Center's nav is a strip of tabs over its page, which stays.
    expect(stylesheet("strip.css")).not.toMatch(/\.body:has\(> \.sidebar\) /);
  });

  it("states a width only in breakpoints.css", () => {
    // Every other query is one named step, or a feature query (hover, pointer,
    // colour scheme, motion, forced colours) that names no size.
    const steps = new Set([...defined.keys()].map((name) => `(${name})`));
    const named = queries.filter((query) => query.includes("(--"));
    expect(named.length).toBeGreaterThan(0);
    for (const query of named) expect(steps.has(query), query).toBe(true);
    for (const query of queries.filter((query) => !steps.has(query))) expect(query).not.toMatch(/width|height|aspect-ratio|resolution/);
    // Each step is used; one no query names is a breakpoint the layout lost.
    for (const step of steps) expect(queries, step).toContain(step);
  });

  it("defines the breakpoints before the first stylesheet that reads them", () => {
    const index = stylesheet("index.css");
    expect(index.indexOf('@import "./breakpoints.css";')).toBeGreaterThan(-1);
    expect(index.indexOf('@import "./breakpoints.css";')).toBeLessThan(index.indexOf('@import "./controls.css";'));
  });
});

describe("a table cell stays a cell", () => {
  it("sets no display on a class a <td> or <th> carries, so its row's border runs the whole row", () => {
    const cellClasses = new Set(
      sources
        .filter((path) => path.endsWith(".tsx"))
        .flatMap((path) => [...read(path).matchAll(/<t[dh] className="([^"]+)"/g)].flatMap((match) => (match[1] ?? "").split(/\s+/))),
    );
    const offenders = [...canvasCss().matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /(^|[;\s])display\s*:/.test(body ?? ""))
      .map(([, selector]) => (selector ?? "").trim())
      .filter((selector) => selector.split(",").some((one) => [...cellClasses].some((name) => one.trim().endsWith(`.${name}`))));
    expect(offenders).toEqual([]);
  });
});

describe("a radio or checkbox keeps its own size", () => {
  it("widens no radio or checkbox to its column in the shared forms (.field, .settings-fields): their stretch leaves them out", () => {
    const offenders = [
      ...canvasCss()
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .matchAll(/([^{}]+)\{([^{}]*)\}/g),
    ]
      .filter(([, , body]) => /(^|[;\s])width\s*:\s*100%/.test(body ?? ""))
      .flatMap(([, selector]) => (selector ?? "").split(",").map((one) => one.trim()))
      // A selector that ends on every input of the shared form layouts and does not leave out radios and checkboxes.
      .filter(
        (one) =>
          /^\.(?:field|settings-fields) input(?::[a-z-]+(?:\([^)]*\))?)*$/.test(one) &&
          !(one.includes('[type="radio"]') && one.includes('[type="checkbox"]')),
      );
    expect(offenders).toEqual([]);
  });
});

describe("a checkbox with a description in a settings form", () => {
  it("puts the description on its own line, so the label is never squeezed to a word a line (This is me)", () => {
    const css = canvasCss();
    expect(/\.settings-fields > label:has\(input\[type="checkbox"\]\)\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/flex-wrap:\s*wrap/);
    expect(/\.settings-fields > label:has\(input\[type="checkbox"\]\) > \.settings-description\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(
      /flex-basis:\s*100%/,
    );
  });
});

describe("an idea card's ⋯ menu", () => {
  it("draws its items as the row menu's, at the left, a two-line one too", () => {
    const rule = /\.idea-menu-panel \.row-menu-item\s*\{([^}]*)\}/.exec(canvasCss())?.[1] ?? "";
    expect(rule).toMatch(/justify-content:\s*flex-start/);
    const item = /\n\.row-menu-item\s*\{([^}]*)\}/.exec(canvasCss())?.[1] ?? "";
    expect(item).toMatch(/text-align:\s*left/);
    expect(item).toMatch(/justify-content:\s*flex-start/);
    // As wide as the menu: a button is otherwise as wide as its words, in the middle.
    expect(item).toMatch(/align-self:\s*stretch/);
    expect(item).toMatch(/font-size:\s*var\(--text-control\)/);
  });
});

describe("a setting's field to type in", () => {
  it("keeps Save on the field's line, and in a dialog stands under its words as wide as the row", () => {
    const css = canvasCss();
    // The step that a form's buttons stand clear of its last field is for a form laid out top to bottom: beside a field it
    // would set Save lower than the field.
    expect(css).toMatch(
      /\n:is\(form:not\(\.actions, \.cluster, \.setting-control\), \.form, fieldset, \.stack, \.field\):not\(\.settings-fields\)/,
    );
    const rule = (selector: RegExp): string => selector.exec(css)?.[1] ?? "";
    expect(rule(/\n\.modal-content \.setting-row:has\(> \.setting-text\) \{([^}]*)\}/)).toContain("flex-direction: column");
    expect(rule(/\n\.modal-content \.setting-row > \.setting-text \{([^}]*)\}/)).toContain("max-width: none");
  });
});

describe("what is round", () => {
  it("is a dot, a count, a bar's thumb or a grip, and no control or chip", () => {
    // A control or a chip has a button's small corners: a pill among them reads as another kind of thing.
    const rules = canvasCss().replace(/\/\*[\s\S]*?\*\//g, "");
    const round = [...rules.matchAll(/\n([^{}\n][^{}]*?) \{[^}]*var\(--radius-full\)[^}]*\}/g)].map((match) => (match[1] ?? "").trim());
    expect(round.sort()).toEqual(
      [
        ".chat-panel-count",
        ".chat-panel-grip::before",
        ".password-length",
        ".status-dot",
        ".view-count",
        "::-webkit-scrollbar-thumb",
      ].sort(),
    );
  });
});

describe("what a chat shows of the home", () => {
  it("gives every control of its card the least target a pointer is promised, and the card a button's small corners", () => {
    const css = canvasCss();
    const rule = (selector: RegExp): string => selector.exec(css)?.[1] ?? "";
    expect(css).toMatch(/--control-height-xs: 24px;/);
    // A switch is drawn smaller than that, with the target around it; a colour, a slider and the link are that tall themselves.
    expect(rule(/\n\.switch::before \{([^}]*)\}/)).toContain("var(--control-height-xs)");
    expect(rule(/\n\.swatch \{([^}]*)\}/)).toContain("min-height: var(--control-height-xs)");
    expect(rule(/\n\.swatch \{([^}]*)\}/)).toContain("min-width: var(--control-height-xs)");
    expect(rule(/\n\.slider > input \{([^}]*)\}/)).toContain("min-height: var(--control-height-xs)");
    expect(rule(/\n\.home-card-way \{([^}]*)\}/)).toContain("min-height: var(--control-height-xs)");
    expect(css).toMatch(/--size-switch-width: 34px;/);
    expect(rule(/\n\.home-card \{([^}]*)\}/)).toContain("border-radius: var(--radius-sm)");
  });

  it("puts its things side by side as cards where there is room for them, and under each other where there is not", () => {
    const css = canvasCss();
    const things = /\n\.shown-home-things \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(things).toContain("grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--width-home-card-min)), 1fr))");
    // Each its own height: a short card is not stretched to the tallest beside it.
    expect(things).toContain("align-items: start");
    expect(/\n\.home-card \{([^}]*)\}/.exec(css)?.[1]).toContain("max-width: var(--width-home-card-max)");
    expect(css).toMatch(/--width-home-card-min: 18rem;/);
    expect(css).toMatch(/--width-home-card-max: 26rem;/);
  });

  it("lays a card's rows in three columns, the values in one of a fixed width with figures of one width, and a row as tall as a finger needs", () => {
    const css = canvasCss();
    const rule = (selector: RegExp): string => selector.exec(css)?.[1] ?? "";
    expect(rule(/\n\.home-card-rows \{([^}]*)\}/)).toContain(
      "grid-template-columns: fit-content(40%) minmax(0, 1fr) var(--width-home-value)",
    );
    const row = rule(/\n\.home-card-rows > \.setting-row \{([^}]*)\}/);
    expect(row).toContain("grid-template-columns: subgrid");
    expect(row).toContain("min-height: var(--size-touch)");
    expect(rule(/\n\.home-card-head \{([^}]*)\}/)).toContain("min-height: var(--size-touch)");
    // One style of value: a reading's as a slider's, in the ink of a name.
    const value = rule(
      /\n\.home-card-rows \.setting-row > \.setting-value,\n\.home-card-rows \.setting-slider > span:last-child \{([^}]*)\}/,
    );
    expect(value).toContain("font-variant-numeric: tabular-nums");
    expect(value).toContain("color: hsl(var(--foreground))");
    // Red is for what was not done alone.
    expect(rule(/\n\.home-card-wrong \{([^}]*)\}/)).toContain("color: hsl(var(--destructive))");
    expect(rule(/\n\.home-card-line \{([^}]*)\}/)).toContain("color: hsl(var(--muted-foreground))");
    // The line that says what a press came to is there before it has words, so that they are heard when they come.
    expect(css).not.toMatch(/\.home-card-line[^{]*\{[^}]*display: none/);
  });

  it("keeps a switch what it is under a pointer, so that one that is off does not look gone", () => {
    const css = canvasCss();
    const rule = (selector: RegExp): string => selector.exec(css)?.[1] ?? "";
    // A button's own hover paints the page's pale fill: over an off switch that is the card's own colour, nearly.
    const off = /background: hsl\(var\(--border\)\)/;
    expect(rule(/\n\.switch \{([^}]*)\}/)).toMatch(off);
    expect(rule(/\n\.switch:hover:enabled \{([^}]*)\}/)).toMatch(off);
    expect(rule(/\n\.switch\[aria-checked="true"\]:hover:enabled \{([^}]*)\}/)).toContain("hsl(var(--primary)");
    expect(rule(/\n\.swatch:hover:enabled \{([^}]*)\}/)).toContain("background: var(--swatch)");
  });

  it("draws a slider's track itself, with a thumb of a button's corners, and none where nobody has said an amount", () => {
    const css = canvasCss();
    // On a phone it goes under its words, as wide as they are, as a field does.
    const phone = css.slice(css.indexOf("/* On a phone what does not fit beside the words goes under them"));
    expect(phone).toMatch(
      /\.setting-row:has\(> \.setting-control > :is\(\.select-trigger, input, \.slider\)\) \{\s*flex-direction: column/,
    );
    expect(phone).toMatch(/:is\(\.select-trigger, input, \.slider\)\) > \.setting-control \{\s*max-width: none/);
    // Forced colours give every thumb the ink of a button, the one over steps of colour too.
    expect(css).toMatch(
      /@media \(forced-colors: active\) \{\s*\.slider,\s*\.setting-slider-steps > \.slider \{\s*--slider-thumb: ButtonText/,
    );
    const rule = (selector: RegExp): string => selector.exec(css)?.[1] ?? "";
    expect(rule(/\n\.slider > input \{([^}]*)\}/)).toContain("appearance: none");
    expect(rule(/\n\.slider-track \{([^}]*)\}/)).toContain("height: var(--size-slider-track)");
    expect(rule(/\n\.slider-fill \{([^}]*)\}/)).toContain("var(--slider-along)");
    expect(rule(/\n\.slider:has\(> input:disabled\) > \.slider-track \{([^}]*)\}/)).toContain("opacity: var(--opacity-disabled)");
    for (const thumb of [/\n\.slider > input::-webkit-slider-thumb \{([^}]*)\}/, /\n\.slider > input::-moz-range-thumb \{([^}]*)\}/]) {
      expect(rule(thumb)).toContain("border-radius: var(--radius-sm)");
      expect(rule(thumb)).toContain("width: var(--size-slider-thumb)");
    }
    expect(rule(/\n\.setting-slider-unsaid > \.slider > input::-webkit-slider-thumb \{([^}]*)\}/)).toContain("opacity: 0");
    expect(rule(/\n\.setting-slider-unsaid > \.slider > input::-moz-range-thumb \{([^}]*)\}/)).toContain("opacity: 0");
    expect(css).toMatch(/--size-slider-thumb: 16px;/);
  });

  it("gives a finger targets of its own size at a switch, a slider, a colour and a card's foot", () => {
    const css = canvasCss();
    const coarse = css.split("@media (hover: none) and (pointer: coarse) {").slice(1).join("\n");
    expect(coarse).toMatch(/:is\(\.setting-control, \.home-card-how\) > \.switch::before \{[^}]*var\(--size-touch\)/);
    expect(coarse).toMatch(/\.slider > input \{\s*min-height: var\(--size-touch\)/);
    expect(coarse).toMatch(/\.slider \{\s*--size-slider-thumb: var\(--control-height-xs\)/);
    expect(coarse).toMatch(/\.swatch \{[^}]*width: calc\(var\(--size-touch\) - var\(--space-2\)\)/);
    expect(coarse).toMatch(/\.home-card-way,\s*\.home-card-foot \.button-link \{\s*min-height: var\(--size-touch\)/);
  });

  it("puts a lamp's colours in two lines of as many each in a card too narrow for one, from where the sliders begin", () => {
    const css = canvasCss();
    expect(/\n\.home-card \{([^}]*)\}/.exec(css)?.[1]).toContain("container-type: inline-size");
    expect(css).toMatch(
      /@container \(max-width: 24rem\) \{\s*\.home-card-rows \.setting-swatches \{[^}]*repeat\(var\(--swatches-half\), max-content\)/,
    );
    expect(/\n\.home-card-rows \.setting-row > \.setting-swatches \{([^}]*)\}/.exec(css)?.[1]).toContain("justify-self: start");
    expect(/\n\.swatch > \.icon \{([^}]*)\}/.exec(css)?.[1]).toContain("color: hsl(var(--swatch-mark))");
  });

  it("dims a control while its press is on its way, and the value of what is not in use", () => {
    const css = canvasCss();
    expect(css).toMatch(
      /\.home-card-rows \.setting-saving > \.setting-control > \*,\s*\.home-card-telling \.switch \{\s*opacity: var\(--opacity-soft\)/,
    );
    expect(css).toMatch(/\.home-card-rows \.setting-idle > \.setting-slider > span:last-child,/);
  });

  it("lays a chart's highest and lowest beside its plot, in the column of a card's values, and one line of words under both", () => {
    const css = canvasCss();
    const rule = (selector: RegExp): string => selector.exec(css)?.[1] ?? "";
    const chart = rule(/\n\.day-chart \{([^}]*)\}/);
    expect(chart).toContain("grid-template-columns: minmax(0, 1fr) var(--width-home-value)");
    // Its table for readers of the screen is placed by it, and not by the page.
    expect(chart).toContain("position: relative");
    expect(rule(/\n\.day-chart-edge \{([^}]*)\}/)).toContain("justify-content: space-between");
    expect(rule(/\n\.day-chart-hours \{([^}]*)\}/)).toContain("grid-column: 1;");
    expect(rule(/\n\.day-chart-said \{([^}]*)\}/)).toContain("grid-column: 1 / -1");
    expect(rule(/\n\.day-chart svg \{([^}]*)\}/)).toContain("height: var(--size-day-chart)");
  });

  it("keeps the chat's way to its latest clear of a card: on a line of its own, and not over the words", () => {
    const jump = /\n\.jump-latest \{([^}]*)\}/.exec(canvasCss())?.[1] ?? "";
    expect(jump).toContain("flex: none");
    expect(jump).toContain("justify-content: flex-start");
    expect(jump).not.toContain("position:");
  });
});

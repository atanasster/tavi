import { describe, expect, it } from "vitest";

import { isCalled, matchPageCommand } from "../../src/features/device/page-words.js";

/** What somebody says of the pages on a screen, in both languages; anything else is not of them. */

const meant = (text: string, locale: "en" | "bg" = "en"): string => {
  const command = matchPageCommand(text, locale);
  return command === undefined
    ? ""
    : [
        command.do,
        ...("it" in command ? ["it"] : []),
        ...("called" in command ? [command.called] : []),
        ...("name" in command ? [command.name] : []),
      ].join(" ");
};

describe("what is said of a page", () => {
  it.each([
    ["Remove this page.", "remove"],
    ["Tavi, please close this page", "remove"],
    ["Take it off the screen", "remove"],
    ["Remove Bitcoin", "remove bitcoin"],
    ["Take the price of Apple off the screen, please", "remove apple"],
    ["Remove the Apple page", "remove apple"],
    ["Get rid of Sofia's weather", "remove sofia"],
    ["Remove the weather in New York from my screen", "remove new york"],
    ["Put it back.", "back it"],
    ["Put the page back", "back"],
    ["Bring that page back", "back"],
    ["Keep this on the screen", "keep"],
    ["Keep Bitcoin on the screen", "keep bitcoin"],
    ["Leave the weather in Sofia up on the display", "keep sofia"],
    ["Keep the clock on the screen", "clock"],
    ["Stop keeping Bitcoin on the screen", "clock bitcoin"],
    ["Don't keep this page on the screen", "clock"],
    ["New page.", "new"],
    ["Tavi, add a new page please", "new"],
    ["Open an empty page", "new"],
    ["Call this page Money", "name Money"],
    ["Name this page trip to Rome", "name Trip to Rome"],
    ["Rename this page to New York", "name New York"],
  ])("%s", (text, what) => expect(meant(text)).toBe(what));

  it.each([
    ["Махни тази страница.", "remove"],
    ["Тави, моля махни това от екрана", "remove"],
    ["Премахни Биткойн", "remove биткойн"],
    ["Махни цената на Apple от екрана", "remove apple"],
    ["Махни времето в София", "remove софия"],
    ["Върни я обратно", "back it"],
    ["Върни страницата", "back"],
    ["Дръж това на екрана", "keep"],
    ["Остави Биткойн на екрана", "keep биткойн"],
    ["Дръж часовника на екрана", "clock"],
    ["Не дръж повече Биткойн на екрана", "clock биткойн"],
    ["Не дръж това на екрана", "clock"],
    ["Махнете тази страница", "remove"],
    ["Махни Биткойна", "remove биткойна"],
    ["Махни от екрана Биткойн", "remove биткойн"],
    ["Запази Биткойн на екрана", "keep биткойн"],
    ["Нова страница", "new"],
    ["Тави, добави още една страница", "new"],
    ["Наречи тази страница Пари", "name Пари"],
    ["Преименувай страницата на пътуване до Рим", "name Пътуване до Рим"],
  ])("%s", (text, what) => expect(meant(text, "bg")).toBe(what));

  it.each([
    "Keep going",
    "Keep talking about this page",
    "What was on this page?",
    "Undo",
    "Take Apple",
    "Take a note",
    "Put the clock on the screen",
    "Put the kettle on",
    "Write a new page of the report",
    "Call Maria",
    "Rename this page to",
    "Call the page back",
    "Call that page later",
    "Name this page for me",
    "Rename the file to notes",
    "Close the door",
    `Remove ${"a".repeat(90)}`,
  ])("%s: is of no page", (text) => expect(meant(text)).toBe(""));

  it.each(["Преименувай страницата на", "Наречи тази страница обратно", "Кръсти страницата за мен"])("%s: is of no page", (text) =>
    expect(meant(text, "bg")).toBe(""),
  );

  it("names a thing by any of its names, however they are written", () => {
    expect(isCalled("биткойн", ["Bitcoin", "btc", "Биткойн"])).toBe(true);
    expect(isCalled("new york", ["New York"])).toBe(true);
    expect(isCalled("amazon", ["Amazon.com"])).toBe(true);
    expect(isCalled("e\u0301clair", ["\u00c9clair"])).toBe(true);
    expect(isCalled("milk", ["Bitcoin"])).toBe(false);
  });
});

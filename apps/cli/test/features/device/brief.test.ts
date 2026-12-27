import type { ModelPort, ModelRequest } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  briefForm,
  briefLengths,
  checkedBrief,
  createSpokenBriefs,
  isPrivateBrief,
  planBrief,
} from "../../../src/features/device/brief.js";
import { namedNumbers } from "../../../src/features/device/spoken-numbers.js";

/** A spoken reply's short form: what code settles of it, and what it takes from the model's answer. */

const source = (question: string, reply: string, tools = "") => ({ question, reply, tools });
const briefOf = (from: ReturnType<typeof source>, answer: Record<string, unknown>) =>
  checkedBrief(JSON.stringify(answer), planBrief(from), from);
const sizes = (text: string): number[] => namedNumbers(text).map(({ size }) => size);

describe("the numbers a text names", () => {
  it.each([
    ["two hundred seventy‑three dollars and forty cents", 273.4],
    ["eleven dollars and fifty-two cents", 11.52],
    ["ninety‑eight thousand", 98_000],
    ["about two point three percent", 2.3],
    ["nineteen hundred and twelve", 1912],
    ["the night of April fifteenth", 15],
    ["the night of April fifteenth", 4],
    ["in nineteen twelve", 1912],
    ["twenty twenty-six", 2026],
    ["двеста седемдесет и три долара", 273],
    ["две хиляди деветстотин двадесет и пет метра", 2925],
    ["едно цяло и две на сто", 1.2],
    ["98,240.15", 98_240.15],
    ["98 240,15", 98_240.15],
    ["8,848 meters", 8848],
    ["268,15", 268.15],
  ])("reads %j as %d", (text, size) => {
    expect(sizes(text)).toContain(size);
  });

  it("keeps two numbers said beside each other apart, and a score's dash from a minus", () => {
    expect(sizes("three and five")).not.toContain(8);
    expect(namedNumbers("3 - 1").some(({ below }) => below)).toBe(false);
    expect(namedNumbers("low -6 C")).toContainEqual({ size: 6, below: true });
    expect(namedNumbers("минус осем градуса")).toContainEqual({ size: 8, below: true });
  });
});

describe("what code settles of a brief", () => {
  it.each([
    ["Is the pharmacy open?", "Yes, until eight.", ["yesno"]],
    ["Трябва ли ми чадър днес?", "Няма нужда от чадър днес.", ["yesno"]],
    ["Turn on the light.", "Which light do you mean, the hall or the kitchen?", ["choice"]],
    ["What's the weather like?", "It's sunny, twenty four degrees.", ["weather"]],
    ["What do I have on tomorrow?", "09:30 dentist, 13:00 lunch, 17:15 a call.", ["list"]],
    ["Tell me a joke.", "Why did the scarecrow win an award?", ["none"]],
    ["Ти си забавен, знаеш ли?", "Да, знам.", ["none"]],
    ["Do you ever get tired?", "I don’t get tired, I’m always here.", ["none"]],
    ["Тъжно ли ти е понякога?", "Нямам чувства, но обичам да помагам.", ["none"]],
    ["Call Peter.", "Which Peter would you like me to call?", ["none"]],
    ["What goes in a salad?", "You need tomatoes, cucumbers, and white cheese.", ["list"]],
    ["Какви задачи имам?", "В девет е лекар, в единадесет е среща, а в два е разговор с Ана.", ["list"]],
  ])("%s", (question, reply, kinds) => {
    expect(planBrief(source(question, reply)).kinds).toEqual(kinds);
  });

  it("takes commas for a list only where things were asked for", () => {
    const kinds = (question: string, reply: string) => planBrief(source(question, reply)).kinds;
    expect(kinds("What was the score?", "Arsenal won 3 to 1, with goals from Saka, Havertz and Rice.")).toContain("number");
    expect(kinds("What is Tesla at?", "412 dollars, down 2 percent, and falling.")).toContain("change");
    expect(kinds("What is the tallest mountain?", "Everest, in the Himalayas, between Nepal and China.")).toContain("words");
    expect(kinds("Is my flight on time?", "Flight 1703, due at 18:20, leaves at 19:05, from gate B4.")).toContain("number");
    expect(kinds("Can you tell me who wrote Hamlet?", "William Shakespeare.")).toContain("words");
  });

  it("asks for as many things as were said, none of them empty", () => {
    const { kinds, things } = planBrief(source("What goes in a salad?", "You need tomatoes, cucumbers, onions, and white cheese."));
    expect(things).toBe(4);
    expect(planBrief(source("What's on my shopping list?", "Milk, eggs, wrapping paper and batteries.")).things).toBe(3);
    expect(briefForm(kinds, things)).toMatchObject({ properties: { items: { minItems: 4, maxItems: 6, items: { minLength: 1 } } } });
  });

  it("does not call a lost match won", () => {
    expect(planBrief(source("Did Levski win?", "Yes, Levski lost, 0 to 1.")).kinds).not.toContain("yesno");
    expect(planBrief(source("Did Levski win?", "Yes, 2 to 0.")).kinds).toEqual(["yesno"]);
  });

  it("leaves the rest to the model, and offers a price that moved only when something did", () => {
    expect(planBrief(source("How tall is Everest?", "8,849 metres.")).kinds).toEqual(["none", "number", "words"]);
    expect(planBrief(source("How tall is Everest?", "8,849 metres, in Nepal.")).kinds).toEqual(["none", "list", "number", "words"]);
    expect(planBrief(source("How is Tesla?", "412, down 2.3 percent.")).kinds).toContain("change");
    expect(planBrief(source("what is the capital of australia", "Canberra.")).kinds).toContain("words");
    expect(briefForm(["yesno"])).toMatchObject({ type: "object", required: ["kind", "note"] });
    expect(briefForm(["none", "words"])).toHaveProperty("anyOf");
  });

  it("draws a moon for a clear night", () => {
    expect(planBrief(source("How cold will it get tonight?", "About minus eleven degrees, and clear.")).picture).toBe("moon");
  });
});

describe("a checked brief", () => {
  const apple = source(
    "What's the price of Apple stock?",
    "Two hundred seventy-three dollars and forty cents, up a little.",
    "AAPL 273.40 USD (+1.2%)",
  );

  it("takes a price and which way it went", () => {
    expect(briefOf(apple, { kind: "change", title: "Apple", value: "273.40", change: "+1.2%" })).toEqual({
      kind: "change",
      title: "Apple",
      value: "$273.40",
      change: "1.2%",
      up: true,
    });
    const tesla = source("How is Tesla?", "Down about two point three percent.", "TSLA 412.05 USD (-2.3%)");
    // The model signed it wrongly; the tool has the sign.
    expect(briefOf(tesla, { kind: "change", title: "Tesla", value: "412.05", change: "+2.3%" })).toMatchObject({ up: false });
  });

  it("is no longer than the screen it is made for", () => {
    const most = briefLengths({ lines: 4, columns: 10 });
    const on = (from: ReturnType<typeof source>, answer: Record<string, unknown>) =>
      checkedBrief(JSON.stringify(answer), planBrief(from, most), from, most);
    const list = source("What's on my shopping list?", "Milk, wrapping paper, eggs, batteries and bread.");
    const { kinds, things, more } = planBrief(list, most);
    expect(more).toBe(true);
    expect(briefForm(kinds, things, most)).toMatchObject({
      properties: { title: { maxLength: 11 }, items: { minItems: 3, maxItems: 3, items: { maxLength: 11 } } },
    });
    expect(on(list, { kind: "list", title: "Shopping list", items: ["milk", "wrapping paper", "eggs"] })).toEqual({
      kind: "list",
      title: "Shopping…",
      items: ["milk", "wrapping…", "…"],
    });
    // A figure is whole or not there.
    const far = source("How far is the moon?", "384,400 kilometres.");
    expect(on(far, { kind: "number", title: "Distance", value: "384,400 km", note: "" })).toMatchObject({ value: "384,400 km" });
    expect(on(far, { kind: "number", title: "Distance", value: "384,400 kms", note: "" })).toBeUndefined();
    // One with room for more shows no more than any other.
    expect(briefLengths({ lines: 32, columns: 200 })).toEqual(briefLengths(undefined));
  });

  it("cuts no figure of a list, and no word that fits", () => {
    const at = (columns: number, from: ReturnType<typeof source>, items: readonly string[]) => {
      const most = briefLengths({ lines: 4, columns });
      return checkedBrief(JSON.stringify({ kind: "list", title: "", items }), planBrief(from, most), from, most);
    };
    const times = source("What do I have on tomorrow?", "10:30 dentist, 12:45 lunch, 14:15 a call.");
    expect(at(5, times, ["10:30", "12:45", "14:15"])).toMatchObject({ items: ["10:30", "12:45", "14:15"] });
    expect(at(4, times, ["10:30", "12:45", "14:15"])).toBeUndefined();
    expect(at(8, times, ["10:30 dentist", "12:45 lunch", "14:15"])).toMatchObject({ items: ["10:30…", "12:45…", "14:15"] });
    const sums = source("What are the two prices?", "10 000 leva, 2 000 leva, 300 leva.");
    expect(at(4, sums, ["10 000", "2 000", "300"])).toBeUndefined();
    const food = source("What's on my shopping list?", "Potatoes, wholegrain, eggs.");
    expect(at(8, food, ["potatoes", "wholegrain", "eggs"])).toMatchObject({ items: ["potatoes", "wholegr…", "eggs"] });
  });

  it("lists nothing that a screen of one or two lines does not hold", () => {
    const list = source("What's on my shopping list?", "Milk, paper, eggs, batteries and bread.");
    const asks = source("Turn on the light.", "Do you mean the hall, the attic or the kitchen?");
    const [one, two] = [briefLengths({ lines: 1, columns: 16 }), briefLengths({ lines: 2, columns: 16 })];
    expect(planBrief(list, one).kinds).toEqual(["none"]);
    expect(planBrief(asks, one).kinds).toEqual(["none"]);
    expect(planBrief(source("Which colours are there?", "Red and blue."), one).kinds).not.toContain("list");
    const plan = planBrief(list, two);
    expect(briefForm(plan.kinds, plan.things, two)).not.toHaveProperty("properties.title");
    expect(checkedBrief(JSON.stringify({ kind: "list", title: "Shopping", items: ["milk", "paper"] }), plan, list, two)).toEqual({
      kind: "list",
      items: ["milk", "…"],
    });
    // One of the things left out would be another question.
    const choice = (items: readonly string[]) => checkedBrief(JSON.stringify({ kind: "choice", items }), planBrief(asks, two), asks, two);
    expect(choice(["hall", "attic", "kitchen"])).toBeUndefined();
    expect(choice(["hall", "kitchen"])).toEqual({ kind: "choice", items: ["hall", "kitchen"] });
  });

  it("is made for the screen of the device the reply was read by", async () => {
    const asked: ModelRequest[] = [];
    const answers = ["384,400 kilometres.", JSON.stringify({ kind: "number", title: "Distance", value: "384,400 km", note: "" })];
    const briefs = createSpokenBriefs({ now: () => "2026-12-25T10:00:00.000Z", newId: () => "1", signal: new AbortController().signal });
    const models = briefs.recording({
      stream: async (request: ModelRequest) => {
        asked.push(request);
        return { status: "completed", text: answers[asked.length - 1] ?? "", toolCalls: [] };
      },
    } as unknown as Pick<ModelPort, "stream">);
    const screen = { lines: 4, columns: 10, captions: false };
    await models.stream(
      { spoken: true, messages: [{ id: "u", role: "user", text: "How far is the moon?" }] } as unknown as ModelRequest,
      { context: { runId: "chat", turnDevice: { screen } }, site: "chat-step1" } as unknown as Parameters<ModelPort["stream"]>[1],
    );
    expect((await briefs.make("chat")).brief).toMatchObject({ kind: "number", value: "384,400 km" });
    expect(JSON.stringify(asked[1]?.answerForm)).toContain('"value":{"type":"string","maxLength":11}');
  });

  it("draws a tool's table where it was asked for that, held back unless the tool is a public one", async () => {
    const table = {
      use: [
        { name: "Heating", kwh: 12.4 },
        { name: "Water", kwh: 4 },
      ],
    };
    const said = '{"kind":"parts","column":"kwh","title":"Energy","unit":"kWh"}';
    const madeOf = async (tool: string, figures?: true) => {
      const asked: ModelRequest[] = [];
      const answers = ["Mostly the heating, twelve kWh.", said];
      const briefs = createSpokenBriefs({ now: () => "2026-12-25T10:00:00.000Z", newId: () => "1", signal: new AbortController().signal });
      const models = briefs.recording({
        stream: async (request: ModelRequest) => {
          asked.push(request);
          return { status: "completed", text: answers[asked.length - 1] ?? "", toolCalls: [] };
        },
      } as unknown as Pick<ModelPort, "stream">);
      const messages = [
        { id: "u", role: "user", text: "What uses the energy?" },
        { id: "a", role: "assistant", text: "", toolCalls: [{ id: "c", name: tool, input: {} }] },
        { id: "t", role: "tool", text: "", toolResults: [{ toolCallId: "c", toolName: tool, output: table, isError: false }] },
      ];
      await models.stream(
        { spoken: true, messages } as unknown as ModelRequest,
        { context: { runId: "chat", workspaceId: "default" }, site: "chat-step1" } as unknown as Parameters<ModelPort["stream"]>[1],
      );
      return { made: await briefs.make("chat", { figures }), form: JSON.stringify(asked[1]?.answerForm) };
    };
    const figures = {
      kind: "parts",
      title: "Energy",
      unit: "kWh",
      parts: [
        { name: "Heating", value: 124 },
        { name: "Water", value: 40 },
      ],
    };
    expect((await madeOf("web_fetch", true)).made).toEqual({ figures });
    expect((await madeOf("energy.report", true)).made).toEqual({ figures, private: true });
    // A device that draws none is offered none.
    const plain = await madeOf("web_fetch");
    expect(plain.form).not.toContain("column");
    expect(plain.made.figures).toBeUndefined();
  });

  it("shows no figure that nobody gave", () => {
    expect(briefOf(apple, { kind: "number", title: "Apple", value: "$274", note: "" })).toBeUndefined();
    expect(briefOf(apple, { kind: "change", title: "Apple", value: "273.40", change: "+9.9%" })).toEqual({
      kind: "number",
      title: "Apple",
      value: "$273.40",
    });
    const night = source("How cold will it get tonight?", "Minus eleven degrees, clear.");
    expect(briefOf(night, { kind: "weather", value: "-11°C", note: "" })).toMatchObject({ value: "-11°" });
    expect(briefOf(night, { kind: "weather", value: "11°C", note: "" })).toBeUndefined();
  });

  it("gives both sides of a score", () => {
    const lost = source("Did the Lakers win?", "They lost, 112 to 118.");
    expect(briefOf(lost, { kind: "number", title: "", value: "118", note: "" })).toEqual({ kind: "number", value: "112-118" });
  });

  it("shows a list only when every thing in it was said", () => {
    const shopping = source("What's on my shopping list?", "Milk, eggs, and wrapping paper.");
    expect(briefOf(shopping, { kind: "list", title: "Shopping", items: ["milk", "eggs", "wrapping paper"] })).toEqual({
      kind: "list",
      title: "Shopping",
      items: ["milk", "eggs", "wrapping paper"],
    });
    expect(briefOf(shopping, { kind: "list", title: "", items: ["milk”] }? Wait no, we.", "eggs"] })).toBeUndefined();
    expect(briefOf(shopping, { kind: "list", title: "", items: ["milk", "eggs", "champagne"] })).toBeUndefined();
  });

  it("says that there is more when a list is longer than the screen", () => {
    const things = ["towels", "sunscreen", "hats", "water", "snacks", "books", "music"];
    const beach = source("What do I pack for the beach?", `You need ${things.slice(0, 6).join(", ")}, and music.`);
    expect(briefOf(beach, { kind: "list", title: "", items: things.slice(0, 6) })).toEqual({
      kind: "list",
      items: [...things.slice(0, 5), "…"],
    });
    // Seven with six commas or with five: the last is named after an "and".
    const rainbow = source("What are the colours of the rainbow?", "Red, orange, yellow, green, blue, indigo and violet.");
    const six = ["red", "orange", "yellow", "green", "blue", "indigo"];
    expect(briefOf(rainbow, { kind: "list", title: "", items: six })).toMatchObject({ items: [...six.slice(0, 5), "…"] });
  });

  it("drops a stray word, and finds a Bulgarian word in another form", () => {
    const light = source("Turn on the light.", "Which light, the hall or the kitchen?");
    expect(briefOf(light, { kind: "choice", items: ["Hall light", "Kitchen 灯"] })).toEqual({
      kind: "choice",
      items: ["Hall light", "Kitchen"],
    });
    const lampa = source("Пусни лампата.", "Коя лампа, в коридора или в кухнята?");
    expect(briefOf(lampa, { kind: "choice", items: ["Коридор", "Кухня"] })).toEqual({ kind: "choice", items: ["Коридор", "Кухня"] });
  });

  it("says no only where the reply did", () => {
    const wont = source("Will it rain tonight?", "It won’t rain tonight.");
    expect(briefOf(wont, { kind: "words", text: "No rain" })).toEqual({ kind: "words", text: "No rain" });
    const will = source("What will tonight bring?", "Rain tonight.", "No delays on the trains.");
    expect(briefOf(will, { kind: "words", text: "No rain" })).toBeUndefined();
  });

  it("is nothing for small talk, words that are no JSON, or a kind that was not offered", () => {
    expect(briefOf(apple, { kind: "none" })).toBeUndefined();
    expect(checkedBrief("Apple is up", planBrief(apple), apple)).toBeUndefined();
    expect(briefOf(apple, { kind: "weather", value: "273" })).toBeUndefined();
  });
});

describe("what is the person's own", () => {
  const door = source("What's the code for the garage?", "It's 4471.");
  it("is anything from a tool that is not the web, or that is only remembered", () => {
    const brief = { kind: "number", value: "4471" } as const;
    expect(isPrivateBrief(brief, ["calendar_list"], "", door)).toBe(true);
    expect(isPrivateBrief(brief, [], "The garage code is 4471.", door)).toBe(true);
    expect(isPrivateBrief(brief, [], "The person likes tea.", door)).toBe(false);
    expect(isPrivateBrief(brief, ["web_search"], "", door)).toBe(false);
  });
});

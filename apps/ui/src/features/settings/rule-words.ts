import { displaySafe, type NamedTools, type ToolRule } from "@tavi/contracts";

import { currentLocale, type useT } from "../../lib/i18n.js";
import { listed } from "../../lib/format.js";
import type { UiKey } from "../../locales/en.js";

type Translate = ReturnType<typeof useT>;

/**
 * What a rule or a grant lets Tavi do, as a sentence: Tavi's own tools have one each here, by the pattern a rule names
 * them with; a connected app's are named by the app and the tool's own title, which the owner knows. One with neither
 * keeps its pattern, so a row is never empty.
 */
const DEEDS: Readonly<Record<string, UiKey>> = {
  "*": "settings.deed.anything",
  "agents.*": "settings.deed.agents",
  "agents.spawn": "settings.deed.agentsSpawn",
  "apps.request_connect": "settings.deed.appsConnect",
  "artifacts.*": "settings.deed.artifacts",
  "audio.*": "settings.deed.audio",
  "browser.*": "settings.deed.browser",
  "browser.act": "settings.deed.browserAct",
  "browser.act:download": "settings.deed.browserDownload",
  "browser.act:submit": "settings.deed.browserSubmit",
  "browser.act:upload": "settings.deed.browserUpload",
  "browser.batch": "settings.deed.browserBatch",
  "browser.capture": "settings.deed.browserCapture",
  "browser.create_session": "settings.deed.browserOpen",
  "browser.navigate": "settings.deed.browserNavigate",
  "browser.vision_act": "settings.deed.browserVision",
  "camera.*": "settings.deed.camera",
  "chats.*": "settings.deed.chats",
  "chats.ask": "settings.deed.chatsAsk",
  "chats.send": "settings.deed.chatsSend",
  "desktop.*": "settings.deed.desktop",
  "desktop.act": "settings.deed.desktopAct",
  "desktop.computer_use": "settings.deed.desktopUse",
  "desktop.observe": "settings.deed.desktopObserve",
  "devices.*": "settings.deed.devices",
  "devices.call": "settings.deed.devicesCall",
  "devices.describe": "settings.deed.devicesDescribe",
  "devices.set": "settings.deed.devicesSet",
  "display.*": "settings.deed.display",
  "display.show": "settings.deed.displayShow",
  "fs.*": "settings.deed.files",
  "fs.delete": "settings.deed.filesDelete",
  "fs.edit": "settings.deed.filesEdit",
  "fs.write": "settings.deed.filesWrite",
  "heartbeat.propose": "settings.deed.heartbeat",
  "home.*": "settings.deed.home",
  "home.power": "settings.deed.homePower",
  "home.sensors": "settings.deed.homeSensors",
  "home.set": "settings.deed.homeSet",
  "home.things": "settings.deed.homeThings",
  "http.request": "settings.deed.web",
  "memory.*": "settings.deed.memory",
  "memory.forget": "settings.deed.memoryForget",
  "memory.propose": "settings.deed.memoryPropose",
  "messaging.*": "settings.deed.messages",
  "messaging.create_event": "settings.deed.messagesEvent",
  "messaging.create_poll": "settings.deed.messagesPoll",
  "messaging.end_poll": "settings.deed.messagesPollEnd",
  "messaging.send": "settings.deed.messagesReply",
  "messaging.send_to": "settings.deed.messagesSend",
  "motion.*": "settings.deed.motion",
  "motion.look_at": "settings.deed.motionLook",
  "motion.move": "settings.deed.motionMove",
  "motion.stop": "settings.deed.motionStop",
  "motion.turn": "settings.deed.motionTurn",
  "news.search": "settings.deed.news",
  "operator.ask_user": "settings.deed.askYou",
  "pdf.*": "settings.deed.pdf",
  "pdf.fill": "settings.deed.pdfFill",
  "pdf.overlay": "settings.deed.pdfOverlay",
  "plugins.*": "settings.deed.plugins",
  "plugins.validate": "settings.deed.plugins",
  "reminders.*": "settings.deed.reminders",
  "reminders.cancel": "settings.deed.remindersCancel",
  "reminders.create": "settings.deed.remindersCreate",
  "reminders.update": "settings.deed.remindersUpdate",
  "reports.*": "settings.deed.reports",
  "routines.*": "settings.deed.routines",
  "routines.create": "settings.deed.routinesCreate",
  "routines.run": "settings.deed.routinesRun",
  "routines.update": "settings.deed.routinesUpdate",
  "sandbox.run": "settings.deed.programs",
  "sandbox.run:read": "settings.deed.programsRead",
  "schedules.*": "settings.deed.schedules",
  "schedules.cancel": "settings.deed.schedulesCancel",
  "schedules.create": "settings.deed.schedulesCreate",
  "schedules.run_now": "settings.deed.schedulesRun",
  "schedules.update": "settings.deed.schedulesUpdate",
  "sensors.*": "settings.deed.sensors",
  "skills.propose": "settings.deed.skillsPropose",
  "todos.*": "settings.deed.todos",
  "todos.add": "settings.deed.todosAdd",
  "todos.complete": "settings.deed.todosComplete",
  "todos.remove": "settings.deed.todosRemove",
  "todos.update": "settings.deed.todosUpdate",
  "travel.*": "settings.deed.travel",
  "travel.flights_search": "settings.deed.travelFlights",
  "video.*": "settings.deed.video",
  "web_*": "settings.deed.webAll",
  web_fetch: "settings.deed.webFetch",
  web_search: "settings.deed.webSearch",
};

/** The tools whose rules are about words a person knows: a command, a file, a site. */
const AS_WRITTEN = ["agents.", "browser.", "desktop.", "fs.", "http.", "sandbox.", "web_"];

/** Whether what narrows a rule for this tool reads as a person would write it, rather than as an id. */
const readsAsWritten = (toolId: string): boolean => AS_WRITTEN.some((prefix) => toolId.startsWith(prefix));

/** Which calls something is narrowed to, in words: a stored key, a file of a chat's own folder, or what is written as it is. */
export function onlyCalls(
  t: Translate,
  toolId: string,
  matcher: string,
  /** It came from a request the person approved, not from a rule somebody wrote. */
  approved: boolean,
): { readonly text: string; readonly what?: string } {
  if (!readsAsWritten(toolId)) return { text: t(approved ? "settings.permissions.onlyApproved" : "settings.permissions.onlySome") };
  if (matcher.startsWith("credential:")) return { text: t("settings.permissions.onlyWithKey") };
  const inChat = /^chat:[^/]+\/(.+)$/su.exec(matcher)?.[1];
  // It came from a call's own words: what it would hide is marked.
  if (inChat !== undefined) return { text: t("settings.permissions.onlyInFolder"), what: displaySafe(inChat) };
  return { text: t("settings.permissions.onlyThis"), what: displaySafe(matcher) };
}

function deedOf(t: Translate, pattern: string, tools: NamedTools | undefined): string {
  const key = Object.hasOwn(DEEDS, pattern) ? DEEDS[pattern] : undefined;
  if (key !== undefined) return t(key);
  const named = tools !== undefined && Object.hasOwn(tools, pattern) ? tools[pattern] : undefined;
  if (named === undefined) return pattern;
  // A manifest's own words: what would reorder or hide a part of the sentence is marked.
  const app = displaySafe(named.app);
  return named.title === undefined ? t("settings.deed.app", { app }) : `${app}: ${displaySafe(named.title)}`;
}

/** What `rule` is about: "Set a reminder", "Calendar: Create an event". */
export function ruleDeed(t: Translate, rule: ToolRule, tools: NamedTools | undefined): string {
  const narrower = rule.readOnly === true ? "read" : rule.source === "shipped" ? rule.argMatcher : undefined;
  const key = `${rule.toolPattern}:${narrower ?? ""}`;
  return deedOf(t, Object.hasOwn(DEEDS, key) ? key : rule.toolPattern, tools);
}

/** What one approval allowed: several of the browser's tools are the browser, said once. */
export function grantDeed(t: Translate, toolIds: readonly string[], tools: NamedTools | undefined): string {
  if (toolIds.length > 1 && toolIds.every((toolId) => toolId.startsWith("browser."))) return deedOf(t, "browser.*", tools);
  return listed([...new Set(toolIds.map((toolId) => deedOf(t, toolId, tools)))]);
}

/** What a rule or a grant may be about, by name: Tavi's own tools and those of the connected apps, in the page's order. */
export function namedTools(t: Translate, tools: NamedTools): readonly { readonly pattern: string; readonly deed: string }[] {
  const own = Object.keys(DEEDS).filter(
    // A whole family that reads as its one tool does (`plugins.*`) is offered as that tool.
    (pattern, _index, all) =>
      pattern !== "*" &&
      !pattern.includes(":") &&
      !(pattern.endsWith(".*") && all.some((one) => one !== pattern && !one.includes(":") && DEEDS[one] === DEEDS[pattern])),
  );
  const collator = new Intl.Collator(currentLocale());
  return [...new Set([...own, ...Object.keys(tools)])]
    .map((pattern) => ({ pattern, deed: deedOf(t, pattern, tools) }))
    .sort((a, b) => collator.compare(a.deed, b.deed));
}

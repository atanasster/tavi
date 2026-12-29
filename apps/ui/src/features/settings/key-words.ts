import type { CredentialUse } from "@tavi/contracts";

import { listed } from "../../lib/format.js";
import { translateNow, type useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { serviceName } from "./search-api.js";

type Translate = ReturnType<typeof useT>;

/** Where in Tavi each kind of use is. */
const USED_BY: Readonly<Record<CredentialUse["by"], UiKey>> = {
  models: "settings.keys.by.models",
  search: "settings.keys.by.search",
  app: "settings.keys.by.app",
  plugin: "settings.keys.by.plugin",
  "sign-in": "settings.keys.by.signIn",
  home: "settings.keys.by.home",
  "model-news": "settings.keys.by.modelNews",
  flights: "settings.keys.by.flights",
  prices: "settings.keys.by.prices",
  "approval-pin": "settings.keys.by.approvalPin",
  brief: "settings.keys.by.brief",
  pdf: "settings.keys.by.pdf",
  launch: "settings.keys.by.launch",
};

/** What becomes of a use without its key, where it does not simply stop. */
const WITHOUT: Partial<Readonly<Record<CredentialUse["by"], UiKey>>> = {
  flights: "settings.keys.without.flights",
  prices: "settings.keys.without.prices",
  "approval-pin": "settings.keys.without.approvalPin",
  pdf: "settings.keys.without.pdf",
  launch: "settings.keys.without.launch",
};

/** What a key that one part of Tavi alone reads is called, as the page where it is set says it. */
const OWN: Partial<Readonly<Record<CredentialUse["by"], UiKey>>> = {
  "model-news": "settings.rhumb.key",
  flights: "settings.tools.flights.key",
  prices: "settings.tools.prices.key",
  "approval-pin": "settings.keys.approvalPin",
  pdf: "settings.keys.pdfPassword",
};

/** Which of a thing's keys one is, by the last part of its reference. */
const PARTS: Readonly<Record<string, UiKey>> = {
  token: "settings.keys.part.token",
  secret: "settings.keys.part.secret",
  oauth: "settings.keys.part.signIn",
  id: "settings.keys.part.id",
  password: "settings.keys.part.password",
  key: "settings.keys.part.key",
  apiKey: "settings.keys.part.key",
};

/**
 * What a stored reference is for, in words, from the shapes Tavi names them in: a connection's API key
 * (`ollama.apiKey.<id>`), a channel's secret (`channels.<id>.token`), a channel plugin's sign-in secret. Undefined for
 * a reference that is already its own name (`openrouter`).
 */
export function credentialLabel(reference: string): string | undefined {
  const pluginClient = /^channels\.plugin-client\.([^.]+)\.secret$/.exec(reference);
  if (pluginClient !== null) return translateNow("settings.credentials.label.signIn", { plugin: pluginClient[1] ?? "" });
  const channel = /^channels\.[^.]+\.([^.]+)$/.exec(reference);
  if (channel !== null) return translateNow("settings.credentials.label.channel", { secret: channel[1] ?? "" });
  const apiKey = /^(.+?)\.apiKey(?:\.[^.]+)?$/.exec(reference);
  if (apiKey !== null) return translateNow("settings.credentials.label.apiKey", { connection: apiKey[1] ?? "" });
  return undefined;
}

/** A sign-in's token, which only signing in again replaces: nobody has it to paste. */
export const isSignIn = (reference: string, uses: readonly CredentialUse[]): boolean =>
  uses.some(({ signIn }) => signIn === true) || /\.oauth$/u.test(reference);

const useName = ({ name, search }: CredentialUse): string | undefined =>
  name === undefined || search === undefined ? name : serviceName({ providerId: name, kind: search });

function nameOf(t: Translate, reference: string, uses: readonly CredentialUse[]): string {
  const names = uses.map((use) => {
    const own = OWN[use.by];
    return own === undefined ? (useName(use) ?? credentialLabel(reference) ?? reference) : t(own);
  });
  return names.length === 0 ? (credentialLabel(reference) ?? reference) : listed([...new Set(names)]);
}

/** What each stored key is called: by what uses it, and by which of its keys it is where that has several. */
export function keyNames(
  t: Translate,
  references: readonly string[],
  usesOf: (reference: string) => readonly CredentialUse[],
): ReadonlyMap<string, string> {
  type Named = readonly (readonly [string, string])[];
  const alone = (all: Named, name: string) => all.filter(([, other]) => other === name).length === 1;
  /** Those that are alike, told apart by what each has of its own. */
  const apart = (all: Named, own: (reference: string) => string | undefined): Named =>
    all.map(([reference, name]) => {
      const part = alone(all, name) ? undefined : own(reference);
      return [reference, part === undefined ? name : t("settings.keys.partOf", { name, part })];
    });
  const names = references.map((reference) => [reference, nameOf(t, reference, usesOf(reference))] as const);
  // By whose account of an app it is, then by which of its keys.
  const owned = apart(names, (reference) => usesOf(reference).find(({ account }) => account !== undefined)?.account);
  const parted = apart(owned, (reference) => {
    const part = PARTS[reference.split(".").at(-1) ?? ""];
    return part === undefined ? undefined : t(part);
  });
  return new Map(
    parted.map(([reference, name], index) => [
      reference,
      // Anything still alike, by its reference.
      alone(parted, name) ? name : t("settings.keys.partOf", { name: owned[index]?.[1] ?? name, part: shortened(reference) }),
    ]),
  );
}

/** A reference short enough for a name: one made of a file's hash is told by how it begins. */
const shortened = (reference: string): string => (reference.length > 48 ? `${reference.slice(0, 16)}…` : reference);

/** What deleting a key stops, by name; or that nothing is known to use it, or that nobody could say. */
export function stopsWithout(t: Translate, uses: readonly CredentialUse[], known: boolean): string {
  if (!known) return t("settings.keys.stopsUnknown");
  if (uses.length === 0) return t("settings.keys.unusedNow");
  const stopping = uses.filter(({ by }) => WITHOUT[by] === undefined);
  const names = [...new Set(stopping.flatMap((use) => useName(use) ?? []))];
  const others = [...new Set(uses.flatMap(({ by }) => WITHOUT[by] ?? []))];
  return [
    `${usedBy(t, uses)}.`,
    ...(names.length > 0
      ? [t("settings.keys.stops", { what: listed(names), count: names.length })]
      : stopping.length > 0
        ? [t("settings.keys.stopsPart")]
        : []),
    ...others.map((key) => t(key)),
  ].join(" ");
}

/** Where a key is used, each place once: "Used by Models · Used by a plugin". */
export const usedBy = (t: Translate, uses: readonly CredentialUse[]): string =>
  uses.length === 0 ? t("settings.keys.unused") : [...new Set(uses.map(({ by }) => t(USED_BY[by])))].join(" · ");

import { linkPath, type PeopleLinkResult, type PeopleListResult, type Person } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";

import { isTailnetUrl } from "../../shared/address-ranges.js";

const standing = ({ primary, role, state }: Person, t: CoreT): string => {
  if (primary) return t("cli.people.mainAdmin");
  if (state !== "active") return t("cli.people.noAccount");
  return t(role === "admin" ? "cli.people.admin" : "cli.people.member");
};

/** Everyone on a line of their own, then the invites not answered yet, then those taken out whose data is still here. */
export function listText({ people, invites, removed }: PeopleListResult, t: CoreT): string {
  return [
    ...people.map(
      ({ person, signIns }) => `${person.name} · ${standing(person, t)} · ${t("cli.people.devices", { count: signIns.length })}`,
    ),
    ...invites.map(({ name, expiresAt }) => t("cli.people.invited", { name, date: expiresAt.slice(0, 10) })),
    ...removed.map(({ person: { name, principalId }, erasedAt }) =>
      t("cli.people.removedOne", { name, date: erasedAt.slice(0, 10), id: principalId }),
    ),
  ].join("\n");
}

/** The address a link carries: one that opens at home before one that only a tailnet's devices open. */
export const linkUrl = ({ urls }: Pick<PeopleLinkResult, "urls">): string | undefined => urls.find((url) => !isTailnetUrl(url)) ?? urls[0];

/** A link just made, for each place it opens in: whole on its line, however narrow the terminal. */
export function linkText({ kind, name, token, urls }: PeopleLinkResult, t: CoreT, page: (words: string) => string): string {
  const at = (url: string): string => `  ${url}${linkPath({ kind, token })}`;
  const url = linkUrl({ urls });
  const tailnet = urls.find(isTailnetUrl);
  return [
    page(t(kind === "invite" ? "cli.people.inviteMade" : "cli.people.resetMade", { name })),
    ...(url === undefined ? [at(""), page(t("cli.people.linkNoAddress"))] : url === tailnet ? [] : [at(url)]),
    ...(tailnet === undefined ? [] : [page(t("cli.people.linkTailnet")), at(tailnet)]),
  ].join("\n");
}

import { linkPath, type PeopleLinkResult, type PeopleListResult, type Person } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";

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

/** A link just made, at the first of the web UI's addresses that has one: whole on its line, however narrow the terminal. */
export function linkText({ kind, name, token, urls }: PeopleLinkResult, t: CoreT, page: (words: string) => string): string {
  const [url] = urls;
  const said = t(kind === "invite" ? "cli.people.inviteMade" : "cli.people.resetMade", { name });
  const link = `${url ?? ""}${linkPath({ kind, token })}`;
  return `${page(said)}\n  ${link}${url === undefined ? `\n${page(t("cli.people.linkNoAddress"))}` : ""}`;
}

import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";

import { ChatPeopleAnswerSchema, EVERYONE_AT_HOME, type PersonNameplate, type TaskListRow } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow } from "../../lib/i18n.js";
import { read, type SettingsClient } from "../../lib/ipc.js";
import { isShared, othersIn, withEveryone, type ChatPeople } from "../chat/shared-chat.js";

/** The people who share this Tavi, as whoever reads the page sees them. */
export interface AtHome {
  /** Whoever reads the page. */
  readonly me: string;
  /** Everybody else with an account here now. */
  readonly others: readonly PersonNameplate[];
  /** Somebody's name; "Someone" for one the page cannot name. */
  readonly nameOf: (principalId: string) => string;
  /** Read them again: somebody may have joined since. */
  readonly reload: () => void;
}

const AtHomeContext = createContext<AtHome | undefined>(undefined);

export function AtHomeProvider({ value, children }: { readonly value: AtHome | undefined; readonly children: ReactNode }) {
  return <AtHomeContext.Provider value={value}>{children}</AtHomeContext.Provider>;
}

/** The people who share this Tavi; undefined while one person uses it alone, or until they are known. */
export const useAtHome = (): AtHome | undefined => useContext(AtHomeContext);

/** Somebody's name, before the people at home are known, too; undefined for nobody. */
export function nameAtHome(home: AtHome | undefined, principalId: string): string;
export function nameAtHome(home: AtHome | undefined, principalId: string | undefined): string | undefined;
export function nameAtHome(home: AtHome | undefined, principalId: string | undefined): string | undefined {
  return principalId === undefined ? undefined : (home?.nameOf(principalId) ?? translateNow("share.someone"));
}

/** People as a sentence lists them, the reader as "you": "you, Sam and Leo". */
export function namesOf(people: readonly string[], { me, nameOf }: AtHome): string {
  const names = people.map((principal) => (principal === me ? translateNow("share.you") : nameOf(principal)));
  if (names.length < 2) return names[0] ?? "";
  return translateNow("share.names", { rest: names.slice(0, -1).join(", "), last: names.at(-1) ?? "" });
}

/** Who is in a shared chat, and who began it: "Shared with Sam and Leo. Started by you." */
export function sharedLine(row: ChatPeople, home: AtHome): string {
  const by = row.principalId === undefined || row.principalId === home.me ? translateNow("share.you") : home.nameOf(row.principalId);
  // The reader first, as they are among those it was shared with.
  const members = [...(row.members ?? [])].sort((a, b) => Number(b === home.me) - Number(a === home.me));
  return withEveryone(row)
    ? translateNow("share.line.everyone", { by })
    : translateNow("share.line.people", { people: namesOf(members, home), by });
}

/**
 * The people at home, read once the page knows who it is signed in as (`me`), each time the reader comes to the chats
 * (`shown`), and again when a chat in `rows` holds somebody it cannot name. Somebody with no account here any more is named only by a chat they are in, so the shared
 * chat on screen (`current`) is asked about by itself.
 */
export function useAtHomeValue({
  client,
  me,
  shown,
  rows,
  current,
}: {
  readonly client: SettingsClient;
  readonly me: string | undefined;
  readonly shown: boolean;
  readonly rows: readonly TaskListRow[];
  readonly current: TaskListRow | undefined;
}): AtHome | undefined {
  const taskId = isShared(current) ? current.taskId : undefined;
  const names = useRef(new Map<string, string>());
  // Everybody met in a chat without a name, kept once they have one: only somebody new asks again.
  const met = useRef(new Set<string>());
  for (const principal of rows.flatMap((row) => (isShared(row) ? othersIn(row, me ?? "") : [])))
    if (principal !== EVERYONE_AT_HOME && !names.current.has(principal)) met.current.add(principal);
  const { data, reload } = useLoaded(
    async () => {
      const answer = await read(
        client,
        "tasks",
        { action: "members", ...(taskId === undefined ? {} : { taskId }) },
        ChatPeopleAnswerSchema,
      );
      if (answer.ok) for (const { principalId, name } of answer.value.people) names.current.set(principalId, name);
      return answer;
    },
    [client, me, taskId, current?.members?.join(" "), met.current.size],
    { enabled: me !== undefined && shown },
  );
  return useMemo(() => {
    if (me === undefined || data === undefined) return undefined;
    return {
      me,
      others: data.people.filter((person) => person.away !== true && person.principalId !== me),
      nameOf: (principalId) => names.current.get(principalId) ?? translateNow("share.someone"),
      reload,
    };
  }, [me, data, reload]);
}

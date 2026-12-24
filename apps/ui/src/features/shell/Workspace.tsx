import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { SettingsClient } from "../../lib/ipc.js";

/** The client the page asks the owner through, and the workspace it acts in. */
export interface Workspace {
  readonly client: SettingsClient;
  readonly workspaceId: string;
}

const WorkspaceContext = createContext<Workspace | undefined>(undefined);

/** The main admin's principal: whom a page opened from a terminal's link acts for, and every page of one person's Tavi. */
export const MAIN_ADMIN = "operator";

const PersonContext = createContext<string>(MAIN_ADMIN);

const AdminContext = createContext(true);

type PeopleNames = Readonly<Record<string, string>>;
const PeopleContext = createContext<PeopleNames | undefined>(undefined);

/** The workspace's time zone (its settings' `timezone`); undefined until known, which formats in the browser's own. */
export const TimeZoneContext = createContext<string | undefined>(undefined);

/** The client, the workspace, its time zone, its people, whom the page acts for and whether they are an admin, for every view under it: the shell provides them once. */
export function WorkspaceProvider({
  client,
  workspaceId,
  timeZone,
  person = MAIN_ADMIN,
  admin = true,
  people,
  children,
}: {
  readonly client: SettingsClient;
  readonly workspaceId: string;
  readonly timeZone: string | undefined;
  readonly person?: string | undefined;
  readonly admin?: boolean | undefined;
  readonly people?: PeopleNames | undefined;
  readonly children: ReactNode;
}) {
  const workspace = useMemo(() => ({ client, workspaceId }), [client, workspaceId]);
  return (
    <WorkspaceContext.Provider value={workspace}>
      <PersonContext.Provider value={person}>
        <AdminContext.Provider value={admin}>
          <PeopleContext.Provider value={people}>
            <TimeZoneContext.Provider value={timeZone}>{children}</TimeZoneContext.Provider>
          </PeopleContext.Provider>
        </AdminContext.Provider>
      </PersonContext.Provider>
    </WorkspaceContext.Provider>
  );
}

/** The client and workspace the page acts in, for a view under `WorkspaceProvider`. */
export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (workspace === undefined) throw new Error("useWorkspace needs a WorkspaceProvider above it");
  return workspace;
}

/** The workspace's time zone, for a view that shows a time without being handed one. */
export function useTimeZone(): string | undefined {
  return useContext(TimeZoneContext);
}

/** The workspace's people's names by principal, the main admin's left out; undefined until known. */
export function usePeople(): PeopleNames | undefined {
  return useContext(PeopleContext);
}

/** The principal the page acts for: "you", in what it says of who did something. */
export function usePerson(): string {
  return useContext(PersonContext);
}

/** The scopes an approval can be given for by whoever answers it: "always" is a rule for the household, so an admin's. */
export const scopesFor = <S extends string>(admin: boolean, scopes: readonly S[]): readonly S[] =>
  admin ? scopes : scopes.filter((scope) => scope !== "always");

/**
 * Whether the page's person may change what the household shares: its models, apps, rules and settings.
 * The owner refuses a member's request for those, so a view offers them to an admin only.
 */
export function useAdmin(): boolean {
  return useContext(AdminContext);
}

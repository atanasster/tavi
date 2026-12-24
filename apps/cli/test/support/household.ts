import { join } from "node:path";

import type { IpcCaller, PeopleRepositoryPort, PersonRole, SignInEnterResult } from "@tavi/contracts";
import { nodeScheduler, openConnection, openSocket, type Connection } from "@tavi/client/node";
import { readDiscovery, readToken } from "@tavi/runtime";
import { capture } from "@tavi/test-support";

import type { TaviRuntimeOptions } from "../../src/runtime/types.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { SqliteStore } from "./database-fixture.js";
import { PASSWORD } from "./hub-owner.js";
import { fixtureRuntimeOptions } from "./serve-fixture.js";

let requests = 0;

export interface Address {
  readonly endpoint: string;
  readonly sessionId: string;
  readonly token: string;
}

/** An owner a test runs, and where it answers. */
export interface RunningOwner extends Address {
  readonly handle: ServeHandle;
}

/** Where the owner of a data directory answers, as it published it. */
export function addressOf(directory: string): Address {
  const found = readDiscovery(directory);
  const token = readToken(directory);
  if (found === undefined || token === undefined) throw new Error("serve did not publish discovery");
  return { endpoint: found.endpoint, sessionId: found.sessionId, token };
}

/** Asks the owner on one connection: a page's requests name who is signed in on it. */
export interface Asker {
  readonly connection: Connection;
  readonly ask: (command: string, payload: unknown, caller?: IpcCaller) => ReturnType<Connection["request"]>;
}

/** Whatever stops what a test started, in the order it was started. */
type Running = (() => unknown)[];

export async function connectTo(address: Address, running: Running, client?: "bridge"): Promise<Asker> {
  const connection = await openConnection(await openSocket(address.endpoint), address, {
    scheduler: nodeScheduler,
    ...(client === undefined ? {} : { client }),
  });
  running.push(() => connection.close());
  return {
    connection,
    ask: async (command, payload, caller) =>
      await connection.request(command, payload, `r${String((requests += 1))}`, caller === undefined ? {} : { caller }),
  };
}

export interface OwnerOptions {
  /** What is in the database before the owner opens it. */
  readonly prepare?: (people: PeopleRepositoryPort) => Promise<unknown>;
  readonly runtime?: Partial<TaviRuntimeOptions>;
  readonly overrides?: Parameters<typeof serve>[3];
}

export async function ownerOf(
  directory: string,
  running: Running,
  { prepare, runtime, overrides }: OwnerOptions = {},
): Promise<RunningOwner> {
  if (prepare !== undefined) {
    const store = await SqliteStore.open({ databasePath: join(directory, "tavi.sqlite") });
    await prepare(store.repositories.people);
    await store.close();
  }
  const handle = await serve(
    fixtureRuntimeOptions(directory, runtime),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    capture().io,
    overrides,
  );
  running.push(() => handle.shutdown("test"));
  return { handle, ...addressOf(directory) };
}

/** An owner whose main admin has a password, a terminal and the bridge attached to it, and a way to sign in. */
export async function householdOf(directory: string, running: Running, options?: OwnerOptions) {
  const owner = await ownerOf(directory, running, options);
  const terminal = await connectTo(owner, running);
  const bridge = await connectTo(owner, running, "bridge");
  const done = async (asked: ReturnType<Asker["ask"]>): Promise<unknown> => {
    const answer = await asked;
    if (!answer.ok) throw new Error(answer.error?.message ?? "refused");
    return answer.result;
  };
  await done(terminal.ask("hub", { action: "on", password: PASSWORD }));
  const signIn = async (label: string, name = "Admin") => {
    const device = { label, via: "lan" };
    const { token, signIn: made } = (await done(
      bridge.ask("sign-in", { action: "enter", name, password: PASSWORD, keep: true, device }),
    )) as SignInEnterResult;
    return { token, caller: { personId: made.personId, signInId: made.signInId } };
  };
  /** Give somebody a password at the terminal, and sign them in. */
  const join = async (name: string) => {
    await done(terminal.ask("people", { action: "set-password", name, next: PASSWORD }));
    return await signIn(`${name}'s phone`, name);
  };
  return { owner, terminal, bridge, signIn, join };
}

/** Sam, with an account beside the main admin's: a member, unless they are made an admin. */
export const SAM = "p-sam";
export const withSam = async (people: PeopleRepositoryPort, role: PersonRole = "member"): Promise<unknown> =>
  await people.add({
    workspaceId: "default",
    principalId: SAM,
    name: "Sam",
    role,
    state: "active",
    now: "2026-03-01T00:00:00.000Z",
  });

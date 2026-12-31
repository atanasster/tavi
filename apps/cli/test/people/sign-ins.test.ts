import type { PeopleRepositoryPort, Person } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openSignIns, type Entered, type SignIns } from "../../src/features/people/sign-ins.js";
import { createThrottle, type Throttle } from "../../src/features/people/throttle.js";
import { SqliteStore } from "../support/database-fixture.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const PASSWORD = "three small green boats";
const device = { label: "Safari on iPhone", via: "lan" } as const;

const opened: SignIns[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const signIns of opened.splice(0)) signIns.close();
});

/** A household of one, the main admin, on a clock the test moves. */
async function household(wrap: (people: PeopleRepositoryPort) => PeopleRepositoryPort = (people) => people) {
  const store = await SqliteStore.open({ databasePath: ":memory:" });
  const people = wrap(store.repositories.people);
  let at = Date.parse("2026-03-01T08:00:00.000Z");
  let ids = 0;
  const errors: string[] = [];
  const ended: string[] = [];
  const open = async (): Promise<SignIns> => {
    const signIns = await openSignIns({
      people,
      workspaceId: "default",
      now: () => at,
      newId: () => `s${String((ids += 1))}`,
      onError: (message) => errors.push(message),
    });
    opened.push(signIns);
    signIns.onEnded((id) => ended.push(id));
    return signIns;
  };
  const admin = async (): Promise<Person> => {
    const person = await people.get("default", "operator");
    if (person === undefined) throw new Error("no main admin");
    return person;
  };
  const signIns = await open();
  await signIns.setPassword(await admin(), PASSWORD);
  return {
    store,
    people,
    signIns,
    admin,
    open,
    errors,
    ended,
    pass: (ms: number) => {
      at += ms;
    },
  };
}

const enter = (signIns: SignIns, password = PASSWORD, keep = true, name = "Admin"): Promise<Entered> =>
  signIns.enter({ name, password, keep, device });
async function signedIn(signIns: SignIns, keep = true) {
  const entered = await enter(signIns, PASSWORD, keep);
  if (entered.kind !== "in") throw new Error(`not signed in: ${entered.kind}`);
  const { token, signIn } = entered.result;
  return { token, id: signIn.signInId, caller: { personId: signIn.personId, signInId: signIn.signInId } };
}

describe("signing in", () => {
  it("answers a token for the right name and password, and keeps only its digest", async () => {
    const { signIns, store } = await household();
    const entered = await enter(signIns, PASSWORD, true, " ADMIN ");
    expect(entered).toMatchObject({ kind: "in", result: { signIn: { personId: "operator", name: "Admin", keep: true } } });
    const { token, id, caller } = await (async () => {
      if (entered.kind !== "in") throw new Error("not in");
      const { token, signIn } = entered.result;
      return { token, id: signIn.signInId, caller: { personId: "operator", signInId: signIn.signInId } };
    })();
    expect(token).toMatch(/^[\w-]{43}$/);
    const rows = store.handle.prepare("SELECT * FROM tavi_sign_ins").all();
    expect(rows).toMatchObject([{ id, token_sha256: sha256Hex(token), label: "Safari on iPhone", via: "lan" }]);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(signIns.isLive(caller)).toBe(true);
    // A sign-in is one person's: nobody else is let in on it.
    expect(signIns.isLive({ ...caller, personId: "p-sam" })).toBe(false);
    expect(await signIns.resolve(token)).toMatchObject({ signInId: id, personId: "operator" });
    expect(await signIns.resolve("x".repeat(43))).toBeUndefined();
  });

  it("says the same of a wrong password, a name nobody has, and a person with no account", async () => {
    const { signIns, people, pass } = await household();
    await people.add({
      workspaceId: "default",
      principalId: "leo",
      name: "Leo",
      role: "member",
      state: "no-sign-in",
      now: "2026-03-01T00:00:00.000Z",
    });
    expect(await enter(signIns, "wrong password")).toEqual({ kind: "wrong" });
    expect(await enter(signIns, PASSWORD, true, "Nobody")).toEqual({ kind: "wrong" });
    expect(await enter(signIns, PASSWORD, true, "Leo")).toEqual({ kind: "wrong" });
    pass(HOUR);
    // Taken out: the password is no way in any more.
    await people.changePassword({ workspaceId: "default", principalId: "leo" }, { hash: "anything", now: "2026-03-01T08:30:00.000Z" });
    await people.update({ workspaceId: "default", principalId: "leo" }, { state: "removed", removedAt: "2026-03-01T09:00:00.000Z" });
    expect(await enter(signIns, PASSWORD, true, "Leo")).toEqual({ kind: "wrong" });
  });

  it("waits longer after each wrong password, whoever's name it is, and not after the right one", async () => {
    const { signIns, pass } = await household();
    for (const name of ["Admin", "Nobody"]) {
      expect(await enter(signIns, "wrong password", true, name)).toEqual({ kind: "wrong" });
      expect(await enter(signIns, PASSWORD, true, name)).toEqual({ kind: "wait", forMs: 1000 });
      pass(1000);
      expect(await enter(signIns, "wrong password", true, name)).toEqual({ kind: "wrong" });
      pass(1000);
      expect(await enter(signIns, PASSWORD, true, name)).toEqual({ kind: "wait", forMs: 1000 });
      pass(1000);
    }
    expect((await enter(signIns)).kind).toBe("in");
    expect((await enter(signIns)).kind).toBe("in");
  });

  it("takes many tries sent together as one", async () => {
    const { signIns } = await household();
    const tried = await Promise.all(Array.from({ length: 10 }, async () => await enter(signIns, "wrong password")));
    expect(tried.filter((one) => one.kind === "wrong")).toHaveLength(1);
    expect(tried.filter((one) => one.kind === "wait")).toHaveLength(9);
  });
});

describe("how long it lasts", () => {
  it("is thirty days from the last use when kept, written down at most hourly", async () => {
    const { signIns, store, pass } = await household();
    const { caller, token } = await signedIn(signIns);
    const seen = (): unknown => store.handle.prepare("SELECT last_seen_at FROM tavi_sign_ins").pluck().get();
    const first = seen();
    pass(HOUR - 1);
    expect(signIns.isLive(caller)).toBe(true);
    await signIns.resolve(token);
    expect(seen()).toBe(first);
    pass(20 * DAY);
    expect(signIns.isLive(caller)).toBe(true);
    await vi.waitFor(() => expect(seen()).not.toBe(first));
    pass(29 * DAY);
    expect(await signIns.resolve(token)).toBeDefined();
    pass(30 * DAY);
    expect(signIns.isLive(caller)).toBe(false);
    expect(await signIns.resolve(token)).toBeUndefined();
  });

  it("is twelve hours from signing in otherwise, however much it is used", async () => {
    const { signIns, pass } = await household();
    const { caller } = await signedIn(signIns, false);
    pass(7 * HOUR);
    expect(signIns.isLive(caller)).toBe(true);
    pass(5 * HOUR);
    expect(signIns.isLive(caller)).toBe(false);
  });

  it("outlives the owner, and one that ended stays ended", async () => {
    const { signIns, open } = await household();
    const [kept, left] = [await signedIn(signIns), await signedIn(signIns)];
    expect(await signIns.end(left.id)).toBe(true);
    const again = await open();
    expect([again.isLive(kept.caller), again.isLive(left.caller)]).toEqual([true, false]);
    expect(await again.resolve(kept.token)).toBeDefined();
    expect(await again.resolve(left.token)).toBeUndefined();
  });

  it("is told to whoever watches when its time passes with nobody asking", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { signIns, pass, ended } = await household();
    const { id } = await signedIn(signIns, false);
    pass(11 * HOUR);
    vi.advanceTimersByTime(11 * HOUR);
    expect(ended).toEqual([]);
    pass(HOUR);
    vi.advanceTimersByTime(HOUR + 1);
    expect(ended).toEqual([id]);
  });
});

describe("ending one", () => {
  it("signs out that device at once, and says so once", async () => {
    const { signIns, ended } = await household();
    const [phone, laptop] = [await signedIn(signIns), await signedIn(signIns)];
    expect([await signIns.end(phone.id), await signIns.end(phone.id)]).toEqual([true, false]);
    expect(ended).toEqual([phone.id]);
    expect([signIns.isLive(phone.caller), signIns.isLive(laptop.caller)]).toEqual([false, true]);
    expect((await signIns.list("operator")).map((one) => one.id)).toEqual([laptop.id]);
  });

  it("goes with a new password, on every device but the one that set it", async () => {
    const { signIns, ended, admin, pass } = await household();
    const [phone, laptop, tablet] = [await signedIn(signIns), await signedIn(signIns), await signedIn(signIns)];
    await signIns.setPassword(await admin(), "four wooden garden chairs", { except: laptop.id });
    expect([...ended].sort()).toEqual([phone.id, tablet.id].sort());
    expect(signIns.isLive(laptop.caller)).toBe(true);
    expect((await enter(signIns)).kind).toBe("wrong");
    pass(1000);
    expect((await enter(signIns, "four wooden garden chairs")).kind).toBe("in");
  });

  it("catches a sign-in under way with the old password", async () => {
    // The new password lands while the sign-in is being written, and while the old one is being checked.
    for (const during of ["addSignIn", "passwordOf"] as const) {
      let meanwhile: (() => Promise<void>) | undefined;
      const { signIns, admin } = await household((people) => ({
        ...people,
        [during]: async (...args: never[]) => {
          const answer = await (people[during] as (...given: never[]) => Promise<unknown>)(...args);
          const once = meanwhile;
          meanwhile = undefined;
          await once?.();
          return answer;
        },
      }));
      const person = await admin();
      meanwhile = async () => void (await signIns.setPassword(person, "four wooden garden chairs"));
      const entered = await enter(signIns).catch((error: unknown) => error);
      expect(entered, during).not.toMatchObject({ kind: "in" });
      expect(await signIns.list("operator"), during).toEqual([]);
    }
  });
});

it("asks for the password early where it has to hold for a while yet", async () => {
  const { signIns, admin, pass } = await household();
  const { id } = await signedIn(signIns);
  const TEN = HOUR / 6;
  pass(TEN);
  expect(await signIns.confirm(id, await admin(), undefined)).toBe("confirmed");
  expect(await signIns.confirm(id, await admin(), undefined, TEN)).toBe("needed");
  expect(await signIns.confirm(id, await admin(), PASSWORD, TEN)).toBe("confirmed");
  pass(TEN);
  expect(await signIns.confirm(id, await admin(), undefined)).toBe("confirmed");
});

it("stores a password again at today's cost once it is typed", async () => {
  const { signIns, people } = await household();
  // "password" as an older, cheaper hash.
  const ref = { workspaceId: "default", principalId: "operator" };
  const today = await people.passwordOf(ref);
  const { argon2Sync } = await import("node:crypto");
  const nonce = Buffer.from("0123456789abcdef");
  const hash = argon2Sync("argon2id", { message: PASSWORD, nonce, tagLength: 32, memory: 64, passes: 1, parallelism: 1 });
  const plain = (bytes: Buffer): string => bytes.toString("base64").replaceAll("=", "");
  await people.rehashPassword(ref, today ?? "", `$argon2id$v=19$m=64,t=1,p=1$${plain(nonce)}$${plain(hash)}`);
  expect((await enter(signIns)).kind).toBe("in");
  expect(await people.passwordOf(ref)).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(await people.passwordOf(ref)).not.toBe(today);
  expect((await enter(signIns)).kind).toBe("in");
});

describe("changing a password", () => {
  const NEXT = "four wooden garden chairs";

  it("is refused when another change came between the check and the write", async () => {
    const { signIns, admin } = await household();
    const person = await admin();
    const laptop = await signedIn(signIns);
    const checked = await signIns.check(person, PASSWORD);
    if (checked === "wrong" || "waitMs" in checked) throw new Error("the password is right");
    expect(await signIns.setPassword(person, NEXT, { except: laptop.id })).toBe(true);
    expect(await signIns.setPassword(person, "an older idea of mine", { instead: checked.stored })).toBe(false);
    expect(signIns.isLive(laptop.caller)).toBe(true);
    expect((await enter(signIns, NEXT)).kind).toBe("in");
  });

  it("waits after its own wrong tries, not after a stranger's at the sign-in page", async () => {
    const { signIns, admin } = await household();
    const person = await admin();
    expect((await enter(signIns, "wrong password")).kind).toBe("wrong");
    expect((await enter(signIns)).kind).toBe("wait");
    expect(await signIns.check(person, PASSWORD)).toHaveProperty("stored");
    expect(await signIns.check(person, "wrong password")).toBe("wrong");
    expect(await signIns.check(person, PASSWORD)).toEqual({ waitMs: 1000 });
  });

  it("holds nothing against a try that was never checked", async () => {
    let broken = false;
    const { signIns } = await household((people) => ({
      ...people,
      byName: async (...given) => {
        if (broken) throw new Error("the database is busy");
        return await people.byName(...given);
      },
    }));
    broken = true;
    await expect(enter(signIns)).rejects.toThrow("the database is busy");
    broken = false;
    expect((await enter(signIns)).kind).toBe("in");
  });
});

describe("the wait between wrong passwords", () => {
  /** The wait a try is told of, or 0 when it is taken. */
  const waitOf = (throttle: Throttle, key: string): number => {
    const taken = throttle.take(key);
    return "waitMs" in taken ? taken.waitMs : 0;
  };

  it("doubles from a second to five minutes, and is forgotten after an hour's quiet", () => {
    let at = 0;
    const throttle = createThrottle(() => at);
    const waits = Array.from({ length: 12 }, () => {
      expect(waitOf(throttle, "sam")).toBe(0);
      const wait = waitOf(throttle, "sam");
      at += wait;
      return wait / 1000;
    });
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300]);
    at += HOUR + 1;
    waitOf(throttle, "sam");
    expect(waitOf(throttle, "sam")).toBe(1000);
  });

  it("is not lost however many names a stranger makes up", () => {
    const throttle = createThrottle(() => 0);
    throttle.take("sam");
    for (let name = 0; name < 20_000; name += 1) throttle.take(`made up ${String(name)}`);
    expect(waitOf(throttle, "sam")).toBe(1000);
  });
});

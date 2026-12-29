import { decodeLinkLine, encodeLinkLine, LinkServerMessageSchema, type LinkCapability, type LinkClientMessage } from "@tavi/contracts";
import { freePort } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { checkLinkOnCable, checkLinkOnNetwork } from "../../src/features/door/check-link.js";
import { soundDrift, type AtTheBoard } from "../../src/features/door/link-check.js";
import type { SerialLine } from "../../src/features/device/serial-line.js";
import { benchBoard, EVERYTHING, type Faults } from "../support/bench-board.js";
import { delay } from "@tavi/test-support";
import { dialDoor, household, listens, type LinkClient } from "../support/link-client.js";

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

const SHORT = { dialMs: 3_000, refusedMs: 150, pingMs: 10, streamMs: 1_200, soundMs: 300, personMs: 500, log: () => undefined };

describe("the check of a client on the network", () => {
  /** Of the last check: its port, and the connections the client had. */
  let ran: { readonly port: number; readonly clients: readonly LinkClient[] };
  const checked = async (caps: readonly object[], faults: Faults = {}, over: object = {}, proof: object = { pair: "123456" }) => {
    const { root } = household();
    const port = await freePort();
    let person: AtTheBoard | undefined;
    ran = { port, clients: [] };
    const checks = await checkLinkOnNetwork({
      ...SHORT,
      addresses: ["127.0.0.1"],
      port,
      root,
      takes: (given) => Object.values(proof).includes(given),
      person: { say: (text) => person?.say(text), confirm: async (text) => (await person?.confirm(text)) === true },
      onReady: async () => {
        const client = benchBoard(port, root.certificate, proof, caps, faults);
        running.push(client.stop);
        ({ person } = client);
        ran = { port, clients: client.clients };
        return true;
      },
      ...over,
    });
    return new Map(checks.map(({ name, result, detail }) => [name, `${result}: ${detail}`]));
  };
  const results = (rows: ReadonlyMap<string, string>) => Object.fromEntries([...rows].map(([name, row]) => [name, row.split(":")[0]]));

  it("passes one that does all it declares, and skips what is checked elsewhere", async () => {
    const rows = results(await checked(EVERYTHING));
    const skipped = ["motion wheels", "reading rain"];
    expect(Object.entries(rows).filter(([name, result]) => result !== (skipped.includes(name) ? "skipped" : "pass"))).toEqual([]);
    expect(Object.keys(rows)).toEqual([
      ...["certificate", "pair", "round trip", "still eye", "stream eye", "sound mic", "speaker mouth", "sensor air", "input top", "cue"],
      ...["gateway", "motion wheels", "text", "clock", "brief", "remind", "live", "live, taken off", "card", "manifest"],
      ...["calls", "settings", "reading soil", "reading rain", "sensor sink", "sensors, not taken"],
      ...["health", "battery", "messages", "reconnection", "token refused"],
    ]);
    // A tone as the door says anything: frames of 20 ms, and silence for the last.
    const tone = ran.clients.flatMap(({ frames }) => frames);
    expect(tone.map(({ header }) => [header.tick, header.last])).toEqual(Array.from({ length: 51 }, (_, tick) => [tick, tick === 50]));
    expect([tone.every(({ payload }) => payload.byteLength === 640), tone.at(-1)?.payload.every((byte) => byte === 0)]).toEqual([
      true,
      true,
    ]);
    // The light for a yes is a serial board's alone.
    const cues = ran.clients.flatMap(({ messages }) => messages.filter(({ type }) => type === "cue"));
    expect(cues.map(({ cue, confirm }) => [cue, confirm])).toEqual([
      ["listening", false],
      ["idle", false],
    ]);
    expect(await listens(ran.port)).toBe(false);
  });

  it("says which reading its manifest declares is never sent, and which is sent that it does not", async () => {
    const rows = await checked(
      EVERYTHING.filter(({ cap }) => cap === "manifest"),
      { misnames: true },
    );
    expect(rows.get("reading soil")).toMatch(/^fail: none in /u);
    expect(rows.get("reading sol")).toBe("fail: its manifest declares none of that id");
  });

  it("says which sensor that says a state is not said, and fails one that ends when a server cannot read it", async () => {
    const caps = EVERYTHING.filter(({ cap }) => cap === "manifest");
    expect((await checked(caps, { states: "silent" })).get("sensor sink")).toMatch(/^fail: it did not say how it is in /u);
    expect((await checked(caps, { states: "misnamed" })).get("event sin")).toBe("fail: its manifest declares none of that id");
    expect((await checked(caps, { states: "offended" })).get("sensors, not taken")).toMatch(/^fail: it does not go on /u);
  });

  it("fails one that answers a call of a tool it does not have as one it has, or not at all", async () => {
    const caps = EVERYTHING.filter(({ cap }) => cap === "manifest");
    expect((await checked(caps, { calls: "takes" })).get("calls")).toBe("fail: it answered a tool it does not have with yes, not unknown");
    expect((await checked(caps, { calls: "silent" })).get("calls")).toMatch(/^fail: a call was not answered in /u);
  });

  it("fails one that does not say what a setting of its own has, or takes one it does not have", async () => {
    const caps = EVERYTHING.filter(({ cap }) => cap === "manifest");
    expect((await checked(caps)).get("settings")).toBe("pass: it says what its one has, and refuses one that it does not have");
    expect((await checked(caps, { settings: "silent" })).get("settings")).toMatch(
      /^fail: it does not say what is in force of volume, in /u,
    );
    expect((await checked(caps, { settings: "takes" })).get("settings")).toBe(
      "fail: it answered a change of a setting it does not have with applied, not unknown",
    );
  });

  it("asks nobody when nobody is there", async () => {
    const rows = await checked(EVERYTHING, {}, { person: undefined });
    for (const name of ["speaker mouth", "input top", "cue", "text", "clock", "brief", "remind", "live", "card"])
      expect(rows.get(name), name).toMatch(/^skipped: .*nobody is asked$/u);
    expect(rows.get("sound mic")).toMatch(/^pass: /u);
  });

  it("fails one for each thing it does wrong", async () => {
    const [eye, mic, , , top] = EVERYTHING;
    const caps = [eye, mic, { cap: "battery" }, top, { cap: "sensor", id: "gone", family: "air", rateHz: 50 }] as readonly object[];
    const rows = await checked(caps, {
      trustsAnyone: true,
      insists: "always",
      still: 1_700,
      fps: 10,
      loses: 1,
      pressAgeMs: 400,
      level: false,
    });
    expect(results(rows)).toEqual({
      certificate: "fail",
      pair: "pass",
      "round trip": "pass",
      "still eye": "fail",
      "stream eye": "fail",
      "sound mic": "fail",
      "input top": "fail",
      "sensor gone": "fail",
      health: "pass",
      battery: "fail",
      messages: "pass",
      reconnection: "pass",
      "token refused": "fail",
    });
    expect((await checked([], { comesBack: false })).get("reconnection")).toMatch(/^fail: not back in/u);
  });

  it("fails a microphone that dies or goes on, a reading of another kind, a message none can read and one more dial", async () => {
    const [, mic] = EVERYTHING;
    // Its sound is on the slot after the first.
    const caps = [{ cap: "sensor", id: "air", family: "floor", rateHz: 50 }, mic, { cap: "wake", word: "tavi" }] as readonly object[];
    const dead = await checked(caps, { dies: 5, garbles: true, insists: "once" }, { soundMs: 1_400 });
    expect(dead.get("sound mic")).toMatch(/^fail: 0\.1 s of sound in the 1\.4 s it was listened to, 0 frames lost/u);
    expect(dead.get("sensor air")).toBe("fail: no reading in 2.0 s, but quantity, which is none of floor");
    expect(dead.get("messages")).toBe("fail: 2 of what it sent could not be read (malformed)");
    expect(dead.get("wake")).toMatch(/^skipped: the door does not take it yet/u);
    expect(dead.get("token refused")).toBe("fail: it dialled again with the same token");
    const pad = { cap: "sensor", id: "pad", family: "touch", rateHz: 10 };
    const loud = await checked([pad, mic] as readonly object[], { goesOn: true });
    expect(loud.get("sound mic")).toMatch(/^fail: .*, and it went on after it was told to stop$/u);
    expect(loud.get("sensor pad")).toBe("pass: it reads");
    for (const [touched, row] of [
      [false, /^skipped/u],
      [true, /^pass/u],
    ] as const)
      expect((await checked([pad], { touched }, { person: undefined })).get("sensor pad")).toMatch(row);
    const other = await checked([{ ...pad, id: "air" }], {}, { person: undefined });
    expect(other.get("sensor air")).toMatch(/^fail: no reading in .*, but quantity, which is none of touch$/u);
  });

  it("judges the one it let in, whoever else dials", async () => {
    const { root: another } = household();
    for (const trustsAnyone of [false, true]) {
      const { root } = household();
      const port = await freePort();
      let isOver = false;
      const other = async (): Promise<void> => {
        for (; !isOver; await delay(15)) await dialDoor(port, another.certificate, { host: "[::1]" }).catch(() => undefined);
      };
      const checks = await checkLinkOnNetwork({
        ...SHORT,
        addresses: ["127.0.0.1", "::1"],
        port,
        root,
        takes: (code) => code === "123456",
        onReady: async (opened) => {
          expect(opened).toEqual(["127.0.0.1", "::1"]);
          void other();
          // The other has met the stranger by then, and this one has not.
          setTimeout(() => running.push(benchBoard(port, root.certificate, { pair: "123456" }, [], { trustsAnyone }).stop), 200);
          return true;
        },
      });
      isOver = true;
      const rows = results(new Map(checks.map(({ name, result }) => [name, result])));
      expect(rows).toMatchObject({
        certificate: trustsAnyone ? "fail" : "pass",
        pair: "pass",
        reconnection: "pass",
        "token refused": "pass",
      });
    }
  });

  it("says why one was not let in, and waits as long as a person needs to set it up", async () => {
    const wrong = await checked([], {}, { takes: () => false, dialMs: 100, setUpMs: 5_000 });
    expect([...wrong]).toEqual([["let in", "fail: it was not let in: it was refused with pair"]]);
    const { root } = household();
    const deaf = await checked([], {}, { root, dialMs: 100 });
    expect([...deaf]).toEqual([["let in", expect.stringMatching(/^fail: what dialled went no further/u)]]);
    const late = { dialMs: 1_000, setUpMs: 5_000 };
    const port = await freePort();
    const own = household();
    const checks = await checkLinkOnNetwork({
      ...SHORT,
      ...late,
      addresses: ["127.0.0.1"],
      port,
      root: own.root,
      takes: () => true,
      onReady: async () => {
        setTimeout(() => running.push(benchBoard(port, own.root.certificate, { pair: "123456" }, []).stop), 1_300);
        return true;
      },
    });
    expect(checks.at(-1)).toMatchObject({ name: "token refused", result: "pass" });
  });

  it("lets in a unit with its ticket, once it was told that it waits, and has it erase that at the end", async () => {
    const unit = { id: "0a".repeat(16), kind: "bench", store: "open" };
    const rows = await checked([{ cap: "display", id: "face" }], {}, { person: undefined }, { ticket: "5e".repeat(32), unit });
    expect(rows.get("display face")).toMatch(/^skipped: .*tavi display pair$/u);
    expect(rows.get("join")).toBe("pass: let in with its ticket");
    expect(rows.get("token refused")).toMatch(/^pass/u);
    expect(ran.clients.map(({ messages }) => messages.some(({ type }) => type === "released"))).toEqual([false, false, true]);
  });

  it("says that nothing came, and that its port is taken", async () => {
    const nobody = { onReady: undefined, dialMs: 30 };
    expect([...(await checked([], {}, nobody))]).toEqual([["certificate", "fail: nothing dialled in 0 s"]]);
    expect([...(await checked([], {}, { onReady: async () => false }))]).toEqual([]);
    expect([...(await checked([], {}, { addresses: ["203.0.113.1"] }))]).toEqual([["listening", expect.stringMatching(/^fail: port/u)]]);
  });
});

describe("the check of a board on a cable", () => {
  /** A board that answers each ping of a line it takes: any at all, or only those its hello said fit. */
  const cable = (takes: number, caps: readonly LinkCapability[] = [], pulledMs?: number) => {
    let isPulled = (): void => undefined;
    let hear = (_chunk: string): void => undefined;
    let seq = 0;
    const heard: ((chunk: string) => void)[] = [];
    const say = (message: LinkClientMessage): void => hear(`${encodeLinkLine(++seq, message)}\n`);
    const line: SerialLine = {
      write: (text) => {
        for (const one of text.split("\n")) {
          if (one === "" || one.length > takes) continue;
          const read = decodeLinkLine(one, LinkServerMessageSchema, 4_096);
          if (read.ok && read.message.type === "ping") {
            const { n } = read.message;
            setTimeout(() => say({ type: "pong", n }), 1);
          }
        }
        return true;
      },
      onData: (listener) => {
        heard.push(listener);
        hear = (chunk) => heard.forEach((one) => one(chunk));
      },
      onClose: (listener) => {
        const before = isPulled;
        isPulled = () => {
          before();
          listener();
        };
      },
      destroy: () => undefined,
    };
    const begins = setTimeout(() => {
      if (pulledMs === 0) return isPulled();
      say({ type: "hello", link: 1, client: "uno-room", class: "S", board: "uno-r3", caps: caps.length, maxLine: 192 });
      caps.forEach((capability) => say({ ...capability, type: "cap" }));
      if (pulledMs !== undefined) setTimeout(() => isPulled(), pulledMs);
      const healthy = setInterval(() => say({ type: "health", uptime: 1 }), 30);
      running.push(() => clearInterval(healthy));
    }, 5);
    running.push(() => clearTimeout(begins));
    return line;
  };
  const checked = async (takes: number, ...rest: [caps?: readonly LinkCapability[], pulledMs?: number]) =>
    (await checkLinkOnCable(cable(takes, ...rest), { port: "/dev/ttyACM0", baud: 115_200 }, { ...SHORT, dialMs: 1_000 })).map(
      ({ name, result, detail }) => (name === "hello" && result === "fail" ? detail : `${name}: ${result}`),
    );

  it("holds it to the longest line it said it takes", async () => {
    expect(await checked(192)).toEqual(["hello: pass", "round trip: pass", "health: pass", "messages: pass", "maxLine: pass"]);
    expect((await checked(4_096)).at(-1)).toBe("maxLine: fail");
  });

  it("wants no manifest of one, and says that its port closed", async () => {
    const manifest = { cap: "manifest", digest: "0a".repeat(32), bytes: 900 } as LinkCapability;
    expect(await checked(192, [manifest])).toContain("manifest: skipped");
    expect((await checked(192, [], 30)).slice(-2)).toEqual(["messages: pass", "connection: fail"]);
    expect(await checked(192, [], 0)).toEqual([expect.stringMatching(/the port closed$/u)]);
  });
});

describe("the clock of a microphone", () => {
  /** Five seconds of frames of 100 ms, from a clock that runs `ppm` fast, each held up `late` ms on its way. */
  const frames = (ppm: number, late: (n: number) => number) =>
    Array.from({ length: 50 }, (_, n) => ({ atMs: (n * 100) / (1 + ppm / 1e6) + late(n), soundMs: (n + 1) * 100 }));

  it("is not taken to run wrong for a frame that was held up", () => {
    for (const held of [0, 49]) expect(Math.abs(soundDrift(frames(0, (n) => (n === held ? 50 : 0))))).toBeLessThan(1);
    for (const ppm of [-5_000, 5_000]) expect(Math.abs(soundDrift(frames(ppm, (n) => (n % 7) * 3)) - ppm)).toBeLessThan(1_000);
  });
});

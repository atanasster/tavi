import { describe, expect, it } from "vitest";

import { ollamaModelsFolder, readComputer, type ComputerReader } from "../../src/features/onboard/computer.js";
import { isHomeAddress, findHomeServers, homeServerAt } from "../../src/features/onboard/home-servers.js";

const GIB = 1024 ** 3;
const made = (over: Partial<ComputerReader> & { readonly gib?: number }): ComputerReader => ({
  platform: "linux",
  arch: "x64",
  totalMemory: () => (over.gib ?? 32) * GIB,
  run: () => Promise.reject(new Error("not here")),
  read: () => undefined,
  list: () => [],
  free: async () => 123_456_789_000,
  env: {},
  ...over,
});

describe("what a computer is, for the model it can run", () => {
  it("is a Mac with Apple's chip, whose memory the chip shares", async () => {
    expect(await readComputer(made({ platform: "darwin", arch: "arm64", gib: 24 }))).toEqual({
      memoryGb: 24,
      freeDiskGb: 123.5,
      graphics: { kind: "shared", memoryGb: 24 },
    });
    expect((await readComputer(made({ platform: "darwin", arch: "x64" }))).graphics).toBeUndefined();
  });

  it("is the largest NVIDIA card, on Linux and Windows alike", async () => {
    const run = async (command: string) => {
      if (command !== "nvidia-smi") throw new Error("not here");
      return "NVIDIA GeForce GTX 1050, 2048\nNVIDIA GeForce RTX 3060, 12288\n";
    };
    for (const platform of ["linux", "win32"] as const)
      expect((await readComputer(made({ platform, run }))).graphics).toEqual({
        kind: "card",
        name: "NVIDIA GeForce RTX 3060",
        memoryGb: 12,
      });
  });

  it("is a Radeon: a card by its own memory, one in the processor by the computer's", async () => {
    const vram = (bytes: number, processor = "AMD Ryzen 7 7840HS w/ Radeon 780M Graphics"): Partial<ComputerReader> => ({
      list: () => ["card0", "card0-HDMI-A-1", "renderD128"],
      read: (path) =>
        path === "/sys/class/drm/card0/device/mem_info_vram_total"
          ? `${String(bytes)}\n`
          : path === "/proc/cpuinfo"
            ? `model name\t: ${processor}\n`
            : undefined,
    });
    // A small card of its own, beside a processor without a chip.
    expect((await readComputer(made(vram(4 * GIB, "AMD Ryzen 5 5600X 6-Core Processor")))).graphics).toBeUndefined();
    expect((await readComputer(made(vram(16 * GIB)))).graphics).toEqual({ kind: "card", memoryGb: 16 });
    expect((await readComputer(made(vram(0.5 * GIB)))).graphics).toEqual({ kind: "shared", memoryGb: 32 });
    const windows = (lines: string) =>
      made({ platform: "win32", run: async (command) => (command === "powershell.exe" ? lines : Promise.reject(new Error("no"))) });
    expect((await readComputer(windows("AMD Radeon 780M Graphics|536870912\r\n"))).graphics).toEqual({
      kind: "shared",
      name: "AMD Radeon 780M Graphics",
      memoryGb: 32,
    });
    expect(
      (await readComputer(windows("AMD Radeon(TM) Graphics|2147483648\r\nAMD Radeon RX 7800 XT|17163091968\r\n"))).graphics,
    ).toMatchObject({
      kind: "card",
      name: "AMD Radeon RX 7800 XT",
    });
    expect((await readComputer(windows("Intel(R) UHD Graphics 770|134217728\r\n"))).graphics).toBeUndefined();
  });

  it("is a Raspberry Pi by its own name, and a computer with no chip a model runs well on", async () => {
    const pi = await readComputer(made({ arch: "arm64", gib: 8, read: () => "Raspberry Pi 5 Model B Rev 1.0\0" }));
    expect(pi).toMatchObject({ raspberryPi: true, memoryGb: 8 });
    expect(pi.graphics).toBeUndefined();
    expect(await readComputer(made({ free: async () => undefined }))).toEqual({ memoryGb: 32 });
  });

  it("has its free room read where Ollama keeps its models", () => {
    expect(ollamaModelsFolder(made({ env: { OLLAMA_MODELS: "/big/models" } }), "/home/a")).toBe("/big/models");
    expect(ollamaModelsFolder(made({}), "/home/a")).toBe("/home/a/.ollama/models");
    // The installer has it run as a service, under an account of its own.
    expect(ollamaModelsFolder(made({ list: () => ["man", "ollama"] }), "/home/a")).toBe("/usr/share/ollama/.ollama/models");
  });
});

describe("a model server on another computer at home", () => {
  /** Servers by origin, with how many models each has; every address asked is kept. */
  const home = (servers: Readonly<Record<string, number>>) => {
    const asked: string[] = [];
    const fetch = (async (input) => {
      const { origin } = new URL(String(input));
      asked.push(origin);
      const count = servers[origin];
      if (count === undefined) throw new TypeError("fetch failed");
      return Response.json({ data: Array.from({ length: count }, (_, at) => ({ id: `m${String(at)}` })) });
    }) as typeof globalThis.fetch;
    return { asked, fetch };
  };
  const interfaces = (...addresses: string[]) =>
    (() => ({ en0: addresses.map((address) => ({ address, family: "IPv4", internal: address === "127.0.0.1" })) })) as never;

  it("is found on the home's own network only, one with models first", async () => {
    const { asked, fetch } = home({ "http://192.168.1.9:1234": 0, "http://192.168.1.20:11434": 3 });
    const found = await findHomeServers({ fetch, interfaces: interfaces("127.0.0.1", "192.168.1.5", "8.8.4.4") });
    expect(found).toEqual([
      { address: "http://192.168.1.20:11434", preset: "ollama", models: 3 },
      { address: "http://192.168.1.9:1234", preset: "lmstudio", models: 0 },
    ]);
    expect(asked.every((origin) => origin.startsWith("http://192.168.1."))).toBe(true);
    // Not itself, whose own servers setup finds another way.
    expect(asked.some((origin) => origin.startsWith("http://192.168.1.5:"))).toBe(false);
    // Nor a private network between computers anywhere, nor the other end of a tunnel.
    const before = asked.length;
    expect(await findHomeServers({ fetch, interfaces: interfaces("8.8.4.4", "100.101.2.3") })).toEqual([]);
    const tunnel = (() => ({ tun0: [{ address: "10.8.0.2", netmask: "255.255.255.255", family: "IPv4", internal: false }] })) as never;
    expect(await findHomeServers({ fetch, interfaces: tunnel })).toEqual([]);
    expect(asked).toHaveLength(before);
  });

  it("is used by its name or address as a person writes it", async () => {
    const { fetch } = home({ "http://studio.local:11434": 2, "http://192.168.1.20:8088": 1 });
    const resolve = async (host: string) => (host === "studio.local" ? ["192.168.1.30"] : [host]);
    for (const written of ["studio.local", " http://studio.local:11434/v1 ", "studio.local:11434"])
      expect(await homeServerAt({ fetch, resolve }, written)).toEqual({
        address: "http://studio.local:11434",
        preset: "ollama",
        models: 2,
      });
    expect(await homeServerAt({ fetch, resolve }, "192.168.1.20:8088")).toEqual({
      address: "http://192.168.1.20:8088",
      preset: "custom",
      models: 1,
    });
    await expect(homeServerAt({ fetch, resolve }, "192.168.1.77")).rejects.toThrow("no model server answers there");
    // A name of the internet's that leads home is used by the address it leads to now.
    const led = async () => ["192.168.1.20"];
    expect(await homeServerAt({ fetch, resolve: led }, "models.example.com:8088")).toMatchObject({ address: "http://192.168.1.20:8088" });
    // Behind a proxy, at the usual port of what is written.
    const proxied = home({ "https://models.home.arpa": 1 });
    expect(await homeServerAt({ fetch: proxied.fetch, resolve: led }, "https://models.home.arpa")).toMatchObject({
      address: "https://models.home.arpa",
      preset: "custom",
    });
  });

  it("is never one on the internet, nor what a name points to there", async () => {
    const { asked, fetch } = home({});
    const resolve = async (host: string) =>
      host === "tricky.example" ? ["192.168.1.2", "93.184.216.34"] : host === "nobody" ? [] : [host];
    await expect(homeServerAt({ fetch, resolve }, "8.8.8.8")).rejects.toThrow("not on your home network");
    await expect(homeServerAt({ fetch, resolve }, "tricky.example")).rejects.toThrow("not on your home network");
    await expect(homeServerAt({ fetch, resolve }, "nobody")).rejects.toThrow("no computer has that name");
    for (const written of ["http://a:b@192.168.1.2", "192.168.1.2/admin", "http://"])
      await expect(homeServerAt({ fetch, resolve }, written), written).rejects.toThrow("not an address");
    expect(asked).toEqual([]);
  });

  it.each([
    ["10.0.0.1", true],
    ["172.16.0.1", true],
    ["172.32.0.1", false],
    ["192.168.0.1", true],
    ["100.100.1.1", true],
    ["100.128.0.1", false],
    ["1.1.1.1", false],
    ["::ffff:192.168.1.1", true],
    ["fd12:3456::1", true],
    ["fe80::1", true],
    ["2606:4700::1111", false],
    ["192.168.1.999", false],
  ])("%s is a home's own: %s", (address, own) => {
    expect(isHomeAddress(address)).toBe(own);
  });
});

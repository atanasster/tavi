import { describe, expect, it } from "vitest";

import { servedHosts } from "../../src/features/hub/hosts.js";

const OWN = "http://127.0.0.1:8130";

describe("the hosts the web UI answers to", () => {
  const network = {
    addresses: ["192.168.1.20", "fd00::20"],
    names: ["Study.local", "study.example.ts.net"],
    urls: ["https://study.example.ts.net", "http://plain.example", "not a url"],
  };

  it("names a page's origin by the host asked for", () => {
    const { originOf, origins } = servedHosts(OWN, 8130, network);
    const asked = (host: string) => originOf(host, "network");
    expect(asked("192.168.1.20:8130")).toBe("http://192.168.1.20:8130");
    expect(asked("[fd00::20]:8130")).toBe("http://[fd00::20]:8130");
    expect(asked("study.local:8130")).toBe("http://study.local:8130");
    expect(asked("STUDY.local:8130")).toBe("http://study.local:8130");
    // The same name with no port is what the https proxy in front of it passes on, and nobody else.
    expect(originOf("study.example.ts.net", "proxy")).toBe("https://study.example.ts.net");
    expect([asked("study.example.ts.net"), originOf("study.example.ts.net", "here")]).toEqual([undefined, undefined]);
    expect(originOf("study.local:8130", "proxy")).toBeUndefined();
    expect(asked("study.example.ts.net:8130")).toBe("http://study.example.ts.net:8130");
    expect(origins.size).toBe(6);
  });

  it("answers no other host, nor this computer's own address from the network", () => {
    const { originOf } = servedHosts(OWN, 8130, network);
    for (const host of [undefined, "", "evil.example", "192.168.1.20", "192.168.1.20:80", "study.local", "plain.example", "localhost:8130"])
      expect(originOf(host, "network"), String(host)).toBeUndefined();
    expect([originOf("127.0.0.1:8130", "network"), originOf("127.0.0.1:8130", "here")]).toEqual([undefined, OWN]);
  });

  it("tells an https address from a plain one at the same port by who asks", () => {
    const { originOf } = servedHosts(OWN, 8130, { ...network, urls: ["https://study.example.ts.net:8130"] });
    const host = "study.example.ts.net:8130";
    expect([originOf(host, "proxy"), originOf(host, "network")]).toEqual([`https://${host}`, `http://${host}`]);
  });

  it("drops the port a browser leaves out", () => {
    const { originOf } = servedHosts(new URL("http://127.0.0.1:80").origin, 80, { addresses: ["192.168.1.20"], names: [], urls: [] });
    expect([originOf("192.168.1.20", "network"), originOf("127.0.0.1", "here")]).toEqual(["http://192.168.1.20", "http://127.0.0.1"]);
  });
});

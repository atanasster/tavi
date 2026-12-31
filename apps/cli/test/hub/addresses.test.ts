import type { NetworkInterfaceInfo } from "node:os";

import { describe, expect, it } from "vitest";

import { homeAddresses, homeName, isBeside, isPrivateAddress } from "../../src/features/hub/addresses.js";
import { viaOf } from "../../src/server/peer.js";

const at = (address: string, internal = false, netmask = "255.255.255.0"): NetworkInterfaceInfo =>
  ({ address, internal, netmask, family: address.includes(":") ? "IPv6" : "IPv4" }) as NetworkInterfaceInfo;
const host = (interfaces: Record<string, NetworkInterfaceInfo[]>, hostname = "Study.lan") => ({
  interfaces: () => interfaces,
  hostname: () => hostname,
});

describe("the addresses of a computer on a home network", () => {
  it("are those a router gave it, not its own, a container's, a tunnel's or the internet's", () => {
    const found = homeAddresses(
      host({
        lo0: [at("127.0.0.1", true)],
        en0: [at("fe80::1"), at("192.168.1.20"), at("fd00::20")],
        eth1: [at("10.0.0.7"), at("203.0.113.9"), at("192.168.1.20")],
        docker0: [at("172.17.0.1")],
        utun3: [at("100.101.102.103"), at("10.8.0.2")],
        "vEthernet (WSL)": [at("172.29.0.1")],
        "VMware Network Adapter VMnet8": [at("192.168.56.1")],
        "VirtualBox Host-Only Network": [at("192.168.57.1")],
        cscotun0: [at("10.20.0.5")],
        nordlynx: [at("10.5.0.2")],
        corp0: [at("10.30.0.5", false, "255.255.255.255")],
      }),
    );
    expect(found).toEqual(["192.168.1.20", "10.0.0.7"]);
  });

  it("may be named when they are a home's or a tailnet's, and not when the internet reaches them", () => {
    for (const address of ["192.168.1.20", "10.0.0.7", "172.16.0.1", "172.31.255.254", "100.101.102.103", "fd00::20"])
      expect(isPrivateAddress(address), address).toBe(true);
    for (const address of [
      "203.0.113.9",
      "172.32.0.1",
      "0.0.0.0",
      "::",
      "127.0.0.1",
      "169.254.1.1",
      "fe80::1",
      "2001:db8::1",
      "study.local",
    ])
      expect(isPrivateAddress(address), address).toBe(false);
  });

  it("have beside them what a router's own numbers say, and an internet's only within this computer's own", () => {
    const own = { ...at("2001:db8:1:2::20"), cidr: "2001:db8:1:2::20/64" };
    const tunnel = { ...at("2001:db8:9::1"), cidr: "2001:db8:9::1/64" };
    const here = host({ lo0: [{ ...at("::1", true), cidr: "::1/128" }], en0: [own], utun3: [tunnel] });
    for (const address of ["192.168.7.4", "fe80::9", "fd00::4", "2001:db8:1:2::beef"]) expect(isBeside(address, here), address).toBe(true);
    for (const address of [
      "2001:db8:1:3::4",
      "2001:db8:9::4",
      "203.0.113.9",
      "127.0.0.1",
      "::1",
      "224.0.0.1",
      "study.local",
      "fd7a:115c:a1e0::5",
      "100.64.0.7",
      own.address,
    ])
      expect(isBeside(address, here), address).toBe(false);
  });

  it("go with the name the network finds it by, when its own can be one", async () => {
    expect(await homeName(host({}))).toBe("study.local");
    expect(await homeName({ ...host({}), hostname: () => Promise.resolve("MacBook-Pro") })).toBe("macbook-pro.local");
    for (const name of ["localhost", "", "Моят компютър", "-study", "a_b"]) expect(await homeName(host({}, name)), name).toBeUndefined();
  });

  it("are told from the internet's the same way for a request's network", () => {
    expect(["192.168.1.20", "169.254.1.1", "fd00::20", "100.101.102.103", "203.0.113.9"].map(viaOf)).toEqual([
      "lan",
      "lan",
      "lan",
      "tailscale",
      "public",
    ]);
  });
});

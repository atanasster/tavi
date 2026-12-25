import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { createServer, connect } from "node:tls";

import { DOOR_TLS_NAME } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { makeRoot, signDoor } from "../../src/features/door/certificates.js";
import { household } from "../support/link-client.js";

const NOW = new Date("2027-01-01T00:00:00Z");

describe("the household's certificates", () => {
  it("are a root that signs doors only, and a door's with one name and no address", () => {
    const { root, tls } = household(NOW);
    const ca = new X509Certificate(root.certificate);
    const door = new X509Certificate(tls.certificate);
    expect(ca.ca).toBe(true);
    expect(ca.verify(ca.publicKey)).toBe(true);
    expect(door.ca).toBe(false);
    expect(door.checkIssued(ca)).toBe(true);
    expect(door.verify(ca.publicKey)).toBe(true);
    expect(door.subjectAltName).toBe(`DNS:${DOOR_TLS_NAME}`);
    expect(door.keyUsage).toEqual(["1.3.6.1.5.5.7.3.1"]);
    // Good before it was made, for a board whose clock is behind; the root's end is written with a four-digit year.
    expect(new Date(ca.validFrom) < NOW).toBe(true);
    expect(new Date(ca.validTo).getUTCFullYear()).toBe(2056);
    expect(new Date(door.validTo).toISOString()).toBe("2028-02-02T00:00:00.000Z");
    expect(new X509Certificate(makeRoot(NOW).certificate).subject).not.toBe(ca.subject);
  });

  it("says when the door's runs out, as the certificate does", () => {
    const { root, publicKey } = household(NOW);
    const signed = signDoor(root, publicKey, new Date("2027-01-01T10:20:30.987Z"));
    expect(new Date(new X509Certificate(signed?.certificate ?? "").validTo)).toEqual(new Date(signed?.expiresAt ?? ""));
  });

  it("are of use though they were made before the computer's clock was set", () => {
    const { root, tls } = household(new Date(0));
    for (const made of [root.certificate, tls.certificate]) {
      const { validFrom, validTo } = new X509Certificate(made);
      expect(new Date(validTo).getTime()).toBeGreaterThan(new Date(validFrom).getTime());
    }
    expect(new Date(new X509Certificate(root.certificate).validTo).getUTCFullYear()).toBe(2055);
  });

  it("signs no key but a P-256 one", () => {
    const { root } = household(NOW);
    const other = generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey.export({ type: "spki", format: "der" });
    const edwards = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" });
    for (const key of [other, edwards, Buffer.from("not a key"), Buffer.alloc(0)]) expect(signDoor(root, key, NOW)).toBeUndefined();
  });

  it("are taken in a handshake by whoever has the root, for that name, and by nobody else", async () => {
    const mine = household();
    const server = createServer({ key: mine.tls.key, cert: mine.tls.certificate }, (socket) => socket.on("error", () => undefined).end());
    server.on("tlsClientError", () => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = server.address();
    const port = typeof at === "object" && at !== null ? at.port : 0;
    const shake = async (ca: string, servername: string, maxVersion: "TLSv1.2" | "TLSv1.3"): Promise<string> =>
      await new Promise((resolve) => {
        const socket = connect({ port, host: "127.0.0.1", ca, servername, maxVersion }, () => {
          resolve(socket.getProtocol() ?? "none");
          socket.destroy();
        });
        socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
      });
    try {
      expect(await shake(mine.root.certificate, DOOR_TLS_NAME, "TLSv1.2")).toBe("TLSv1.2");
      expect(await shake(mine.root.certificate, DOOR_TLS_NAME, "TLSv1.3")).toBe("TLSv1.3");
      expect(await shake(mine.root.certificate, "another", "TLSv1.3")).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
      expect(await shake(makeRoot(new Date()).certificate, DOOR_TLS_NAME, "TLSv1.3")).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    } finally {
      server.close();
    }
  });
});

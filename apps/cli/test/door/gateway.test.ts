import { encodeLinkLine, LINK_MAX_LINE, type LinkServerMessage } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import type { LinkConnection } from "../../src/features/door/connection.js";
import { openGateway } from "../../src/features/door/gateway.js";
import type { LinkTimes } from "../../src/features/door/pulse.js";

const HELLO = encodeLinkLine(1, { type: "hello", link: 1, client: "uno-room", class: "S", board: "uno-r3", caps: 0, maxLine: 192 });

describe("a board that carries others", () => {
  const carrying = (max: number, times?: LinkTimes) => {
    const sent: LinkServerMessage[] = [];
    const came: { readonly port: string; readonly connection: LinkConnection; readonly heard: string[] }[] = [];
    const gateway = openGateway({
      place: "hall/pi",
      max,
      times,
      send: (message) => sent.push(message) > 0,
      take: (connection, port) => {
        const heard: string[] = [];
        came.push({ port, connection, heard });
        connection.read({
          message: ({ type }) => heard.push(type),
          frame: () => {},
          refused: (why) => heard.push(why),
          closed: () => heard.push("closed"),
        });
      },
    });
    return { gateway, sent, came };
  };

  it("has each of them read as one on a cable is, and what is said to it carried back", () => {
    const { gateway, sent, came } = carrying(2);
    expect([gateway.line("uno", HELLO), gateway.line("mega", HELLO)]).toEqual([undefined, undefined]);
    expect(came.map(({ port, heard }) => [port, heard])).toEqual([
      ["hall/pi/uno", ["hello"]],
      ["hall/pi/mega", ["hello"]],
    ]);
    came[1]?.connection.send({ type: "waiting" });
    expect(sent).toEqual([{ type: "sub", client: "mega", line: encodeLinkLine(1, { type: "waiting" }) }]);
    // One line that came damaged is that board's own affair, and says so to it.
    expect(gateway.line("uno", HELLO.replace("uno-room", "uno-r00m"))).toBeUndefined();
    expect(sent.at(-1)).toMatchObject({ type: "sub", client: "uno", line: expect.stringContaining("checksum") as string });
    expect(gateway.line("uno", "x".repeat(LINK_MAX_LINE))).toBeUndefined();
    expect(came.map(({ heard }) => heard)).toEqual([["hello"], ["hello"]]);
  });

  it("carries no more than it said, and takes them with it as it goes", () => {
    const { gateway, came } = carrying(1);
    gateway.line("uno", HELLO);
    expect(gateway.line("mega", HELLO)).toBe("malformed");
    gateway.close();
    expect(came.map(({ port, heard }) => [port, heard])).toEqual([["hall/pi/uno", ["hello", "closed"]]]);
  });

  it("gives the place of one that fell silent to another, and none to a name that is no port's", async () => {
    const { gateway, came } = carrying(1, { pingMs: 5, silentMs: 20 });
    expect([gateway.line(".", HELLO), gateway.line("..", HELLO)]).toEqual(["malformed", "malformed"]);
    gateway.line("uno", HELLO);
    await vi.waitFor(() => expect(came[0]?.heard).toContain("closed"));
    expect(gateway.line("mega", HELLO)).toBeUndefined();
    expect(came.at(-1)?.port).toBe("hall/pi/mega");
    gateway.close();
  });

  it("is read no faster than a cable could be, so that nobody is asked about without end", () => {
    const { gateway, came } = carrying(1);
    for (let n = 0; n < 5_000; n += 1) gateway.line("uno", HELLO);
    expect(came.length).toBeLessThan(1_000);
    gateway.close();
  });
});

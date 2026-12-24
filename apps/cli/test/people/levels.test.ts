import { PAGE_ACCESS_LEVELS, pageAccessLevel, type IpcCommand } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { hostCaller, type Caller } from "../../src/features/people/caller.js";
import { refusedLevel } from "../../src/features/people/levels.js";

const signedIn = (role: "admin" | "member"): Caller => ({
  via: "sign-in",
  signInId: "s-1",
  principalId: "p-1",
  name: "Sam",
  role,
  primary: false,
});
const refused = (caller: Caller, command: string, payload: unknown, hubOn = true): string | undefined =>
  refusedLevel(caller, command as IpcCommand, payload as never, hubOn)?.error.code;

describe("what a request's level lets whoever asks have", () => {
  it("gives a member the member's rows, an admin those and the admin's, and a page never the terminal's", () => {
    for (const [command, row] of Object.entries(PAGE_ACCESS_LEVELS))
      for (const action of typeof row === "string" ? [undefined] : Object.keys(row)) {
        const payload = action === undefined || action === "" ? {} : { action };
        const level = pageAccessLevel(command, payload);
        const said = `${command} ${action ?? ""}`;
        expect(refused(signedIn("member"), command, payload), said).toBe(level === "member" ? undefined : "NOT_AUTHORIZED");
        expect(refused(signedIn("admin"), command, payload), said).toBe(level === "terminal" ? "NOT_AUTHORIZED" : undefined);
        expect(refused(hostCaller(false), command, payload), said).toBeUndefined();
      }
  });

  it("refuses somebody signed in what no row names", () => {
    for (const role of ["admin", "member"] as const) {
      expect(refused(signedIn(role), "stop", {})).toBe("NOT_AUTHORIZED");
      expect(refused(signedIn(role), "tasks", { action: "wipe" })).toBe("NOT_AUTHORIZED");
    }
  });

  it("keeps a rule for everyone, a chat's model, and the computer's own folders and files, from a member's own commands", () => {
    for (const [command, payload] of [
      ["run", { prompt: "hi", model: { connectionId: "c", model: "costly" } }],
      ["approve", { taskId: "t", scope: "always", verdict: "approve" }],
      [
        "approve",
        {
          taskId: "t",
          decisions: [
            { callId: "a", approved: true },
            { callId: "b", approved: true, scope: "always" },
          ],
        },
      ],
      ["approvals", { action: "approve", taskId: "t", scope: "always" }],
      ["schedules", { action: "add", folder: "/srv/photos" }],
      ["schedules", { action: "update", precheck: "file-changed:/srv/list.txt" }],
      ["schedules", { action: "update", precheck: " File-Changed /srv/list.txt" }],
    ] as const) {
      expect(refused(signedIn("member"), command, payload), JSON.stringify(payload)).toBe("NOT_AUTHORIZED");
      expect(refused(signedIn("admin"), command, payload), JSON.stringify(payload)).toBeUndefined();
    }
    for (const [command, payload] of [
      ["run", { prompt: "hi" }],
      ["approve", { taskId: "t", scope: "session", verdict: "approve" }],
      ["approve", { taskId: "t", decisions: [{ callId: "a", approved: true, scope: "once" }] }],
      ["schedules", { action: "update", folder: null, precheck: null }],
      ["schedules", { action: "add", precheck: "page-changed:https://news.example" }],
    ] as const)
      expect(refused(signedIn("member"), command, payload), JSON.stringify(payload)).toBeUndefined();
  });

  it("keeps erasing everything to the terminal while the hub is on, for a page from its link too", () => {
    expect(refused(hostCaller(true), "reset-instance", {})).toBe("NOT_AUTHORIZED");
    expect(refused(hostCaller(true), "reset-instance", {}, false)).toBeUndefined();
    expect(refused(hostCaller(false), "reset-instance", {})).toBeUndefined();
    // Turning the hub on and off stays that page's.
    expect(refused(hostCaller(true), "hub", { action: "off" })).toBeUndefined();
  });
});

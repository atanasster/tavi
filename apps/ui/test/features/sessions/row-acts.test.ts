import type { SidebarDevice, TaskListRow } from "@tavi/contracts";
import { EVERYONE_AT_HOME } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { rowActs, type RowReader } from "../../../src/features/sessions/row-acts.js";
import type { Listed } from "../../../src/features/sessions/sidebar-layout.js";
import { taskRow } from "../../support/rows.js";

const MAYA: RowReader = { me: "maya", admin: false, others: true };
const ADMIN: RowReader = { me: "maya", admin: true, others: true };

const chat = (extra: Partial<TaskListRow>): Listed => {
  const row = taskRow("trip", "Trip", { principalId: "maya", place: { kind: "chat", id: "trip" }, section: "mine", ...extra });
  return { kind: "chat", key: "trip", row, sides: [] };
};
const device = (extra: Partial<SidebarDevice> = {}, row?: Partial<TaskListRow>): Listed => ({
  kind: "device",
  key: "device:kitchen",
  device: { id: "kitchen", name: "Kitchen", connected: true, ...extra },
  row: row === undefined ? undefined : taskRow("said", "Said", { place: { kind: "device", id: "kitchen" }, section: "devices", ...row }),
});
/** A menu as it reads: "pin rename | settings". */
const menuOf = (item: Listed, reader: RowReader): string =>
  rowActs(item, reader)
    .map((group) => group.join(" "))
    .join(" | ");

describe("what a row's menu offers", () => {
  it.each<[string, Listed, RowReader, string]>([
    ["one's own chat", chat({}), MAYA, "pin rename unread | settings share fresh | archive delete"],
    [
      "one's own chat, with nobody else at home",
      chat({}),
      { ...ADMIN, others: false },
      "pin rename unread | settings fresh | archive delete",
    ],
    ["a chat pinned and unread", chat({ pinned: true, unread: true }), MAYA, "unpin rename read | settings share fresh | archive delete"],
    ["an archived chat", chat({ archived: true }), MAYA, "pin rename unread | settings share fresh | unarchive delete"],
    [
      "a person or a room",
      chat({ section: "people", conversationHome: { kind: "direct", epoch: 0 } }),
      MAYA,
      "pin rename unread | settings fresh | archive",
    ],
    [
      "a shared chat of one's own",
      chat({ section: "shared", members: ["sam"] }),
      MAYA,
      "pin rename unread | settings people fresh | archiveForMe delete",
    ],
    [
      "a chat somebody else shared",
      chat({ section: "shared", principalId: "sam", members: ["maya"] }),
      ADMIN,
      "pin unread | people | archiveForMe leave",
    ],
    [
      "one shared with everyone at home",
      chat({ section: "shared", principalId: "sam", members: [EVERYONE_AT_HOME] }),
      MAYA,
      "pin unread | people | archiveForMe",
    ],
    [
      "what a routine runs",
      chat({ section: "automatic", chatKind: "run", place: { kind: "routine", id: "r1" } }),
      MAYA,
      "pin | runs schedule | archive",
    ],
    ["a run of nothing that comes again", chat({ section: "automatic", chatKind: "run" }), MAYA, "pin | archive"],
    ["Home", chat({ section: "home", chatKind: "home" }), MAYA, "unread | settings fresh"],
    ["a chat on no list", chat({ place: undefined }), MAYA, "rename | settings share fresh | delete"],
    [
      "a device, for an admin",
      device({}, { principalId: "household" }),
      ADMIN,
      "pin rename | settings properties who fresh | hide devicePage",
    ],
    ["a device nobody talked to, for an admin", device(), ADMIN, "pin rename | settings properties who | hide devicePage"],
    ["the household's device, for a member", device({ closed: true }), MAYA, "pin | properties | hide"],
    ["a member's own device", device({ mine: true }, { principalId: "maya" }), MAYA, "pin rename | settings properties fresh | hide"],
    ["a member's own device nobody talked to", device({ mine: true }), MAYA, "pin rename | settings properties | hide"],
    ["a hidden device", device({ archived: true, pinned: true, closed: true }), MAYA, "unpin | properties | show"],
    [
      "an earlier chat of the household's with a device",
      chat({ section: "devices", principalId: "household" }),
      ADMIN,
      "pin unread | archive",
    ],
  ])("%s", (_what, item, reader, menu) => expect(menuOf(item, reader)).toBe(menu));
});

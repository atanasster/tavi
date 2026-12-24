import Database from "better-sqlite3";
import { APPROVAL_RULE_NOTE_PREFIX } from "@tavi/contracts";
import { afterEach, expect, it } from "vitest";

import { MIGRATIONS, runMigrations } from "../src/persistence/migrations.js";
import { SqliteToolPolicyRepository } from "../src/persistence/tool-policy-repository.js";

/** Migration 0037: what was allowed always over a call is the main admin's; a rule somebody wrote stays everybody's. */

const open: Database.Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

it("gives the rules approvals made to the main admin, and leaves the others as they were", () => {
  const db = new Database(":memory:");
  open.push(db);
  runMigrations(
    db,
    MIGRATIONS.slice(
      0,
      MIGRATIONS.findIndex(({ id }) => id === "0037_rule_person"),
    ),
  );
  const store = (ruleId: string, fields: Record<string, unknown>, workspaceId = "default"): void => {
    const rule = {
      ruleId,
      workspaceId,
      toolPattern: "browser.*",
      decision: "allow",
      source: "operator",
      createdBy: "operator",
      createdVia: "bridge",
      createdAt: "2026-01-01T00:00:00.000Z",
      ...fields,
    };
    db.prepare(
      "INSERT INTO tavi_tool_rules (workspace_id, rule_id, tool_pattern, decision, rule_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(workspaceId, ruleId, rule.toolPattern, rule.decision, JSON.stringify(rule), rule.createdAt);
  };
  store("marked", { fromApproval: true });
  store("noted", { note: `${APPROVAL_RULE_NOTE_PREFIX}2 of task-1` });
  store("written", { note: "I trust it" });
  store("denied", { decision: "deny", note: "approved always in round, not" });
  store("elsewhere", { fromApproval: true }, "work");
  runMigrations(db);
  const policy = new SqliteToolPolicyRepository(() => db);
  const whose = (workspaceId: string) => policy.listRules(workspaceId).map((rule) => [rule.ruleId, rule.principalId]);
  expect(whose("default")).toEqual([
    ["denied", undefined],
    ["marked", "operator"],
    ["noted", "operator"],
    ["written", undefined],
  ]);
  expect(whose("work")).toEqual([["elsewhere", undefined]]);
  expect(policy.listRules("default", "p-sam").map((rule) => rule.ruleId)).toEqual(["denied", "written"]);
});

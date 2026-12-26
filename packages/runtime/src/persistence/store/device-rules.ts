import { DEVICE_RULES_MAX, DeviceRuleSchema, devicesOfRule, keyedError, type DeviceRule } from "@tavi/contracts";

import type { DeviceRuleRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface RuleRow {
  readonly rule_id: string;
  readonly device_id: string;
  readonly rule_json: string;
}

const chatOf = ({ does }: Pick<DeviceRule, "does">): string | null => (does.do === "tell" && does.to.kind === "chat" ? does.to.id : null);

/** What a device sets off by itself, as its household said. */
export class SqliteDeviceRuleRepository implements DeviceRuleRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  list(device?: string): readonly DeviceRule[] {
    const rows = this.#db()
      .prepare("SELECT * FROM tavi_device_rules WHERE device_id = coalesce(?, device_id) ORDER BY device_id, made_at, rowid")
      .all(device ?? null) as RuleRow[];
    return rows.map((row) => DeviceRuleSchema.parse({ ...(JSON.parse(row.rule_json) as object), id: row.rule_id, device: row.device_id }));
  }

  add(rule: DeviceRule, now: string): DeviceRule {
    const { id, device, ...said } = DeviceRuleSchema.parse(rule);
    return this.#transaction(() => {
      const others = devicesOfRule(said);
      for (const named of [device, ...others])
        if (this.#db().prepare("SELECT 1 FROM tavi_devices WHERE id = ?").get(named) === undefined)
          throw keyedError("NOT_FOUND", "error.hardware.unknown", { id: named });
      const chat = chatOf(said);
      if (chat !== null && this.#db().prepare("SELECT 1 FROM tavi_tasks WHERE task_id = ?").get(chat) === undefined)
        throw keyedError("NOT_FOUND", "error.task.notFound", { taskId: chat });
      if (this.list(device).length >= DEVICE_RULES_MAX)
        throw keyedError("CONFLICT", "error.rules.tooMany", { most: String(DEVICE_RULES_MAX) });
      this.#db()
        .prepare(
          "INSERT INTO tavi_device_rules (rule_id, device_id, to_device, test_device, to_chat, rule_json, made_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(id, device, others[0] ?? null, others[1] ?? null, chat, JSON.stringify(said), now);
      return { id, device, ...said };
    });
  }

  remove(device: string, id: string): boolean {
    return this.#db().prepare("DELETE FROM tavi_device_rules WHERE device_id = ? AND rule_id = ?").run(device, id).changes > 0;
  }
}

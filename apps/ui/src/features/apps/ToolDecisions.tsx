import type { AppAccess, AppPermissionTarget, AppToolView } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ChoiceRow, ValueRow } from "../../ui/SettingRow.js";
import { ceilingOf, toolsByAccess } from "./model.js";

/**
 * What an app may do, tool by tool: whether Tavi does it, asks first, or never does it. A tool has only the choices
 * this page may make; one with none says how it is and why. The owner decides what each pick changes.
 */

const TARGETS: Readonly<Record<AppPermissionTarget, UiKey>> = {
  allow: "apps.tools.allow",
  ask: "apps.tools.ask",
  block: "apps.tools.block",
};

const GROUP_TITLES: Readonly<Record<AppAccess, UiKey>> = {
  read: "apps.tools.read",
  change: "apps.tools.change",
  send: "apps.tools.send",
};

export function ToolDecisions({
  tools,
  onPick,
  onReview,
}: {
  readonly tools: readonly AppToolView[];
  readonly onPick: (tool: AppToolView, target: AppPermissionTarget) => Promise<Outcome<unknown>>;
  /** Opens the review a tool waits for, when there is one to open. */
  readonly onReview?: ((tool: AppToolView) => void) | undefined;
}) {
  const t = useT();
  return toolsByAccess(tools).map(({ access, tools: group }) => (
    <SettingGroup key={access} title={t(GROUP_TITLES[access])}>
      {group.map((tool) => (
        <Tool key={tool.toolId} tool={tool} onPick={onPick} onReview={onReview} />
      ))}
    </SettingGroup>
  ));
}

/** Whose words a tool's sentence is: Tavi's own carry no note. */
const SAYS_SOURCE_NOTE: Readonly<Record<NonNullable<AppToolView["saysSource"]>, UiKey | undefined>> = {
  tavi: undefined,
  author: "apps.tools.authorsWords",
  "server-approved": "apps.tools.serversWords",
};

function Tool({
  tool,
  onPick,
  onReview,
}: {
  readonly tool: AppToolView;
  readonly onPick: (tool: AppToolView, target: AppPermissionTarget) => Promise<Outcome<unknown>>;
  readonly onReview: ((tool: AppToolView) => void) | undefined;
}) {
  const t = useT();
  const setting = useSetting<string>(tool.decision, (next) => onPick(tool, next as AppPermissionTarget));
  const note = tool.saysSource === undefined ? undefined : SAYS_SOURCE_NOTE[tool.saysSource];
  const says = tool.says === undefined || note === undefined ? tool.says : t(note, { says: tool.says });
  const help = [says, ceilingOf(tool)].filter((line) => line !== undefined).join(" ");
  const words = { label: tool.title, ...(help === "" ? {} : { help }) };
  // A tool waiting for its review, or left out by it, is decided there: nothing is set here until it is offered. The
  // review the whole app waits for is asked once, over them all.
  if (tool.state !== "offered")
    return onReview === undefined || tool.state !== "disabled" ? (
      <ValueRow {...words} value={t("apps.tools.notOffered")} />
    ) : (
      <ActionRow
        {...words}
        state={t("apps.tools.notOffered")}
        deeds={[
          {
            label: t("apps.tools.reviewIt"),
            name: `${t("apps.tools.reviewIt")}: ${tool.title}`,
            asks: true,
            onPress: () => onReview(tool),
          },
        ]}
      />
    );
  const choices = (["allow", "ask", "block"] as const).filter((target) => target === tool.decision || tool.canSetHere.includes(target));
  if (choices.length === 1) return <ValueRow {...words} value={t(TARGETS[tool.decision])} />;
  return (
    <ChoiceRow {...words} setting={setting}>
      {choices.map((target) => (
        <option key={target} value={target}>
          {t(TARGETS[target])}
        </option>
      ))}
    </ChoiceRow>
  );
}

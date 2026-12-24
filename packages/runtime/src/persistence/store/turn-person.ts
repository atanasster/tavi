/** Who sent the turn of task `t` (a row of `tavi_tasks`) that runs, or ran last: its own person, unless it says who. */
export const lastAskerSql = (t: string): string =>
  `COALESCE((SELECT ta.asked_by FROM tavi_admissions ta WHERE ta.task_id = ${t}.task_id AND ta.state <> 'refused'
      AND (ta.result IS NOT NULL OR ta.state = 'claimed') ORDER BY ta.created_at DESC, ta.rowid DESC LIMIT 1), ${t}.principal_id)`;

/** The chat of task `t` (a row of `tavi_tasks`): its own, or the one a worker works for. */
const chatSql = (t: string): string =>
  `COALESCE((SELECT COALESCE(td.root_task_id, td.parent_task_id) FROM tavi_agent_delegation_admissions td WHERE td.worker_task_id = ${t}.task_id LIMIT 1), ${t}.task_id)`;

/** Whether `asker` may take no turn in task `t` any more: they were taken out of the home, or are not in its chat. */
export const outsiderSql = (t: string, asker: string): string =>
  `(EXISTS (SELECT 1 FROM tavi_people op WHERE op.workspace_id = ${t}.workspace_id AND op.principal_id = ${asker} AND op.state = 'removed')
    OR EXISTS (SELECT 1 FROM tavi_tasks oc WHERE oc.task_id = ${chatSql(t)} AND oc.principal_id <> ${asker}
      AND NOT EXISTS (SELECT 1 FROM tavi_chat_members om WHERE om.task_id = oc.task_id AND om.principal_id IN (${asker}, '*'))))`;

/**
 * Whose turn runs, or ran last, in task `t` (a row of `tavi_tasks`): what the
 * task waits for is theirs to decide, whoever else is in the chat. That is who
 * sent the turn while they are in the chat and have an account here, else the
 * chat's own person. A worker's is whoever set it to work.
 */
export const turnPersonSql = (t: string): string => {
  const chat = chatSql(t);
  return `COALESCE(
    (SELECT tp.principal_id FROM tavi_chat_members tm JOIN tavi_people tp ON tm.principal_id IN (tp.principal_id, '*')
      WHERE tm.task_id = ${chat} AND tp.workspace_id = ${t}.workspace_id AND tp.principal_id = ${lastAskerSql(t)}
        AND (tp.state = 'active' OR tp.is_primary = 1) LIMIT 1),
    (SELECT tc.principal_id FROM tavi_tasks tc WHERE tc.task_id = ${chat} AND tc.workspace_id = ${t}.workspace_id),
    ${t}.principal_id)`;
};

import type { CenterSummaryAnswer } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { todayIn } from "../../lib/time.js";
import { LoadError, PageHead } from "../../ui/Parts.js";
import { AppLink } from "../shell/AppLink.js";
import { settingsPath } from "../shell/route.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { ChatNotesAcrossChats } from "./ChatNotes.js";
import { listAgents, type AgentSummary } from "./memory-api.js";
import { MemoryPane } from "./Memory.js";
import { SkillsPane } from "./Skills.js";

/** No agents listed yet: one list, so what depends on it does not see a new one each render. */
const NO_AGENTS: readonly AgentSummary[] = [];

/**
 * Memory & skills: what Tavi remembers and what waits to be kept, the notes that belong to one chat each, and the
 * skills it follows. How it remembers is set in Settings → Memory, which an admin has a link to.
 */
export function MemoryAndSkills({
  summary,
  revision,
  focusProposals,
  onProposalsFocused,
  onOpenChatNotes,
  onSettings,
  skillsRevision,
}: {
  readonly summary: CenterSummaryAnswer | undefined;
  /** Settings → Memory in place; absent, its link is followed as an address. */
  readonly onSettings?: (() => void) | undefined;
  /** A chat's panel, on its notes; absent when the owner offers no chat notes, and the list is not shown. */
  readonly onOpenChatNotes?: ((taskId: string) => Promise<void>) | undefined;
  /** Moves when the feed reports `memory`. */
  readonly revision: number;
  /** Moves when the feed reports `skill`; absent when the owner offers no `skills` command, and the panel is not shown. */
  readonly skillsRevision?: number | undefined;
  /** The rail's memory proposals were followed and the proposals heading has not taken focus yet. */
  readonly focusProposals: boolean;
  readonly onProposalsFocused: () => void;
}) {
  const t = useT();
  const admin = useAdmin();
  const { client, workspaceId } = useWorkspace();
  // The last agents read, for the scopes Remember offers, stay listed beside a failed reload.
  const listed = useLoaded(() => listAgents(client, workspaceId), [workspaceId]);
  const timeZone = summary?.timezone;
  return (
    <section className="center-section" aria-labelledby="center-memory-title">
      <PageHead
        className="center-head"
        id="center-memory-title"
        title={translateCore("nav.center.identity")}
        description={t("center.memory.description")}
      >
        {admin ? (
          <AppLink href={settingsPath("memory")} onFollow={onSettings}>
            {t("center.memory.settings")}
          </AppLink>
        ) : null}
      </PageHead>
      {listed.error === undefined ? null : (
        <LoadError error={t("settings.instructions.agentsFailed", { error: listed.error })} reload={listed.reload} />
      )}
      <MemoryPane
        agents={listed.data?.agents ?? NO_AGENTS}
        people={summary?.people ?? {}}
        timeZone={timeZone}
        today={summary?.today ?? todayIn(timeZone)}
        revision={revision}
        proposalCount={summary?.counts.memoryProposals}
        focusProposals={focusProposals}
        onProposalsFocused={onProposalsFocused}
      />
      {onOpenChatNotes === undefined ? null : <ChatNotesAcrossChats key={revision} onOpen={onOpenChatNotes} />}
      {skillsRevision === undefined ? null : <SkillsPane revision={skillsRevision} />}
    </section>
  );
}

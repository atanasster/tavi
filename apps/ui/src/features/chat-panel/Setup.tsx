import type { ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Icon } from "../../ui/Icon.js";
import type { ChatPanelBadge } from "./ChatPanel.js";
import type { SetupSection } from "./tabs.js";

/** One of Setup's sections: its name, what its heading is marked with, and its body, drawn only while it is open. */
export interface SetupPart {
  readonly section: SetupSection;
  readonly label: string;
  readonly badge?: ChatPanelBadge | undefined;
  readonly render: () => ReactNode;
}

/**
 * The chat panel's Setup tab: how the chat is set up — what it is called
 * (`naming`), then in sections that fold its purpose, its model, its memory,
 * who is in it, the chats it can reach, and its details. One
 * is open at a time, and only that one is drawn, so a folded section asks the
 * owner for nothing. Which is open is the panel's to say (`open`): a link to
 * "this chat's memory" opens Setup on Memory.
 */
export function Setup({
  naming,
  parts,
  open,
  onOpen,
}: {
  /** The chat's icon and name, above its sections. */
  readonly naming?: ReactNode;
  readonly parts: readonly SetupPart[];
  /** The section open; none when the reader folded it. */
  readonly open: SetupSection | undefined;
  readonly onOpen: (section: SetupSection | undefined) => void;
}) {
  const t = useT();
  // A section named that this chat does not have (Other chats, remembered from a chat that reaches some): its first.
  const shown = open !== undefined && !parts.some((part) => part.section === open) ? parts[0]?.section : open;
  return (
    <div className="chat-setup">
      {naming}
      {parts.map((part) => {
        const opened = shown === part.section;
        const badge = part.badge;
        return (
          <section key={part.section} className="chat-setup-section" data-section={part.section}>
            <h4 className="chat-setup-head">
              <Button
                variant="bare"
                className="chat-setup-toggle"
                aria-expanded={opened}
                onClick={() => onOpen(opened ? undefined : part.section)}
              >
                <Icon name="chevron-down" size="sm" />
                <span>{part.label}</span>
                {badge === "dot" ? (
                  <span className="chat-panel-dot" role="img" aria-label={t("chatPanel.setup.changed")} />
                ) : badge !== undefined && badge > 0 ? (
                  <span className="chat-panel-count" role="img" aria-label={t("chatPanel.setup.waiting", { count: badge })}>
                    {badge}
                  </span>
                ) : null}
              </Button>
            </h4>
            {opened ? <div className="chat-setup-body">{part.render()}</div> : null}
          </section>
        );
      })}
    </div>
  );
}

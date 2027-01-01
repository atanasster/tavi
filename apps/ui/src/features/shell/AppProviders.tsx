import type { ContextType, ReactNode } from "react";

import type { SettingsClient } from "../../lib/ipc.js";
import { ConnectCardContext, type ConnectCardPage } from "../apps/ConnectCard.js";
import { CenterBrowserSlotContext, type CenterBrowserSlot } from "../plugin-host/CenterBrowserSlot.js";
import { CenterHeartbeatSlotContext, type CenterHeartbeatSlot } from "../plugin-host/CenterHeartbeatSlot.js";
import { PluginFramesCoveredContext } from "../plugin-host/PluginFrame.js";
import { TakeoverContext, type TakeoverActions } from "../takeover/context.js";
import { FillDownloadContext, PreviewImageContext } from "../transcript/FillReview.js";
import { FolderFileContext } from "../transcript/SpokenClip.js";
import { HomeShownProvider } from "../transcript/HomeShownProvider.js";
import { OpenChatContext } from "../transcript/ToolCards.js";
import { AtHomeProvider, type AtHome } from "./AtHome.js";
import { ChannelNamesProvider } from "./ChannelNames.js";
import { WorkspaceProvider } from "./Workspace.js";

/** What every view below the shell reads from context rather than props. */
export function AppProviders({
  client,
  workspaceId,
  timeZone,
  person,
  admin,
  people,
  atHome,
  takeover,
  covered,
  centerBrowser,
  centerHeartbeat,
  openChat,
  openHomePage,
  connectCards,
  readPreview,
  downloadFilled,
  readFolderFile,
  children,
}: {
  readonly client: SettingsClient;
  readonly workspaceId: string;
  readonly timeZone: string | undefined;
  readonly person: string | undefined;
  readonly admin: boolean;
  readonly people: Readonly<Record<string, string>> | undefined;
  /** The people who share this Tavi, while they sign in to it. */
  readonly atHome: AtHome | undefined;
  readonly takeover: TakeoverActions | undefined;
  /** A takeover is open over the page: plugin frames under it stand down. */
  readonly covered: boolean;
  readonly centerBrowser: CenterBrowserSlot | undefined;
  readonly centerHeartbeat: CenterHeartbeatSlot | undefined;
  readonly openChat: (taskId: string) => void;
  /** Opens the home's page of Settings, from what a chat shows of the home. */
  readonly openHomePage: () => void;
  readonly connectCards: ConnectCardPage;
  readonly readPreview: NonNullable<ContextType<typeof PreviewImageContext>>;
  readonly downloadFilled: (path: string) => Promise<string | undefined>;
  /** A file of the chat on screen's folder, read to be played. */
  readonly readFolderFile: NonNullable<ContextType<typeof FolderFileContext>>;
  readonly children: ReactNode;
}) {
  return (
    <ChannelNamesProvider client={client} workspaceId={workspaceId}>
      <TakeoverContext.Provider value={takeover}>
        <CenterBrowserSlotContext.Provider value={centerBrowser}>
          <CenterHeartbeatSlotContext.Provider value={centerHeartbeat}>
            <PluginFramesCoveredContext.Provider value={covered}>
              <OpenChatContext.Provider value={openChat}>
                <WorkspaceProvider
                  client={client}
                  workspaceId={workspaceId}
                  timeZone={timeZone}
                  person={person}
                  admin={admin}
                  people={people}
                >
                  <ConnectCardContext.Provider value={connectCards}>
                    <PreviewImageContext.Provider value={readPreview}>
                      <FillDownloadContext.Provider value={downloadFilled}>
                        <FolderFileContext.Provider value={readFolderFile}>
                          <HomeShownProvider onOpenHomePage={openHomePage}>
                            <AtHomeProvider value={atHome}>{children}</AtHomeProvider>
                          </HomeShownProvider>
                        </FolderFileContext.Provider>
                      </FillDownloadContext.Provider>
                    </PreviewImageContext.Provider>
                  </ConnectCardContext.Provider>
                </WorkspaceProvider>
              </OpenChatContext.Provider>
            </PluginFramesCoveredContext.Provider>
          </CenterHeartbeatSlotContext.Provider>
        </CenterBrowserSlotContext.Provider>
      </TakeoverContext.Provider>
    </ChannelNamesProvider>
  );
}

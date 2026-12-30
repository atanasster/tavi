import { useState, type RefObject } from "react";

import { ChatPeopleAnswerSchema, isHousehold, type SidebarPlace, type TaskListRow } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { say as announce } from "../../hooks/use-announce.js";
import { useToast } from "../../hooks/use-toast.js";
import { useT } from "../../lib/i18n.js";
import { ask, read, type SettingsClient } from "../../lib/ipc.js";
import { renameChat, startAfresh } from "../chat-panel/api.js";
import type { CanvasStore } from "../chat/store/types.js";
import type { DeviceView, DeviceViewed } from "../device/DeviceViews.js";
import type { DevicePart } from "../shell/route.js";
import type { useChatNavigation } from "../shell/use-chat-navigation.js";
import { listedName } from "./RowMenu.js";
import type { Listed, ListedDevice } from "./sidebar-layout.js";

/** What a row's menu does beside marking the row, wherever the row is. */
export interface RowDeeds {
  /** Opens what a chat or a device is set up with. */
  readonly settings: (item: Listed) => void;
  /** Opens what a device is, can do and is like now. */
  readonly properties: (item: ListedDevice) => void;
  /** Answers why the name was refused, or nothing when it was kept; an empty one gives a chat its own title back. */
  readonly rename: (item: Listed, name: string) => Promise<string | undefined>;
  /** Shows who is in a chat, beside the button that asked. */
  readonly people: (row: TaskListRow, beside: RefObject<HTMLButtonElement | null>) => void;
  /** Asks whether to leave a chat somebody else shared. */
  readonly leave: (row: TaskListRow) => void;
  /** Asks whether to delete a chat for good. */
  readonly remove: (row: TaskListRow) => void;
  /** The next message of a chat, or to a device, begins with nothing before it. */
  readonly fresh: (item: Listed) => void;
  /** What a row runs by: its page, or its form. */
  readonly schedule: (place: SidebarPlace, change: boolean) => void;
  /** A device's page in Settings, or a part of it. */
  readonly devicePage: (deviceId: string, part?: DevicePart) => void;
  /** Says what was done, with the way back where there is one. */
  readonly say: (text: string, back?: RowUndo) => void;
}

/** The way back from what was done to a row. */
export interface RowUndo {
  readonly undo: () => void;
  /** The row that focus goes to once it is back. */
  readonly rowKey: string;
  /** The part of the page it was done in, whose row that is where another has the same. */
  readonly within: Element | null;
}

/** What the toast says of a row. */
export interface RowSaid {
  readonly text: string;
  readonly back?: RowUndo | undefined;
}

/** What the page does for a row's menu, once for every list of rows on it; `RowOverlays` draws what is shown meanwhile. */
export function useRowDeeds({
  client,
  workspaceId,
  store,
  nav,
  onRemove,
  onLeft,
  onRenamed,
  onDevicePage,
  onDeviceView,
  onOpened,
}: {
  readonly client: SettingsClient;
  readonly workspaceId: string;
  readonly store: CanvasStore;
  readonly nav: Pick<ReturnType<typeof useChatNavigation>, "followWithPanel" | "openDevice" | "openRoutine" | "openSchedule">;
  readonly onRemove: (row: TaskListRow) => void;
  /** The reader is in a chat no more. */
  readonly onLeft: (taskId: string) => void;
  readonly onRenamed: () => void;
  readonly onDevicePage: (deviceId: string, part?: DevicePart) => void;
  /** Which view of a device is to be shown, beside its chat or on its page. */
  readonly onDeviceView: (viewed: DeviceViewed) => void;
  /** Something was opened beside the list, which on a phone covers it. */
  readonly onOpened: () => void;
}) {
  const t = useT();
  const toast = useToast<RowSaid>();
  const [people, setPeople] = useState<{ readonly row: TaskListRow; readonly beside: RefObject<HTMLButtonElement | null> }>();
  const [leaving, setLeaving] = useState<TaskListRow>();
  const say = (text: string, back?: RowUndo): void => {
    toast.say({ text, back });
    announce(text);
  };
  const devicePage = (deviceId: string, part?: DevicePart): void => {
    onDevicePage(deviceId, part);
    onOpened();
  };
  const openSetup = (row: TaskListRow): void =>
    void nav.followWithPanel(row.taskId, "setup").then(onOpened, (failure: unknown) => say(errorMessage(failure)));
  /** Beside the chat it speaks in, or on its page while it has none to read. */
  const viewDevice = ({ device: { id }, row }: ListedDevice, view: DeviceView): void => {
    onDeviceView({ id, view });
    if (row !== undefined) return openSetup(row);
    nav.openDevice(id);
    onOpened();
  };
  const deeds: RowDeeds = {
    say,
    devicePage,
    settings: (item) => (item.kind === "device" ? viewDevice(item, "settings") : openSetup(item.row)),
    properties: (item) => viewDevice(item, "properties"),
    rename: async (item, name) => {
      const answer =
        item.kind === "device"
          ? await ask(client, "hardware", { action: "rename", id: item.device.id, name })
          : await renameChat(client, workspaceId, item.row.taskId, name === "" ? null : name);
      if (!answer.ok) return answer.message;
      // A device's chat has the name of the device, and says it from the next thing said there.
      onRenamed();
      return undefined;
    },
    people: (row, beside) => setPeople({ row, beside }),
    leave: setLeaving,
    remove: onRemove,
    fresh: (item) => {
      const { row } = item;
      if (row === undefined) return;
      // An admin is no more than a reader of the household's chat with a device: the device is what they ask.
      const asked =
        item.kind === "device" && isHousehold(row.principalId)
          ? ask(client, "hardware", { action: "fresh", id: item.device.id })
          : startAfresh(client, workspaceId, row.taskId);
      void asked.then((answer) => say(answer.ok ? t("sessions.fresh.said", { title: listedName(item) }) : answer.message));
    },
    schedule: (place, change) => {
      if (place.kind === "routine") nav.openRoutine(place.id, undefined, change);
      else nav.openSchedule(place.id, change);
      onOpened();
    },
  };
  return {
    deeds,
    toast,
    people:
      people === undefined
        ? undefined
        : {
            ...people,
            close: (refocus: boolean): void => {
              setPeople(undefined);
              if (refocus) people.beside.current?.focus();
            },
          },
    leaving:
      leaving === undefined
        ? undefined
        : {
            row: leaving,
            close: () => setLeaving(undefined),
            /** Answers why it was refused, or nothing once the reader is out of it. */
            leave: async (): Promise<string | undefined> => {
              const answer = await read(client, "tasks", { action: "leave", taskId: leaving.taskId }, ChatPeopleAnswerSchema);
              if (!answer.ok) return answer.message;
              onLeft(leaving.taskId);
              return undefined;
            },
          },
    onChanged: () => void store.loadSessions(),
    onLeft,
  };
}

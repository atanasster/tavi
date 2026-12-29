import type {
  HardwareManifestReview,
  HardwarePayload,
  HardwarePermitted,
  HardwareRules,
  HardwareChange,
  HardwareShown,
  ServedDeviceInfo,
} from "@tavi/contracts";
import { LOCALE_NAMES } from "@tavi/contracts/i18n";

import type { ReactNode } from "react";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { LoadState, Notice, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import type { DevicePart } from "../shell/route.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { DeviceAbout } from "./DeviceAbout.js";
import { DeviceChats } from "./DeviceChats.js";
import { DeviceBecameShared, DeviceLeftReminders } from "./DeviceWhose.js";
import { DeviceEveryday } from "./DeviceEveryday.js";
import { DeviceNow } from "./DeviceNow.js";
import { DevicePermits } from "./DevicePermits.js";
import { DeviceRules } from "./DeviceRules.js";
import { DeviceScreen, screenOf } from "./DeviceScreen.js";
import { DeviceSettings } from "./DeviceSettings.js";
import { DeviceTools } from "./DeviceTools.js";
import { DeviceVoice } from "./DeviceVoice.js";
import { DeviceWatchGroup, useDeviceWatches } from "./DeviceWatches.js";
import { lastHeard, presenceOf } from "./hardware-now.js";
import { ApproveReview } from "./HardwareReview.js";
import { SettingsLink, SettingsUp, type OpenSettings } from "./SettingsLink.js";
import type { AskHardware } from "./units.js";
import { saidKey, useDeviceHome } from "./use-device-home.js";
import { useDeviceSettings } from "./use-device-settings.js";

/** What can be done with a device in a window of its own. */
export interface DeviceDeeds {
  /** Lets a board in, in the place of `replaces`. */
  readonly letIn: (device: ServedDeviceInfo, replaces?: string) => void;
  readonly takeOut: (device: ServedDeviceInfo, part: ServedDeviceInfo["parts"][number]) => void;
  readonly remove: (device: ServedDeviceInfo) => void;
  readonly approve: (device: ServedDeviceInfo, review: HardwareManifestReview, marked: boolean) => void;
}

interface Props {
  readonly device: ServedDeviceInfo;
  /** Its page under this one that is open. */
  readonly part: DevicePart | undefined;
  readonly busy: boolean;
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  readonly askHardware: AskHardware;
  readonly reload: () => void;
  readonly say: (note: string) => void;
  /** What the last deed came to, said under the head. */
  readonly note: ReactNode;
  readonly deeds: DeviceDeeds;
  readonly onOpen: OpenSettings;
}

/** A device's page: how it is now, what is changed of it every day, and rows to the rest. */
export function DevicePage(props: Props) {
  const t = useT();
  const timeZone = useTimeZone();
  const { device, part, note, onOpen } = props;
  const { id, name } = device;
  const heard = lastHeard(device);
  const how = presenceOf(device);
  const words = [
    t(`settings.hardware.${how}`),
    ...(heard === undefined ? [] : [t("settings.hardware.lastHeard", { when: when(heard, timeZone) })]),
  ].join(" · ");
  return part === undefined ? (
    <>
      <SettingsUp to={["hardware"]} label={t("settings.hardware.title")} onOpen={onOpen} />
      <PageHead className="settings-head" title={name} description={words} />
      {note}
      <Main {...props} />
    </>
  ) : (
    <>
      <SettingsUp to={["hardware", id]} label={name} onOpen={onOpen} />
      <PageHead
        className="settings-head"
        title={t(`settings.hardware.part.${part}`)}
        description={t(`settings.hardware.partAbout.${part}`)}
      />
      {note}
      <Part {...props} part={part} />
    </>
  );
}

/** What a device and its boards say they are, with who may use it: read again when one says something else. */
function useShown(device: ServedDeviceInfo) {
  const { client } = useWorkspace();
  const { id } = device;
  return useLoaded(() => ask<HardwareShown>(client, "hardware", { action: "show", id }), [id, saidKey(device), device.belongsTo]);
}

/** Changes what the list has of a device, and has it read again. */
const changes =
  ({ askHardware, reload }: Pick<Props, "askHardware" | "reload">) =>
  async (payload: HardwarePayload): Promise<Outcome<HardwareChange>> => {
    const changed = await askHardware<HardwareChange>(payload);
    if (changed.ok) reload();
    return changed;
  };

function Main(props: Props) {
  const t = useT();
  const { device, busy, nameOf, deeds, onOpen } = props;
  const { id } = device;
  const shown = useShown(device);
  // What a board measures is in the home once it is approved, which is done on this page.
  const inHome = useDeviceHome(id, saidKey(device));
  const settings = useDeviceSettings(id);
  const watched = useDeviceWatches(id);
  const { client } = useWorkspace();
  const rules = useLoaded(() => ask<HardwareRules>(client, "hardware", { action: "rules", id }), [id]).data?.rules.length;
  const change = changes(props);
  const give = async (to: string) => await change({ action: "belongs", id, to });
  const waiting = shown.data?.reviews.filter(({ state }) => state !== "approved") ?? [];
  const screen = screenOf(inHome.home, id);
  const shows = screen === undefined ? 0 : new Set([...screen.shows, ...screen.asked]).size;
  const others = shown.data?.permits.filter(({ holder, can }) => can.length > 0 && !(holder.kind === "device" && holder.id === id));
  const people = others?.filter(({ holder }) => holder.kind === "person").length ?? 0;
  const devices = (others?.length ?? 0) - people;
  const users = [
    ...(people === 0 ? [] : [t("settings.hardware.peopleCount", { count: people })]),
    ...(devices === 0 ? [] : [t("settings.hardware.devicesCount", { count: devices })]),
  ].join(" · ");
  const problem = shown.error ?? inHome.error ?? settings.error ?? watched.error;
  const link = (part: DevicePart) => ({
    to: ["hardware", `${id}/${part}`] as const,
    label: t(`settings.hardware.part.${part}`),
    help: t(`settings.hardware.partAbout.${part}`),
    onOpen,
  });
  return (
    <>
      <LoadState
        error={problem}
        reload={() => {
          for (const one of [shown, inHome, settings, watched]) one.reload();
        }}
        loading={shown.loading && shown.data === undefined}
      />
      {waiting.map((review) => (
        <ApproveReview
          key={`${review.board ?? ""}:${review.digest}`}
          review={review}
          nameOf={nameOf}
          busy={busy}
          onApprove={(marked) => deeds.approve(device, review, marked)}
        />
      ))}
      {device.manifests.length === 0 ? <Notice>{t("settings.hardware.saidNothing")}</Notice> : null}
      {inHome.home?.reads === false || !watched.reads ? <Notice>{t("settings.device.notRead")}</Notice> : null}
      {shown.data === undefined ? null : (
        <>
          {/* An older owner says nothing of either. */}
          {shown.data.whose === undefined ? null : <DeviceBecameShared device={device} whose={shown.data.whose} give={give} />}
          <DeviceLeftReminders
            name={device.name}
            left={shown.data.left ?? []}
            give={async (reminders) => {
              const given = await change({ action: "give-reminders", id, reminders });
              if (given.ok) shown.reload();
              return given;
            }}
          />
        </>
      )}
      <DeviceNow device={device} watches={watched.watches} isAway={watched.isAway} />
      <DeviceEveryday
        device={device}
        home={inHome.home}
        settings={settings}
        whose={shown.data?.whose}
        give={give}
        rename={async (name) => await change({ action: "rename", id, name })}
        stand={async (area) => await change({ action: "area", id, area })}
        changeHome={inHome.change}
      />
      {watched.watches.map((one) => (
        <DeviceWatchGroup
          key={`${one.board ?? ""}/${one.id}`}
          watch={one}
          all={watched.watches}
          rooms={watched.rooms}
          suggested={device.area ?? device.name}
          place={async (asked) => {
            const placed = await watched.place(one, asked);
            // A room that was made here is there for its readings too.
            if (placed.ok) inHome.reload();
            return placed;
          }}
        />
      ))}
      <SettingGroup title={t("settings.hardware.more")}>
        {screen === undefined ? null : (
          <SettingsLink
            {...link("screen")}
            value={shows === 0 ? t("settings.hardware.showsNothing") : t("settings.hardware.showsCount", { count: shows })}
          />
        )}
        <SettingsLink {...link("voice")} value={device.language === null ? t("settings.hardware.asHome") : LOCALE_NAMES[device.language]} />
        <SettingsLink
          {...link("who")}
          {...(others === undefined ? {} : { value: users === "" ? t("settings.hardware.peopleNone") : users })}
        />
        <SettingsLink
          {...link("rules")}
          {...(rules === undefined
            ? {}
            : { value: rules === 0 ? t("settings.hardware.rulesNone") : t("settings.hardware.rulesCount", { count: rules }) })}
        />
        {(settings.data?.settings.length ?? 0) === 0 ? null : <SettingsLink {...link("settings")} />}
        <SettingsLink {...link("about")} />
      </SettingGroup>
    </>
  );
}

function Part({ part, ...props }: Props & { readonly part: DevicePart }) {
  const { device } = props;
  switch (part) {
    case "screen":
      return <ScreenPart device={device} />;
    case "voice":
      return <VoicePart {...props} />;
    case "who":
      return <WhoPart {...props} />;
    case "rules":
      return <DeviceRules id={device.id} />;
    case "settings":
      return <DeviceSettings id={device.id} />;
    case "about":
      return <AboutPart {...props} />;
  }
}

function ScreenPart({ device: { id } }: Pick<Props, "device">) {
  const t = useT();
  const { home, error, loading, reload, change } = useDeviceHome(id);
  const screen = screenOf(home, id);
  return (
    <>
      <LoadState error={error} reload={reload} loading={loading} />
      {home === undefined ? null : screen === undefined ? (
        <Notice>{t("settings.hardware.noScreen")}</Notice>
      ) : (
        <DeviceScreen home={home} screen={screen} change={change} />
      )}
    </>
  );
}

function VoicePart(props: Omit<Props, "part">) {
  const { device } = props;
  const { data, error, loading, reload } = useShown(device);
  const change = changes(props);
  return (
    <>
      <LoadState error={error} reload={reload} loading={loading && data === undefined} />
      <DeviceVoice
        device={device}
        voices={data?.voices}
        save={async (next) => await change({ action: "speech", id: device.id, ...next })}
      />
    </>
  );
}

function WhoPart(props: Omit<Props, "part">) {
  const t = useT();
  const { device, askHardware } = props;
  const { data, error, loading, reload } = useShown(device);
  const change = changes(props);
  return (
    <>
      <LoadState error={error} reload={reload} loading={loading && data === undefined} />
      {data === undefined ? null : (
        <DevicePermits device={device} permits={data.permits} save={async (permit) => await askHardware<HardwarePermitted>(permit)} />
      )}
      <SettingGroup title={t("settings.hardware.ownChat")}>
        <DeviceTools
          tools={device.voiceCore}
          offered={data?.tools ?? []}
          save={async (tools) => await change({ action: "speech", id: device.id, tools })}
        />
      </SettingGroup>
      <DeviceChats device={device} />
    </>
  );
}

function AboutPart(props: Omit<Props, "part">) {
  const { device, busy, nameOf, deeds, say } = props;
  const { data, error, loading, reload } = useShown(device);
  const inHome = useDeviceHome(device.id, saidKey(device));
  const change = changes(props);
  return (
    <>
      <LoadState
        error={error ?? inHome.error}
        reload={() => {
          reload();
          inHome.reload();
        }}
        loading={loading && data === undefined}
      />
      <DeviceAbout
        device={device}
        home={inHome.home}
        reviews={data?.reviews ?? []}
        busy={busy}
        nameOf={nameOf}
        describe={async (about) => await change({ action: "about", id: device.id, about })}
        onLetIn={(replaces) => deeds.letIn(device, replaces)}
        onTakeOut={(part) => deeds.takeOut(device, part)}
        onRemove={() => deeds.remove(device)}
        say={say}
      />
    </>
  );
}

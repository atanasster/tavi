import {
  isHousehold,
  type HardwareManifestReview,
  type HardwarePayload,
  type HardwarePermitted,
  type HardwareChange,
  type ServedDeviceInfo,
} from "@tavi/contracts";

import type { ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { LoadState, Notice, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { useDeviceFacts } from "../device/use-device-facts.js";
import type { DevicePart } from "../shell/route.js";
import { useGiving } from "../device/use-giving.js";
import { DevicePurpose } from "../device/DevicePurpose.js";
import { usePerson, useTimeZone } from "../shell/Workspace.js";
import { DeviceAbout } from "./DeviceAbout.js";
import { DeviceAway } from "./DeviceAway.js";
import { DeviceChats } from "./DeviceChats.js";
import { DeviceWhoseNotices } from "./DeviceWhose.js";
import { DeviceEveryday } from "./DeviceEveryday.js";
import { DeviceFaults } from "./DeviceFaults.js";
import { DeviceMore } from "./DeviceMore.js";
import { DeviceNow } from "./DeviceNow.js";
import { DevicePermits } from "./DevicePermits.js";
import { DeviceRules } from "./DeviceRules.js";
import { DeviceScreen, screenOf } from "./DeviceScreen.js";
import { DeviceSettings } from "./DeviceSettings.js";
import { DeviceTools } from "./DeviceTools.js";
import { DeviceVoice } from "./DeviceVoice.js";
import { DeviceWatchGroup, useDeviceWatches } from "./DeviceWatches.js";
import { awaySinceWords, isUnread, isUnreadInReview, lastHeard, presenceOf } from "./hardware-now.js";
import { ApproveReview, type Approving } from "./HardwareReview.js";
import { SettingsUp, type OpenSettings } from "./SettingsLink.js";
import type { AskHardware } from "./units.js";
import { saidKey, useDeviceHome } from "./use-device-home.js";
import { useDeviceSettings } from "./use-device-settings.js";
import { useDeviceShown } from "./use-device-shown.js";

/** What can be done with a device in a window of its own. */
export interface DeviceDeeds {
  /** Lets a board in, in the place of `replaces`. */
  readonly letIn: (device: ServedDeviceInfo, replaces?: string) => void;
  readonly takeOut: (device: ServedDeviceInfo, part: ServedDeviceInfo["parts"][number]) => void;
  readonly remove: (device: ServedDeviceInfo) => void;
  readonly approve: (device: ServedDeviceInfo, review: HardwareManifestReview, how: Approving) => void;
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
  const words =
    awaySinceWords(t, timeZone, device.comes) ??
    [
      t(`settings.hardware.${how}`),
      ...(heard === undefined ? [] : [t("settings.hardware.lastHeard", { when: when(heard, timeZone) })]),
    ].join(" · ");
  return part === undefined ? (
    <>
      <SettingsUp to={["hardware"]} label={t("settings.hardware.title")} onOpen={onOpen} />
      <PageHead className="settings-head" title={name} description={words} />
      {note}
      {/* Said where it is looked for: "Away" alone would say that it is switched off, and not what to do. Not a second
          time over a review that says it. */}
      {isUnread(device) && !isUnreadInReview(device) ? <Notice>{t("settings.hardware.unread", { name })}</Notice> : null}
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
  const shown = useDeviceShown(device.id, device);
  // What a board measures is in the home once it is approved, which is done on this page.
  const inHome = useDeviceHome(id, saidKey(device));
  const settings = useDeviceSettings(id);
  const watched = useDeviceWatches(id);
  const change = changes(props);
  const { give, asking } = useGiving(device, shown.data?.whose, async (payload) => {
    const done = await change(payload);
    if (done.ok) shown.reload();
    return done;
  });
  const me = usePerson();
  const holder = shown.data?.whose.answersAs;
  const waiting = shown.data?.reviews.filter(({ state }) => state !== "approved") ?? [];
  const screen = screenOf(inHome.home, id);
  const shows = screen === undefined ? 0 : new Set([...screen.shows, ...screen.asked]).size;
  const problem = shown.error ?? inHome.error ?? settings.error ?? watched.error;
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
          keepsSaid={device.keepsSaid}
          busy={busy}
          onApprove={(how) => deeds.approve(device, review, how)}
        />
      ))}
      {device.manifests.length === 0 ? <Notice>{t("settings.hardware.saidNothing")}</Notice> : null}
      {inHome.home?.reads === false || !watched.reads ? <Notice>{t("settings.device.notRead")}</Notice> : null}
      <DeviceWhoseNotices
        device={device}
        shown={shown.data}
        change={async (payload) => {
          const done = await change(payload);
          if (done.ok) shown.reload();
          return done;
        }}
        give={give}
      />
      {asking}
      <DeviceNow device={id} reports={device.reports} watches={watched.watches} isAway={watched.isAway} />
      {device.hasFaults === undefined ? null : (
        <DeviceFaults device={device} save={async (next) => await change({ action: "away", id, ...next })} />
      )}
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
      {device.comes === undefined ? null : (
        <DeviceAway device={device} save={async (next) => await change({ action: "away", id, ...next })} />
      )}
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
      {holder === undefined || !(isHousehold(holder) || holder === me) ? null : <DevicePurpose key={holder} id={id} />}
      <DeviceMore
        device={device}
        permits={shown.data?.permits}
        shows={shows}
        parts={[
          ...(screen === undefined ? [] : ["screen" as const]),
          "voice",
          "who",
          "rules",
          ...((settings.data?.settings.length ?? 0) === 0 ? [] : ["settings" as const]),
          "about",
        ]}
        onOpen={onOpen}
      />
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
  const { data, error, loading, reload } = useDeviceShown(device.id, device);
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
  const { data, error, loading, reload } = useDeviceShown(device.id, device);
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
  const { data, error, loading, reload } = useDeviceShown(device.id, device);
  const inHome = useDeviceHome(device.id, saidKey(device));
  const its = useDeviceFacts(device.id);
  const change = changes(props);
  return (
    <>
      <LoadState
        error={error ?? inHome.error ?? its.error}
        reload={() => {
          reload();
          inHome.reload();
          its.reload();
        }}
        loading={loading && data === undefined}
      />
      <DeviceAbout
        device={device}
        home={inHome.home}
        reviews={data?.reviews ?? []}
        facts={its.facts}
        isAway={its.isAway}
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

import { VIDEO_LIMITS, presetVideoNever, readsVideo } from "@tavi/contracts";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { SettingFold, SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, SwitchRow, ValueRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import { modelActions, type BrowsedModel, type ConnectionSummary } from "./models-api.js";
import type { VideoStatus } from "./video-api.js";

/** A model whose native video waits on its disclosure being read and confirmed. */
export interface VideoDisclosure {
  readonly model: string;
  readonly disclosure: string;
}

/**
 * A connection's native-video switches: each model its catalog or a probe says reads video can be sent whole
 * clips, turned on after its disclosure; any other model can be probed. An
 * endpoint that takes no video (its preset says so) and a provider-managed
 * connection show none.
 */
export function VideoModels({
  connection,
  models,
  busy,
  onAsk,
  onChanged,
  onProbe,
}: {
  readonly connection: ConnectionSummary;
  readonly models: readonly BrowsedModel[];
  readonly busy: string | undefined;
  /** On asks first: the owner answers an unconfirmed one with its disclosure, shown before anything is sent. */
  readonly onAsk: (asked: VideoDisclosure) => void;
  readonly onChanged: () => void;
  readonly onProbe: (model: string) => void;
}) {
  const t = useT();
  const on = new Set(connection.videoModels ?? []);
  // A model turned on and since gone from the catalog keeps its row, so it can still be turned off.
  const listed = [
    ...models.map((model) => ({ modelId: model.modelId, name: model.displayName ?? model.modelId, reads: readsVideo(model.capabilities) })),
    ...[...on]
      .filter((modelId) => !models.some((model) => model.modelId === modelId))
      .map((modelId) => ({ modelId, name: modelId, reads: false })),
  ];
  if (listed.length === 0 || connection.providerBinding !== undefined || presetVideoNever(connection.baseUrl)) return null;
  return (
    <SettingFold
      title={on.size === 0 ? t("settings.video.native") : t("settings.video.nativeOn", { count: String(on.size) })}
      count={listed.length}
      about={t("settings.video.nativeHint", {
        minutes: String(VIDEO_LIMITS.viewMaxDurationSec / 60),
        size: String(VIDEO_LIMITS.viewMaxBytes / 1024 / 1024),
      })}
    >
      {listed.map(({ modelId, name, reads }) =>
        reads || on.has(modelId) ? (
          <VideoModelRow
            key={modelId}
            connectionId={connection.connectionId}
            modelId={modelId}
            name={name}
            on={on.has(modelId)}
            busy={busy !== undefined}
            onAsk={onAsk}
            onChanged={onChanged}
          />
        ) : (
          <ActionRow
            key={modelId}
            label={name}
            busy={busy !== undefined}
            deeds={[
              {
                label:
                  busy === `probe-video:${connection.connectionId}:${modelId}` ? t("settings.video.probing") : t("settings.video.probe"),
                name: t("settings.video.probeLabel", { name }),
                onPress: () => onProbe(modelId),
              },
            ]}
          />
        ),
      )}
    </SettingFold>
  );
}

function VideoModelRow({
  connectionId,
  modelId,
  name,
  on,
  busy,
  onAsk,
  onChanged,
}: {
  readonly connectionId: string;
  readonly modelId: string;
  readonly name: string;
  readonly on: boolean;
  readonly busy: boolean;
  readonly onAsk: (asked: VideoDisclosure) => void;
  readonly onChanged: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const setting = useSetting(on, async (next) => {
    const outcome = await modelActions.setVideo(client, connectionId, modelId, next);
    if (!outcome.ok && "disclosure" in outcome) {
      onAsk({ model: modelId, disclosure: outcome.disclosure });
      return ASKED;
    }
    if (outcome.ok) onChanged();
    return outcome;
  });
  return <SwitchRow label={name} name={t("settings.video.sendWhole", { name })} setting={setting} disabled={busy} />;
}

/** Each capability's name as the page says it. */
const CAPABILITY_NAMES: Readonly<Record<string, UiKey>> = {
  pose: "settings.video.capability.pose",
  transcribe: "settings.video.capability.transcribe",
  ocr: "settings.video.capability.ocr",
};

/** What `doctor` says of the video analysers: each capability's chain, and why `analyzers.json` was not used. */
export function VideoAnalyzerStatus({
  status,
  loading,
  error,
  onCheck,
}: {
  readonly status: VideoStatus | undefined;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly onCheck: () => void;
}) {
  const t = useT();
  const ffmpeg = (found: VideoStatus): string =>
    t("settings.video.ffmpeg", {
      ffmpeg:
        found.ffmpeg !== "missing"
          ? found.ffmpeg
          : found.fix === undefined
            ? t("settings.video.notInstalled")
            : t("settings.video.notInstalledFix", { fix: found.fix }),
    });
  return (
    <SettingGroup title={t("settings.video.analysers")} list>
      <ActionRow
        label={t("settings.video.canRun")}
        help={
          status === undefined
            ? t("settings.video.analysersHint")
            : [
                ffmpeg(status),
                status.confinement === undefined ? undefined : t("settings.video.runs", { confinement: status.confinement }),
                status.detail,
              ]
                .filter(Boolean)
                .join(" · ")
        }
        busy={loading}
        error={error}
        deeds={[
          {
            label: loading
              ? t("settings.rhumb.checking")
              : status === undefined
                ? t("settings.video.check")
                : t("settings.video.checkAgain"),
            onPress: onCheck,
          },
        ]}
        details={
          status?.enabled === false ? (
            <CommandDetails of={t("settings.video.analysers")} command="tavi config set video.enabled on" />
          ) : undefined
        }
      />
      {status === undefined ? null : (
        <>
          {status.enabled === false ? <Failure alert={false}>{t("settings.video.toolsOff")}</Failure> : null}
          {status.offIn === undefined ? null : <Notice>{t("settings.video.offIn", { workspaces: status.offIn.join(", ") })}</Notice>}
          {status.broken === undefined ? null : <Failure alert={false}>{status.broken}</Failure>}
          {status.configError === undefined ? null : (
            <Failure alert={false}>{t("settings.video.configError", { error: status.configError })}</Failure>
          )}
          {Object.entries(status.chains).map(([capability, entries]) => (
            <ValueRow
              key={capability}
              label={Object.hasOwn(CAPABILITY_NAMES, capability) ? t(CAPABILITY_NAMES[capability] as UiKey) : capability}
              {...(entries.length === 0
                ? { value: t("settings.video.none") }
                : {
                    help: entries.map((entry) => (
                      <span key={entry} className="setting-line">
                        {entry}
                      </span>
                    )),
                  })}
            />
          ))}
        </>
      )}
    </SettingGroup>
  );
}

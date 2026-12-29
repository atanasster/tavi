import { useState } from "react";

import {
  MESSAGING_PROFILE_TOOLS,
  triggerInWords,
  type ChannelRoomRecord,
  type ChannelRoomWaiting,
  type ChannelsGrantsAnswer,
  type ChannelsPayload,
  type ChannelsRoomsAnswer,
  type NamedTools,
} from "@tavi/contracts";

import { useAction, useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateCore, translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome, type Outcome } from "../../lib/ipc.js";
import { Details } from "../../ui/Details.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { LoadState, Notice, PageHead, PageNote, StatusBadge } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ValueRow } from "../../ui/SettingRow.js";
import { load, request } from "../settings/channels-api.js";
import { FormActions, FormFailure } from "../settings/FormParts.js";
import { grantDeed, namedTools } from "../settings/rule-words.js";
import { AppLink } from "../shell/AppLink.js";
import { appsPath } from "../shell/route.js";
import { useWorkspace } from "../shell/Workspace.js";
import { appActions } from "./apps-api.js";
import { channelAccountOf, type ChannelAccountView } from "./ChannelAccount.js";

/**
 * The rooms of a channel, a page under its app's: the groups it listens in and those that wait to be added, whether
 * each reads along, and what Tavi may do there that differs from Permissions. A room and a person go by the names they
 * have here; their ids are in Details.
 */
export function AppRooms({ appId, onApp }: { readonly appId: string; readonly onApp: () => void }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const shown = useLoaded(() => appActions.show(client, appId, workspaceId));
  const channels = useLoaded(() => load(client, workspaceId, false));
  const app = shown.data?.app;
  const views = (app?.accounts ?? []).flatMap(({ accountId }) => {
    const view = channelAccountOf(channels.data, accountId);
    return view?.descriptor?.groups === undefined ? [] : [view];
  });
  const known = app !== undefined && channels.data !== undefined;
  return (
    <section className="settings settings-column">
      <nav className="settings-up" aria-label={t("settings.page.up")}>
        <AppLink className="back-link" href={appsPath({ appId })} onFollow={onApp}>
          <span aria-hidden="true">←</span> {app?.name ?? t("apps.page.title")}
        </AppLink>
      </nav>
      <PageHead className="settings-head" title={t("settings.rooms.rooms")} description={t("settings.rooms.about")} />
      <LoadState
        error={shown.error ?? channels.error}
        reload={() => {
          shown.reload();
          channels.reload();
        }}
        loading={(shown.loading && app === undefined) || (channels.loading && channels.data === undefined)}
      />
      {known && views.length === 0 ? <Notice>{t("settings.rooms.none")}</Notice> : null}
      {views.map((view) => (
        <ConnectionRooms key={view.connection.connectionId} view={view} several={views.length > 1} />
      ))}
    </section>
  );
}

type Grant = ChannelsGrantsAnswer["grants"][number];
type RoomsRequest = Extract<ChannelsPayload, { readonly action: "rooms" }>;
type GrantsRequest = Extract<ChannelsPayload, { readonly action: "grants" }>;

function ConnectionRooms({
  view: { connection, descriptor, data },
  several,
}: {
  readonly view: ChannelAccountView;
  /** The app has other connections with rooms: each says whose these are. */
  readonly several: boolean;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { connectionId } = connection;
  const at = { workspaceId, connectionId } as const;
  const rooms = useLoaded(() => request<ChannelsRoomsAnswer>(client, { action: "rooms", ...at, op: "list" }));
  const grants = useLoaded(() => request<ChannelsGrantsAnswer>(client, { action: "grants", ...at, op: "list" }));
  const apps = useLoaded(() => appActions.list(client, workspaceId));
  // The connected apps' tools by name: until they are read, one of theirs is shown by its id.
  const tools: NamedTools = Object.fromEntries(
    (apps.data?.apps ?? []).flatMap((app) => app.tools.map(({ toolId, title }) => [toolId, { app: app.name, title }])),
  );
  const {
    busy: running,
    note,
    tone,
    run,
    say,
  } = useAction(() => {
    rooms.reload();
    grants.reload();
  });
  const busy = running !== undefined;
  /** What a dialog adds: a room, that one of those waiting, or an exception. */
  const [adding, setAdding] = useState<"room" | ChannelRoomWaiting | "grant">();
  const close = (): void => setAdding(undefined);

  /** What a change did, and what of it could not be done yet. */
  const change = async (payload: RoomsRequest | GrantsRequest, done: string): Promise<Outcome<string>> =>
    mapOutcome(await request<{ readonly notApplied?: string }>(client, payload), ({ notApplied }) =>
      notApplied === undefined ? done : `${done} ${notApplied}`,
    );
  const inRoom = (op: "set" | "remove" | "leave", conversationId: string, done: string, more: Partial<RoomsRequest> = {}): void =>
    void run(`${op}:${conversationId}`, () => change({ action: "rooms", ...at, op, conversationId, ...more }, done));
  /** From a dialog: refused, the dialog says so and stays. */
  const fromDialog = async (payload: RoomsRequest | GrantsRequest, done: string): Promise<string | undefined> => {
    const made = await change(payload, done);
    if (!made.ok) return made.message;
    say(made.value);
    rooms.reload();
    grants.reload();
    return undefined;
  };

  const listed = rooms.data?.rooms ?? [];
  const contacts = data.people
    .filter((person) => person.connectionId === connectionId)
    .map((person) => ({ id: person.externalSenderId, name: person.displayName ?? person.principalId }));
  const left = Object.entries(rooms.data?.drops ?? {}).filter(([, count]) => count !== undefined && count > 0);
  return (
    <>
      <LoadState
        error={rooms.error ?? grants.error}
        reload={() => {
          rooms.reload();
          grants.reload();
        }}
        loading={(rooms.loading && rooms.data === undefined) || (grants.loading && grants.data === undefined)}
      >
        <PageNote tone={tone} note={note} />
      </LoadState>
      {rooms.data === undefined || rooms.data.waiting.length === 0 ? null : (
        <SettingGroup title={t("settings.rooms.waiting")}>
          {rooms.data.waiting.map((waiting) => (
            <WaitingRoom
              key={waiting.conversationId}
              waiting={waiting}
              busy={busy}
              onAdd={() => setAdding(waiting)}
              onLeave={() => inRoom("leave", waiting.conversationId, t("settings.rooms.left"))}
            />
          ))}
        </SettingGroup>
      )}
      {rooms.data === undefined ? null : (
        <SettingGroup title={several ? t("settings.rooms.roomsOf", { label: connection.label }) : t("settings.rooms.rooms")}>
          {listed.length === 0 ? <ValueRow label={t("settings.rooms.empty")} help={t("settings.rooms.emptyHelp")} /> : null}
          {listed.map((room) => (
            <RoomRow
              key={room.conversationId}
              room={room}
              refused={rooms.data?.details?.[room.conversationId]}
              busy={busy}
              onContext={(context) =>
                inRoom(
                  "set",
                  room.conversationId,
                  t(context === "recent" ? "settings.rooms.nowReadsRecent" : "settings.rooms.nowReadsOnly", { label: room.label }),
                  { context },
                )
              }
              onRemove={() => inRoom("remove", room.conversationId, t("settings.rooms.removed", { label: room.label }))}
            />
          ))}
          <ActionRow
            label={t("settings.rooms.addTitle")}
            help={t("settings.rooms.addHelp")}
            busy={busy}
            deeds={[{ label: t("settings.rooms.addOpen"), asks: true, onPress: () => setAdding("room") }]}
          />
          {left.length === 0 ? null : (
            <ValueRow
              label={t("settings.rooms.dropped")}
              help={t("settings.rooms.droppedHelp")}
              value={left.reduce((sum, [, count]) => sum + (count ?? 0), 0)}
              details={
                <Details of={t("settings.rooms.dropped")}>
                  <p>{left.map(([reason, count]) => `${String(count)} ${reason}`).join(", ")}</p>
                </Details>
              }
            />
          )}
        </SettingGroup>
      )}
      {/* An exception names its room, so the rooms are read first. */}
      {grants.data === undefined || rooms.data === undefined ? null : (
        <SettingGroup title={t("settings.rooms.grants")} about={t("settings.rooms.grantsAbout")}>
          {grants.data.grants.length === 0 ? <ValueRow label={t("settings.rooms.noGrants")} /> : null}
          {grants.data.grants.map((grant) => (
            <GrantRow
              key={grant.grantId}
              grant={grant}
              where={
                grant.scopeKind === "room"
                  ? t("settings.rooms.scopeRoom", {
                      name: listed.find((room) => room.conversationId === grant.scopeId)?.label ?? t("settings.rooms.goneRoom"),
                    })
                  : t("settings.rooms.scopeContact", {
                      name:
                        contacts.find(({ id }) => id === grant.scopeId)?.name ??
                        t(data.peopleKnown ? "settings.rooms.someone" : "settings.rooms.unreadPerson"),
                    })
              }
              tools={tools}
              busy={busy}
              onRevoke={() =>
                void run(`revoke:${grant.grantId}`, () =>
                  change({ action: "grants", ...at, op: "revoke", grantId: grant.grantId }, t("settings.rooms.revokedNote")),
                )
              }
            />
          ))}
          <ActionRow
            label={t("settings.rooms.grantTitle")}
            help={t(listed.length + contacts.length === 0 ? "settings.rooms.nobody" : "settings.rooms.grantHelp")}
            busy={busy}
            deeds={[
              {
                label: t("settings.rooms.addOpen"),
                name: `${t("settings.rooms.addOpen")} ${t("settings.rooms.grantTitle")}`,
                asks: true,
                disabled: listed.length + contacts.length === 0,
                onPress: () => setAdding("grant"),
              },
            ]}
          />
        </SettingGroup>
      )}
      {adding === undefined || adding === "grant" ? null : (
        <AddRoom
          waiting={adding === "room" ? undefined : adding}
          // The platform's rooms not listed yet: their names are the platform's, display only.
          candidates={(rooms.data?.candidates ?? []).filter(({ id }) => !listed.some((room) => room.conversationId === id))}
          onClose={close}
          onAdd={(room) => fromDialog({ action: "rooms", ...at, op: "add", ...room }, translateNow("settings.rooms.added"))}
        />
      )}
      {adding === "grant" ? (
        <AddGrant
          rooms={listed}
          contacts={contacts}
          tools={tools}
          // An email thread is no one-to-one chat: there a tool is only ever refused.
          allows={descriptor?.kind === "chat"}
          onClose={close}
          onAdd={(grant) => fromDialog({ action: "grants", ...at, op: "add", ...grant }, translateNow("settings.rooms.granted"))}
        />
      ) : null}
    </>
  );
}

/** A room that waits to be added, or left. */
function WaitingRoom({
  waiting: { conversationId, roomName, how, by },
  busy,
  onAdd,
  onLeave,
}: {
  readonly waiting: ChannelRoomWaiting;
  readonly busy: boolean;
  readonly onAdd: () => void;
  readonly onLeave: () => void;
}) {
  const t = useT();
  const name = roomName ?? t("settings.rooms.unnamed");
  return (
    <ActionRow
      label={name}
      help={t(how === "added" ? "settings.rooms.addedBy" : "settings.rooms.spoke")}
      busy={busy}
      deeds={[{ label: t("settings.rooms.addAs"), name: t("settings.rooms.addAsLabel", { name }), asks: true, onPress: onAdd }]}
      // The bot leaves where its channel can; elsewhere the refusal says to remove it in the room itself.
      more={[{ label: t("settings.rooms.leaveLabel", { name }), danger: true, onSelect: onLeave }]}
      details={
        <Details of={name}>
          <p>
            <code>{conversationId}</code>
          </p>
          {how === "added" ? (
            <p>
              {t("settings.rooms.by")} <code>{by}</code>
            </p>
          ) : null}
        </Details>
      }
    />
  );
}

/** A room Tavi listens in: whom it answers there, and whether it reads along. */
function RoomRow({
  room: { conversationId, label, trigger, members, context, introState, disabledAt },
  refused,
  busy,
  onContext,
  onRemove,
}: {
  readonly room: ChannelRoomRecord;
  /** Why its last message was not taken there. */
  readonly refused: string | undefined;
  readonly busy: boolean;
  readonly onContext: (context: ChannelRoomRecord["context"]) => void;
  readonly onRemove: () => void;
}) {
  const t = useT();
  const recent = context === "recent";
  return (
    <ActionRow
      label={label}
      help={[
        t("settings.rooms.answersWhen", { trigger: triggerInWords(trigger, translateCore) }),
        t(members === "operator-only" ? "settings.rooms.onlyYou" : "settings.rooms.allowedPeople"),
        recent ? t("settings.rooms.readsRecent", { count: 20 }) : t("settings.rooms.readsOnly"),
        ...(introState === "pending"
          ? [t("settings.rooms.introPending")]
          : introState === "uncertain"
            ? [t("settings.rooms.introUncertain")]
            : []),
      ].join(" · ")}
      state={
        disabledAt === undefined ? (
          t(recent ? "settings.rooms.readsAlong" : "settings.rooms.readsNotAlong")
        ) : (
          <StatusBadge status="disabled" />
        )
      }
      error={refused === undefined ? undefined : t("settings.rooms.refused", { reason: refused })}
      busy={busy}
      deeds={[
        {
          label: t(recent ? "settings.rooms.readOnlyAction" : "settings.rooms.readRecentAction"),
          name: t(recent ? "settings.rooms.stopReadingLabel" : "settings.rooms.readLabel", { label }),
          onPress: () => onContext(recent ? "off" : "recent"),
        },
      ]}
      more={[{ label: t("settings.rooms.removeLabel", { label }), danger: true, onSelect: onRemove }]}
      details={
        <Details of={label}>
          <p>
            <code>{conversationId}</code>
          </p>
        </Details>
      }
    />
  );
}

/** What Tavi may or may never do in one room, or for one person. One that ended is still told. */
function GrantRow({
  grant: { toolId, mode, scopeId, grantId, inForce, revokedAt },
  where,
  tools,
  busy,
  onRevoke,
}: {
  readonly grant: Grant;
  readonly where: string;
  readonly tools: NamedTools;
  readonly busy: boolean;
  readonly onRevoke: () => void;
}) {
  const t = useT();
  const deed = grantDeed(t, [toolId], tools);
  return (
    <ActionRow
      label={deed}
      help={where}
      state={
        inForce
          ? t(mode === "deny" ? "settings.rooms.never" : "settings.rooms.allowed")
          : t(revokedAt === undefined ? "settings.rooms.expired" : "settings.rooms.revoked")
      }
      busy={busy}
      deeds={
        inForce ? [{ label: t("settings.rooms.revoke"), name: t("settings.rooms.revokeLabel", { what: deed }), onPress: onRevoke }] : []
      }
      details={
        <Details of={deed}>
          <p>
            <code>{toolId}</code> <code>{scopeId}</code> <code>{grantId}</code>
          </p>
        </Details>
      }
    />
  );
}

/** What a room may be called here, and no longer. */
const NAME_MAX = 120;

/**
 * Adds a room: one that waits, one the platform lists, or any by its id. It is called what the platform calls it unless
 * the person says otherwise, and never by its id.
 */
function AddRoom({
  waiting,
  candidates,
  onAdd,
  onClose,
}: {
  /** The one to add, where that is settled. */
  readonly waiting: ChannelRoomWaiting | undefined;
  readonly candidates: NonNullable<ChannelsRoomsAnswer["candidates"]>;
  readonly onAdd: (room: { readonly conversationId: string; readonly label: string }) => Promise<string | undefined>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [picked, setPicked] = useState(waiting?.conversationId ?? "");
  const [typed, setTyped] = useState("");
  /** What the person calls it, once they wrote that. */
  const [called, setCalled] = useState<string>();
  const conversationId = typed.trim() === "" ? picked : typed.trim();
  const known = waiting?.roomName ?? candidates.find(({ id }) => id === conversationId)?.name ?? "";
  const name = called ?? known.slice(0, NAME_MAX);
  const complete = conversationId !== "" && name.trim() !== "";
  const { saving, failure, submit } = useFormSubmit(complete, () => onAdd({ conversationId, label: name.trim() }), onClose);
  const byId = (
    <Field label={t("settings.rooms.roomById")}>
      <input value={typed} maxLength={256} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
    </Field>
  );
  return (
    <Modal title={t("settings.rooms.addTitle")} busy={saving} onClose={onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {waiting !== undefined ? null : candidates.length === 0 ? (
          byId
        ) : (
          <Field label={t("settings.rooms.room")}>
            {(control) => (
              <Select {...control} aria-label={t("settings.rooms.room")} value={picked} onChange={(event) => setPicked(event.target.value)}>
                <option value="">{t("settings.rooms.choose")}</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.place === undefined ? candidate.name : `${candidate.name} (${candidate.place})`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label={t("settings.rooms.name")} hint={t("settings.rooms.nameHint")}>
          <input value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(event) => setCalled(event.target.value)} />
        </Field>
        {waiting !== undefined || candidates.length === 0 ? null : <Details of={t("settings.rooms.addTitle")}>{byId}</Details>}
        <FormFailure message={failure} />
        <FormActions
          saving={saving}
          disabled={saving || !complete}
          cancelDisabled={saving}
          label={t("settings.rooms.add")}
          onCancel={onClose}
        />
      </form>
    </Modal>
  );
}

type NewGrant = Required<Pick<GrantsRequest, "scopeKind" | "scopeId" | "toolId" | "mode">>;

/** Adds an exception: where, what, and whether Tavi never does it there or may after asking. */
function AddGrant({
  rooms,
  contacts,
  tools,
  allows,
  onAdd,
  onClose,
}: {
  readonly rooms: readonly ChannelRoomRecord[];
  readonly contacts: readonly { readonly id: string; readonly name: string }[];
  readonly tools: NamedTools;
  /** Somebody's one-to-one chat may be allowed what chats are otherwise not. */
  readonly allows: boolean;
  readonly onAdd: (grant: NewGrant) => Promise<string | undefined>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [where, setWhere] = useState("");
  const [mode, setMode] = useState<"allow" | "deny">("deny");
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState("");
  const scopeKind = where.startsWith("room:") ? "room" : "contact";
  const scopeId = where.slice(where.indexOf(":") + 1);
  // A room is only ever denied a tool.
  const mayAllow = allows && scopeKind === "contact" && where !== "";
  const chosen = mayAllow ? mode : "deny";
  const offered = namedTools(t, tools).filter(({ pattern }) => chosen === "deny" || MESSAGING_PROFILE_TOOLS.includes(pattern));
  const toolId = typed.trim() !== "" ? typed.trim() : offered.some(({ pattern }) => pattern === picked) ? picked : "";
  const complete = scopeId !== "" && toolId !== "";
  const { saving, failure, submit } = useFormSubmit(complete, () => onAdd({ scopeKind, scopeId, toolId, mode: chosen }), onClose);
  return (
    <Modal title={t("settings.rooms.grantTitle")} busy={saving} onClose={onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t("settings.rooms.where")}>
          {(control) => (
            <Select {...control} aria-label={t("settings.rooms.where")} value={where} onChange={(event) => setWhere(event.target.value)}>
              <option value="">{t("settings.rooms.chooseWhere")}</option>
              {rooms.map((room) => (
                <option key={room.conversationId} value={`room:${room.conversationId}`}>
                  {t("settings.rooms.whereRoom", { name: room.label })}
                </option>
              ))}
              {contacts.map(({ id, name }) => (
                <option key={id} value={`contact:${id}`}>
                  {t("settings.rooms.whereContact", { name })}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {mayAllow ? (
          <Field label={t("settings.rooms.grant")}>
            {(control) => (
              <Select
                {...control}
                aria-label={t("settings.rooms.grant")}
                value={mode}
                onChange={(event) => setMode(event.target.value === "allow" ? "allow" : "deny")}
              >
                <option value="deny">{t("settings.rooms.never")}</option>
                <option value="allow">{t("settings.rooms.allowed")}</option>
              </Select>
            )}
          </Field>
        ) : null}
        <Field label={t("settings.rooms.what")}>
          {(control) => (
            <Select
              {...control}
              aria-label={t("settings.rooms.what")}
              searchable
              focusSearch
              searchPlaceholder={t("settings.rooms.searchTool")}
              value={toolId === picked ? picked : ""}
              onChange={(event) => {
                setPicked(event.target.value);
                setTyped("");
              }}
            >
              <option value="">{t("settings.rooms.chooseTool")}</option>
              {offered.map(({ pattern, deed }) => (
                <option key={pattern} value={pattern}>
                  {deed}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Details of={t("settings.rooms.what")}>
          <Field label={t("settings.rooms.toolById")}>
            <input value={typed} maxLength={200} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
          </Field>
        </Details>
        <FormFailure message={failure} />
        <FormActions
          saving={saving}
          disabled={saving || !complete}
          cancelDisabled={saving}
          label={t("settings.action.save")}
          onCancel={onClose}
        />
      </form>
    </Modal>
  );
}

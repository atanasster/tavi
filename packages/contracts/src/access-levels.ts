import type { IpcCommand, IpcParsedPayload } from "./ipc.js";
import type { AccessLevel, PersonRole } from "./people.js";
import type { UiBridgeCommand } from "./ui-bridge.js";

/**
 * What a signed-in person must be for each thing a page can ask.
 *
 * A member runs their own chats, memory, reminders and routines, and reads what the chat page shows. What changes the
 * household's Tavi — models, keys, plugins, apps, channels, shared instructions, the host's folders — is an admin's.
 * This says only who may ask; whose chat or record a request names is a check of its own.
 */

/** The actions a payload can carry; a payload that may leave its action out has the empty one. */
type ActionOf<P> = P extends unknown
  ? P extends { readonly action?: infer A }
    ? Extract<A, string> | (undefined extends A ? "" : never)
    : ""
  : never;

/**
 * One level for each action of a command, so a new action does not compile without its row. A command with no actions
 * has one level, and so may one that is wholly an admin's or the terminal's: that opens nothing to a member unseen.
 */
type LevelRow<C extends IpcCommand> =
  | { readonly [A in ActionOf<IpcParsedPayload<C>>]: AccessLevel }
  | ([ActionOf<IpcParsedPayload<C>>] extends [""] ? AccessLevel : Exclude<AccessLevel, "member">);

export const PAGE_ACCESS_LEVELS: { readonly [C in UiBridgeCommand]: LevelRow<C> } = {
  // A person's own chats and what happens in them. An approval's "always" is a rule for the whole household: whoever
  // enforces this table takes that answer from an admin only.
  run: "member",
  reply: "member",
  subscribe: "member",
  unsubscribe: "member",
  abort: "member",
  cancel: "member",
  tasks: {
    "": "member",
    list: "member",
    sidebar: "member",
    prompts: "member",
    transcript: "member",
    notices: "member",
    label: "member",
    "stop-handoff": "member",
    share: "member",
    unshare: "member",
    leave: "member",
    members: "member",
    delete: "member",
  },
  approve: "member",
  approvals: {
    list: "member",
    approve: "member",
    reject: "member",
    show: "member",
    history: "member",
    needs: "member",
    answer: "member",
  },
  review: "member",
  artifacts: {
    "": "member",
    read: "member",
    upload: "member",
  },
  "chat-context": {
    get: "member",
    set: "member",
    reset: "member",
    history: "member",
    rename: "member",
    icon: "member",
    export: "member",
    forget: "member",
    compact: "member",
    afresh: "member",
    rewind: "member",
    memory: "member",
  },
  chats: { list: "member", name: "member", permit: "member" },
  "browser-live": {
    watch: "member",
    ack: "member",
    unwatch: "member",
    take: "member",
    input: "member",
    select: "member",
    dialog: "member",
    decline: "member",
    upload: "member",
    "upload-cancel": "member",
    release: "member",
  },
  "plugin-commands": {
    list: "member",
    run: "member",
  },
  // A person's own reminders, routines, check-ins and preferences.
  reminders: {
    list: "member",
    get: "member",
    create: "member",
    update: "member",
    cancel: "member",
    pause: "member",
    resume: "member",
    snooze: "member",
    acknowledge: "member",
    fires: "member",
    todos: "member",
    "todo-add": "member",
    "todo-update": "member",
    "todo-remove": "member",
  },
  routines: {
    list: "member",
    get: "member",
    create: "member",
    update: "member",
    pause: "member",
    resume: "member",
    archive: "member",
    revisions: "member",
    edit: "member",
    undo: "member",
    run: "member",
    preview: "member",
    history: "member",
    inspect: "member",
    explain: "member",
    verify: "member",
    cancel: "member",
    retry_delivery: "member",
    resume_delivery: "member",
    targets: "member",
    add_target: "member",
    sources: "member",
    detail: "member",
    ledger: "member",
    artifact: "member",
    revoke_grant: "member",
    readiness: "member",
    reevaluate: "member",
    answers: "member",
    always_answer: "member",
    forget_answer: "member",
    checkpoints: "member",
  },
  // A schedule may name a folder of the host's: whoever enforces this table refuses one from a member.
  schedules: {
    list: "member",
    show: "member",
    history: "member",
    add: "member",
    update: "member",
    enable: "member",
    disable: "member",
    remove: "member",
    run: "member",
    agenda: "member",
    preview: "member",
    tools: "member",
    webhook: "member",
    "email-trigger": "member",
  },
  heartbeat: {
    get: "member",
    options: "member",
    set: "member",
    instructions: "member",
    "set-instructions": "member",
    history: "member",
    "run-now": "member",
    pause: "member",
    resume: "member",
    log: "member",
    items: "member",
    mute: "member",
    unmute: "member",
    "set-provider": "member",
    egress: "member",
    item: "member",
    recent: "member",
    forget: "member",
    offer: "member",
    start: "member",
  },
  center: {
    summary: "member",
    watch: "member",
  },
  "ui-preferences": {
    get: "member",
    mark: "member",
    layout: "member",
  },
  memory: {
    list: "member",
    get: "member",
    remember: "member",
    correct: "member",
    approve: "member",
    reject: "member",
    replace: "member",
    forget: "member",
    usage: "member",
    card: "member",
    "card-all": "member",
    "decide-all": "member",
    move: "member",
    why: "member",
    provider: "member",
    // The one service that holds everybody's memory, and what is sent to it.
    "set-provider": "admin",
    egress: "admin",
    reindex: "admin",
    // With nobody named they go over everyone's chats and memory.
    "review-now": "admin",
    "consolidate-now": "admin",
  },
  people: {
    me: "member",
    "sign-ins": "member",
    "end-sign-in": "member",
    password: "member",
    profile: "member",
    pair: "member",
    pairing: "member",
    "confirm-pair": "member",
    "cancel-pair": "member",
    list: "admin",
    invite: "admin",
    "cancel-invite": "admin",
    role: "admin",
    "reset-link": "admin",
    remove: "admin",
    "set-password": "terminal",
  },
  // A chat's folder is a member's; a folder of the host's is not theirs to open.
  folder: {
    show: "member",
    files: "member",
    read: "member",
    reset: "member",
    set: "admin",
    attach: "admin",
    detach: "admin",
  },
  browse: "admin",
  browser: {
    list: "member",
    visits: "member",
    close: "member",
    recipes: "admin",
    "propose-site-note": "admin",
    // The profile of whoever asks; everybody's at once is an admin's.
    "clear-profile": "member",
  },
  permissions: {
    grants: "member",
    revoke: "member",
    // What holds in the reader's own chats; a rule that holds for everybody is an admin's to remove.
    rules: "member",
    remove: "member",
    add: "terminal",
  },
  // The household's settings, with the reads a chat page needs: none answers with a secret.
  models: {
    list: "member",
    show: "member",
    roles: "member",
    chat: "member",
    "set-chat": "admin",
    add: "admin",
    remove: "admin",
    rebind: "admin",
    "set-role": "admin",
    "clear-role": "admin",
    "set-default": "admin",
    "clear-default": "admin",
    test: "admin",
    probe: "admin",
    bench: "admin",
    discover: "admin",
    video: "admin",
    "video-status": "admin",
    "voice-status": "admin",
    "voice-setup": "admin",
    sync: "admin",
    lifecycle: "admin",
    replace: "admin",
  },
  agents: {
    "": "member",
    list: "member",
    show: "member",
    tree: "member",
    add: "admin",
    update: "admin",
    enable: "admin",
    disable: "admin",
    remove: "admin",
  },
  projects: {
    list: "member",
    show: "member",
    add: "admin",
    remove: "admin",
    enable: "admin",
    disable: "admin",
  },
  skills: {
    list: "member",
    show: "member",
    body: "member",
    // The tool calls of the chat a skill was learned from, whoever's it is.
    trace: "admin",
    import: "admin",
    edit: "admin",
    approve: "admin",
    reject: "admin",
    activate: "admin",
    disable: "admin",
    rollback: "admin",
  },
  "system-prompt": {
    preview: "member",
    get: "admin",
    set: "admin",
    reset: "admin",
  },
  "workspace-settings": {
    get: "member",
    set: "admin",
    unset: "admin",
  },
  plugins: {
    // The contributions a page draws.
    ui: "member",
    list: "admin",
    show: "admin",
    install: "admin",
    approve: "admin",
    reject: "admin",
    enable: "admin",
    disable: "admin",
    config: "admin",
    remove: "admin",
    audit: "admin",
  },
  channels: {
    // The names a chat's origin is shown by.
    catalog: "member",
    list: "member",
    save: "admin",
    delete: "admin",
    "forget-sender": "admin",
    grants: "admin",
    "remove-preview": "admin",
    test: "admin",
    probe: "admin",
    ingress: "admin",
    people: "admin",
    allow: "admin",
    revoke: "admin",
    pair: "admin",
    pairing: "admin",
    "confirm-pair": "admin",
    "cancel-pair": "admin",
    "oauth-client": "admin",
    "share-client": "admin",
    "oauth-client-clear": "admin",
    "oauth-start": "admin",
    "oauth-status": "admin",
    "oauth-finish": "admin",
    "oauth-cancel": "admin",
    "oauth-disconnect": "admin",
    "oauth-callback": "admin",
    rooms: "admin",
  },
  apps: {
    list: "member",
    catalog: "member",
    // The two ways to put away a card asking to connect an app in one's own chat.
    "connect-cancel": "member",
    "decline-connect": "member",
    show: "admin",
    preview: "admin",
    add: "admin",
    discard: "admin",
    configure: "admin",
    connect: "admin",
    "connect-status": "admin",
    "connect-finish": "admin",
    test: "admin",
    permission: "admin",
    activity: "admin",
    sharing: "admin",
    disconnect: "admin",
    remove: "admin",
    mailbox: "admin",
    receive: "admin",
    calendar: "admin",
    sites: "admin",
  },
  credentials: "admin",
  mcp: "admin",
  search: "admin",
  ideas: "admin",
  onboarding: "admin",
  // Everybody's data at once: from the host, never from a page someone signed in on.
  "reset-instance": "terminal",
  // How the household reaches Tavi: an admin's to see and to close, and Tailscale's part to open. What `on` sets, the
  // main admin's first password among it, is the host's.
  hub: { status: "admin", tailscale: "admin", off: "admin", on: "terminal" },
  // The home's own small devices. Which of them may approve on its own screen, and which is on a port of the host's, is
  // said at the host.
  hardware: {
    list: "admin",
    show: "admin",
    // Of their own and the household's, which the answer tells apart.
    facts: "member",
    add: "admin",
    // A member's of their own alone, like its purpose.
    rename: "member",
    purpose: "member",
    fresh: "admin",
    area: "admin",
    about: "admin",
    belongs: "admin",
    speech: "admin",
    shows: "admin",
    pages: "admin",
    page: "admin",
    "remove-page": "admin",
    away: "admin",
    faults: "admin",
    "give-reminders": "admin",
    button: "admin",
    permit: "admin",
    rules: "admin",
    "add-rule": "admin",
    "remove-rule": "admin",
    settings: "admin",
    set: "admin",
    home: "admin",
    watches: "admin",
    place: "admin",
    room: "admin",
    remember: "admin",
    // Boards only: whoever signs in proves it is them, and which addresses it listens at stays the terminal's to say.
    door: "admin",
    screen: "admin",
    comfortable: "admin",
    measure: "admin",
    correct: "admin",
    approve: "admin",
    pair: "admin",
    ports: "admin",
    listen: "admin",
    forget: "admin",
    remove: "admin",
    ticket: "admin",
    nearby: "admin",
    server: "admin",
    asking: "admin",
    "turn-away": "admin",
    numbers: "admin",
    join: "admin",
    units: "admin",
    accept: "admin",
    decline: "admin",
    approvals: "terminal",
    plug: "terminal",
  },
  things: {
    // A member reads and switches what is everybody's, and nothing that somebody is asked about.
    ...{ list: "member", set: "member", undo: "member" },
    ...{ power: "admin", change: "admin", room: "admin", find: "admin", add: "admin", adding: "admin" },
    ...{
      stop: "admin",
      blink: "admin",
      remove: "admin",
      server: "admin",
      checks: "admin",
      replace: "admin",
      "forget-wifi": "admin",
      "room-names": "admin",
    },
    ...{ "change-all": "admin", systems: "admin", connect: "admin", connecting: "admin", disconnect: "admin", broker: "admin" },
  },
  // What a member has of it is what is theirs and everybody's, as of the things and the devices themselves.
  // What each tells and does is held by the request that it asks of: a member reads and sets what `things` and `hardware` let them.
  catalogue: { look: "member", read: "member", day: "member", do: "member" },
};

/**
 * The level a page's request needs, or nothing when no row names it: such a request is refused, whoever sends it.
 * The payload need not be parsed yet.
 */
export function pageAccessLevel(command: string, payload: unknown): AccessLevel | undefined {
  if (!Object.hasOwn(PAGE_ACCESS_LEVELS, command)) return undefined;
  const row: AccessLevel | Readonly<Record<string, AccessLevel>> = PAGE_ACCESS_LEVELS[command as UiBridgeCommand];
  if (typeof row === "string") return row;
  const action = typeof payload === "object" && payload !== null ? ((payload as { readonly action?: unknown }).action ?? "") : "";
  return typeof action === "string" && Object.hasOwn(row, action) ? row[action] : undefined;
}

/**
 * What somebody a chat is shared with may ask of it, by command and action: read it, and talk in it. Everything else
 * that names the chat, or something in it, is its own person's alone: a new action stays theirs until it has a row here.
 */
const SHARED_CHAT_ACTIONS: {
  readonly [C in UiBridgeCommand]?: readonly ActionOf<IpcParsedPayload<C>>[];
} = {
  reply: [""],
  subscribe: [""],
  abort: [""],
  tasks: ["", "prompts", "transcript", "notices", "label", "members", "leave"],
  approvals: ["list", "show", "history", "needs"],
  artifacts: ["", "read"],
  "chat-context": ["get", "export"],
  folder: ["show", "files", "read"],
  agents: ["", "list", "tree"],
  models: ["chat"],
  "browser-live": ["watch"],
};

/**
 * What only whoever's turn it is answers in a chat that is shared: they asked, so they decide. Nobody else there does,
 * its own person included, who can still stop the turn.
 */
const TURN_ACTIONS: typeof SHARED_CHAT_ACTIONS = {
  approve: [""],
  approvals: ["approve", "reject", "answer"],
  review: [""],
  tasks: ["stop-handoff"],
};

const names = (table: typeof SHARED_CHAT_ACTIONS, command: string, payload: unknown): boolean => {
  if (!Object.hasOwn(table, command)) return false;
  const action = typeof payload === "object" && payload !== null ? ((payload as { readonly action?: unknown }).action ?? "") : "";
  return (table[command as UiBridgeCommand] as readonly unknown[]).includes(action);
};

/** Whether somebody a chat is shared with may ask this of it; the payload need not be parsed yet. */
export const openInSharedChat = (command: string, payload: unknown): boolean => names(SHARED_CHAT_ACTIONS, command, payload);

/** Whether this answers what a turn waits for: in a chat that is shared, for whoever's turn it is alone. */
export const answersATurn = (command: string, payload: unknown): boolean => names(TURN_ACTIONS, command, payload);

/** Whether a person of `role` may do what needs `level`. A page never may what only the terminal does. */
export function mayAsk(role: PersonRole, level: AccessLevel | undefined): boolean {
  return level === "member" || (level === "admin" && role === "admin");
}

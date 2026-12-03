import type { ChannelDescriptor } from "@tavi/contracts";
import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";

const EMAIL_PATTERN = "[^\\s<>@]+@[^\\s<>@]+\\.[^\\s<>@]+";

/** A Gmail label name as the search query takes it: no quote or backslash, which would end it. */
export const LABEL_PATTERN = '[^\\s"\\\\][^"\\\\\\r\\n]{0,99}';

/** The scopes the calendar asks for: its list, free or busy, and events. Never the whole `calendar` (sharing, settings). */
export const GOOGLE_CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
  "https://www.googleapis.com/auth/calendar.events",
] as const;

/**
 * What Gmail is to core: an email channel that
 * signs in with Google (an OAuth app of the operator's own), takes in only
 * labelled mail, and whose senders are authenticated per message. Its words a
 * person reads are `t`'s (English by default), for the workspace's language.
 */
export function gmailChannelDescriptor(t: CoreT = coreEnglish): ChannelDescriptor {
  return {
    providerId: "gmail",
    label: "Gmail",
    kind: "email",
    icon: { name: "mail" },
    description: t("plugins.gmail.description"),
    settings: [
      {
        key: "label",
        label: t("plugins.gmail.label.label"),
        type: "string",
        default: "tavi",
        pattern: LABEL_PATTERN,
        help: t("plugins.gmail.label.help"),
      },
      {
        key: "receive",
        label: t("plugins.gmail.receive.label"),
        type: "boolean",
        default: true,
        help: t("plugins.gmail.receive.help"),
      },
    ],
    // Where its calls go besides its token host: the mailbox and the channel, the calendar, and who signed in.
    hosts: ["gmail.googleapis.com", "www.googleapis.com", "openidconnect.googleapis.com"],
    auth: {
      kind: "oauth2",
      oauth: {
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        revokeUrl: "https://oauth2.googleapis.com/revoke",
        // Who signed in, and nothing more, until something that needs more is on. Google answers with the email
        // scope's full name, so it is asked for by that name: a short `email` would read as never granted.
        scopes: ["openid", "https://www.googleapis.com/auth/userinfo.email"],
        optInScopes: {
          // Taking mail in, or its mailbox's tools: read and label the mail, and send as you; nothing broader.
          mail: ["https://www.googleapis.com/auth/gmail.modify"],
          // Its calendar's tools: its list, free or busy, and events.
          calendar: [...GOOGLE_CALENDAR_SCOPES],
        },
        pkce: true,
        // Without these Google issues no refresh token.
        extraAuthorizeParams: { access_type: "offline", prompt: "consent" },
        client: { source: "operator" },
        redirect: "loopback-any-port",
        tokenAuthMethod: "client_secret_post",
        accountIdentity: { userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo", field: "email" },
        // Google's device flow allows none of its mail or calendar scopes.
        disallowsDeviceFlow: true,
        // Google revokes a grant for every client of its Cloud project; its ids lead with the project number.
        clientProjectPattern: "^(\\d+)-[^.]+\\.apps\\.googleusercontent\\.com$",
      },
    },
    sender: {
      label: t("plugins.gmail.address"),
      placeholder: "person@example.com",
      pattern: EMAIL_PATTERN,
      normalize: "lowercase",
      authentication: "per-message",
    },
    target: { label: t("plugins.gmail.address"), placeholder: "person@example.com", pattern: EMAIL_PATTERN, normalize: "lowercase" },
    // Google's limits are per user per day; this keeps one connection well inside them.
    sendRate: { perMinute: 60, perTargetPerMinute: 20 },
    // In Connected apps: its client is the one Google's apps share, and its
    // accounts are mailboxes the agent may use, each by its own opt-in.
    app: {
      name: "Google",
      summary: t("plugins.gmail.app.summary"),
      category: "email",
      publisher: "Google",
      provider: "google",
      dataClass: "personal",
      scopes: [
        {
          scope: "https://www.googleapis.com/auth/userinfo.email",
          says: t("plugins.gmail.scope.email"),
          access: "read",
          optional: false,
        },
        {
          scope: "https://www.googleapis.com/auth/gmail.modify",
          says: t("plugins.gmail.scope.mail"),
          access: "send",
          optional: true,
        },
        {
          scope: "https://www.googleapis.com/auth/calendar.events",
          says: t("plugins.gmail.scope.calendar"),
          access: "change",
          optional: true,
        },
      ],
      mailbox: true,
      calendar: true,
    },
    setupHelp: t("plugins.gmail.setupHelp"),
  };
}

export const GMAIL_CHANNEL_DESCRIPTOR: ChannelDescriptor = gmailChannelDescriptor();

/** This channel's descriptor and its words in a language, under the names every built-in channel's share: the owner's catalog reads them so. */
export { GMAIL_CHANNEL_DESCRIPTOR as descriptor, gmailChannelDescriptor as descriptorIn };

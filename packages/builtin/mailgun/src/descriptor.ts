import type { ChannelDescriptor } from "@tavi/contracts";
import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";

/** The largest inbound POST taken: a real email's text parts, headers and attachments, with room to spare. */
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

const EMAIL_PATTERN = "[^\\s<>@]+@[^\\s<>@]+\\.[^\\s<>@]+";

/**
 * What Mailgun email is to core: an email
 * channel whose senders are authenticated per message (SPF/DKIM),
 * configured with a sending domain and two keys, receiving through one
 * webhook route. Its words a person reads are `t`'s (English by default), for
 * the workspace's language.
 */
export function mailgunChannelDescriptor(t: CoreT = coreEnglish): ChannelDescriptor {
  return {
    app: {
      name: t("plugins.mailgun.app.name"),
      summary: t("plugins.mailgun.app.summary"),
      category: "email",
      publisher: "Mailgun",
      scopes: [],
    },
    providerId: "mailgun",
    label: t("plugins.mailgun.label"),
    kind: "email",
    icon: { name: "mail" },
    description: t("plugins.mailgun.description"),
    settings: [
      {
        key: "domain",
        label: t("plugins.mailgun.domain.label"),
        type: "string",
        required: true,
        pattern: "(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?",
      },
      { key: "from", label: t("plugins.mailgun.from.label"), type: "string", help: t("plugins.mailgun.from.help") },
      {
        key: "region",
        label: t("plugins.mailgun.region.label"),
        type: "choice",
        choices: ["us", "eu"],
        default: "us",
        help: t("plugins.mailgun.region.help"),
      },
    ],
    hosts: ["api.mailgun.net", "api.eu.mailgun.net"],
    auth: {
      kind: "secrets",
      fields: [
        { key: "apiKey", label: t("plugins.mailgun.apiKey.label"), help: t("plugins.mailgun.apiKey.help") },
        {
          key: "webhookSigningKey",
          label: t("plugins.mailgun.signingKey.label"),
          help: t("plugins.mailgun.signingKey.help"),
        },
      ],
    },
    sender: {
      label: t("plugins.mailgun.address"),
      placeholder: "person@example.com",
      pattern: EMAIL_PATTERN,
      normalize: "lowercase",
      authentication: "per-message",
    },
    target: { label: t("plugins.mailgun.address"), placeholder: "person@example.com", pattern: EMAIL_PATTERN, normalize: "lowercase" },
    // Mailgun's inbound route posts the whole message, attachments included.
    ingress: [{ name: "inbound", methods: ["POST"], scope: "connection", maxBodyBytes: DEFAULT_MAX_BODY_BYTES }],
    // An email's attached files arrive in the inbound request, so its body cap is theirs too: a video and its mail share it.
    media: { inboundMaxBytes: DEFAULT_MAX_BODY_BYTES, mimeTypes: ["image/*", "application/pdf", "text/plain", "audio/*", "video/*"] },
    // A connection sends from its `from` setting, or tavi@<domain>.
    account: { setting: "from", fallback: "tavi@{domain}" },
    setupHelp: t("plugins.mailgun.setupHelp"),
  };
}

export const MAILGUN_CHANNEL_DESCRIPTOR: ChannelDescriptor = mailgunChannelDescriptor();

/** This channel's descriptor and its words in a language, under the names every built-in channel's share: the owner's catalog reads them so. */
export { MAILGUN_CHANNEL_DESCRIPTOR as descriptor, mailgunChannelDescriptor as descriptorIn };

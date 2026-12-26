import { useT } from "../../lib/i18n.js";

/** The dot by Settings and by its Hardware while a device asks to be added: seen, and never a push, a sound or a chat's message. */
export function AskingDot({ count }: { readonly count: number }) {
  const t = useT();
  return count === 0 ? null : <span className="unread-dot" role="img" aria-label={t("settings.hardware.asks.count", { count })} />;
}

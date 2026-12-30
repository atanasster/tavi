import { useT } from "../../lib/i18n.js";
import { Command } from "../../ui/Command.js";
import { isByName, isHomeNumber, surestFirst } from "./link-addresses.js";

/**
 * Addresses that lead to the same place, the surest first. Where one is a number and another a name, each says what it is
 * good for: a name is easier to type, and some phones and routers cannot find it.
 */
export function AddressList({ urls, closed }: { readonly urls: readonly string[]; readonly closed?: (url: string) => boolean }) {
  const t = useT();
  const sorted = surestFirst(urls);
  const opening = sorted.filter((url) => closed?.(url) !== true);
  // Said once, of the first that opens: a computer on two networks has a number on each.
  const number = opening.find(isHomeNumber);
  const isBoth = number !== undefined && opening.some(isByName);
  return (
    <ul className="address-list list-reset">
      {sorted.map((url) => (
        <li key={url}>
          <Command>{url}</Command>
          {closed?.(url) === true ? (
            <span className="meta-sm">{t("settings.access.closed")}</span>
          ) : isByName(url) ? (
            <span className="meta-sm">{t(isBoth ? "addresses.byName" : "addresses.byNameOnly")}</span>
          ) : isBoth && url === number ? (
            <span className="meta-sm">{t("addresses.byNumber")}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

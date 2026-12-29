import { useT } from "../../lib/i18n.js";
import { Avatar } from "../../ui/Avatar.js";
import { Menu } from "../../ui/Menu.js";

/** The top bar's account button: who the page is signed in as, and what they do about it. */
export function AccountMenu({
  name,
  onAccount,
  onAddDevice,
  onSignOut,
}: {
  readonly name: string;
  readonly onAccount: () => void;
  readonly onAddDevice: () => void;
  readonly onSignOut: () => void;
}) {
  const t = useT();
  return (
    <Menu
      label={t("shell.account.menu", { name })}
      className="account-button"
      items={[
        { label: t("shell.account.account"), onSelect: onAccount },
        { label: t("shell.addDevice.title"), onSelect: onAddDevice },
        { label: t("shell.account.signOut"), onSelect: onSignOut },
      ]}
    >
      <Avatar name={name} />
      <span className="account-name">{name}</span>
    </Menu>
  );
}

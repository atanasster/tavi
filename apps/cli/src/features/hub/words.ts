import { PersonNameSchema, type HubStatus } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";

import type { Prompter } from "../onboard/prompter.js";
import { typedPassword } from "../people/ask-password.js";

/** What `tavi hub` and setup both ask and say of the hub. */

/** The main admin's name, unless it is `given`, and a first password for them. */
export async function askAccount(
  prompter: Prompter,
  t: CoreT,
  known: string,
  given?: string,
): Promise<{ readonly name: string; readonly password: string }> {
  prompter.say(t("cli.hub.asks"));
  const name =
    given ??
    (await prompter.text({
      label: t("cli.hub.yourName"),
      default: known,
      check: (value) => (PersonNameSchema.safeParse(value).success ? undefined : t("cli.hub.badName")),
    }));
  return { name, password: await typedPassword(prompter, t, name) };
}

/** What the devices here answer as once the hub is on; nothing where there are none. */
export const devicesText = ({ devices = [] }: Pick<HubStatus, "devices">, t: CoreT): string | undefined =>
  devices.length === 0
    ? undefined
    : [
        t("cli.hub.devices"),
        ...devices.map(({ name, of }) => {
          const device = name ?? t("cli.hub.deviceOwn");
          return of === undefined ? t("cli.hub.deviceEveryone", { device }) : t("cli.hub.deviceOf", { device, name: of });
        }),
      ].join("\n");

/** Why none of the addresses answers, at an owner. */
export const unanswered = ({ followed, port }: HubStatus, t: CoreT): string =>
  followed ? t("cli.hub.notOpened", { port: String(port) }) : t("cli.hub.notServed");

/** `justTurned`: said to whoever turned it on or off a moment ago. `atOwner`: a running owner answered. */
export function statusText(status: HubStatus, t: CoreT, { justTurned, atOwner }: { justTurned: boolean; atOwner: boolean }): string {
  if (status.mode === "solo") {
    if (!justTurned) return t("cli.hub.off");
    // No owner told a `tavi ui` that is still running: it closes them once it has missed the owner for a while.
    return atOwner ? t("cli.hub.turnedOff") : `${t("cli.hub.turnedOff")}\n${t("cli.hub.closesSoon")}`;
  }
  if (status.urls.length === 0) return `${t("cli.hub.on", { name: status.admin.name })}\n${t("cli.hub.noAddress")}`;
  const lines = [
    t("cli.hub.on", { name: status.admin.name }),
    ...status.urls.map((url) => (status.open.includes(url) || status.open.length === 0 ? `  ${url}` : `  ${t("cli.hub.closed", { url })}`)),
  ];
  if (status.open.length === 0) lines.push(atOwner ? unanswered(status, t) : t("cli.hub.notRunning"));
  if (status.tailscale !== undefined) lines.push(t("cli.hub.tailscale", { url: status.tailscale }));
  if (justTurned && status.urls.some((url) => url.startsWith("http://"))) lines.push(t("cli.hub.plainHttp"));
  return lines.join("\n");
}

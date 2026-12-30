import { expect } from "vitest";

import { homeName, HOST_ADDRESSES } from "../../../apps/cli/src/features/hub/addresses.js";
import { hidePersonal } from "../support/user.js";
import { walkGuide } from "../support/walk.js";

/** An address of a home network that is not this computer's: the invite shows it, and the walk opens nothing on the network. */
const AT_HOME = "192.168.1.20";
const PASSWORD = "a walk of the guide";
const PHONE = { width: 390, height: 780 };
let invite = "";

interface People {
  readonly people: readonly { readonly person: { readonly name: string; readonly role: string } }[];
}

walkGuide("get-started/add-a-person", {
  configured: true,
  steps: {
    "turn-it-on-for-your-household": async (walk) => {
      // Tavi names this computer on the network too: the picture shows a made-up one.
      hidePersonal((await homeName(HOST_ADDRESSES)) ?? "", "tavi.local");
      const screen = await walk.terminal({
        title: 'tavi hub on --home "Our home"',
        args: ["hub", "on", "--home", "Our home", "--listen", AT_HOME],
        tty: true,
        input: [
          { until: "Your name", wait: 30, text: "Alex\r" },
          { until: "New password", wait: 30, text: `${PASSWORD}\r` },
          { until: "Again", wait: 30, text: `${PASSWORD}\r` },
          { wait: 4 },
        ],
      });
      expect(screen.join("\n")).toContain(AT_HOME);
      expect(screen.join("\n")).not.toContain(PASSWORD);
    },
    "make-their-invite": async (walk) => {
      const page = await walk.open("/settings/people");
      await page.getByRole("button", { name: /^Invite…/ }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Their name").fill("Sam");
      await dialog.getByRole("button", { name: "Make the link", exact: true }).click();
      await dialog.getByText("Sam's invite is ready").waitFor();
      invite = (await dialog.locator("code.link-shown").textContent()) ?? "";
      await walk.shot(dialog);
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
    },
    "let-them-join": async (walk) => {
      expect(invite).toContain("#join=");
      const page = await walk.page();
      const wide = page.viewportSize();
      // Their phone would open the home address; here the same page answers at this computer's own.
      const link = new URL(`/${new URL(invite).hash}`, page.url()).href;
      await page.setViewportSize(PHONE);
      await page.goto("about:blank");
      await page.goto(link);
      await page.getByLabel("Choose a password").waitFor();
      await walk.shot();
      if (wide !== null) await page.setViewportSize(wide);

      // Joining signs in whoever does it, so it happens in a browser of Sam's own.
      const context = await page.context().browser()?.newContext({ viewport: PHONE, isMobile: true, hasTouch: true, locale: "en-GB" });
      if (context === undefined) throw new Error("no browser");
      const phone = await context.newPage();
      await phone.goto(link);
      await phone.getByLabel("Choose a password").fill(PASSWORD);
      await phone.getByRole("button", { name: "Join", exact: true }).click();
      await phone.getByRole("button", { name: "Join", exact: true }).waitFor({ state: "detached" });
      await context.close();
    },
    "see-who-is-at-home": async (walk) => {
      const page = await walk.open("/settings/people");
      await page.getByText("Sam", { exact: true }).first().waitFor();
      await walk.shot();
      const { people } = walk.taviJson<People>("people", "list");
      expect(people.map(({ person }) => [person.name, person.role])).toEqual([
        ["Alex", "admin"],
        ["Sam", "member"],
      ]);
    },
  },
});

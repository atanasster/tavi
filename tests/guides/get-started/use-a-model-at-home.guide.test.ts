import type { AddressInfo } from "node:net";
import { createServer, request, type Server } from "node:http";

import { afterAll, expect } from "vitest";

import { MODEL } from "../../../scripts/docs/session.mjs";
import { checklistState } from "../support/steps.js";
import { hidePersonal } from "../support/user.js";
import { walkGuide } from "../support/walk.js";

/** Where the pictures say the other computer is: an address of anyone's home, with Ollama's port. */
const SHOWN = "192.168.1.20:11434";
const liveUrl = process.env["TAVI_GUIDE_BASE_URL"] || undefined;

let front: Server | undefined;
afterAll(() => front?.close());

/** The server at `TAVI_GUIDE_BASE_URL` with the walk's own model alone, so that no other of its models is loaded or shown. */
async function serverWithOneModel(url: string): Promise<string> {
  const { hostname, port, origin } = new URL(url);
  front = createServer((asked, answer) => {
    if (asked.url?.endsWith("/models") === true) {
      void fetch(`${origin}/v1/models`)
        .then(async (listed) => (await listed.json()) as { data: { id: string }[] })
        .then(({ data }) => answer.end(JSON.stringify({ object: "list", data: data.filter(({ id }) => id === MODEL.main) })))
        .catch(() => answer.writeHead(502).end());
      return;
    }
    const passed = request({
      hostname,
      port,
      path: asked.url,
      method: asked.method,
      headers: { ...asked.headers, host: `${hostname}:${port}` },
    });
    passed.on("response", (from) => from.pipe(answer.writeHead(from.statusCode ?? 502, from.headers)));
    passed.on("error", () => answer.destroy());
    answer.on("close", () => passed.destroy());
    asked.pipe(passed);
  });
  await new Promise<void>((listening) => front?.listen(0, "127.0.0.1", listening));
  return `127.0.0.1:${String((front.address() as AddressInfo).port)}`;
}

walkGuide("get-started/use-a-model-at-home", {
  configured: false,
  timeoutMs: 900_000,
  steps: {
    "choose-a-model-at-home": async (walk) => {
      if (liveUrl === undefined) walk.needsUser("a model server at TAVI_GUIDE_BASE_URL");
      const page = await walk.open("/");
      await page.getByRole("button", { name: /^Just me/ }).click();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.waitForURL(/\/welcome\/model$/);
      const tile = page.getByRole("button", { name: /^A model on another computer at home/ });
      await tile.waitFor();
      await walk.shot();
      await tile.click();
    },
    "say-where-it-is": async (walk) => {
      const page = await walk.page();
      if (liveUrl === undefined) throw new Error("set TAVI_GUIDE_BASE_URL to the model server");
      const address = await serverWithOneModel(liveUrl);
      walk.unwalked("Look for it: a walk asks nothing of the network it runs in");
      await page.getByLabel("The other computer's name or address").fill(SHOWN);
      await walk.shot();
      hidePersonal(address, SHOWN);
      hidePersonal(address.replace(":", "-"), "home");
      await page.getByLabel("The other computer's name or address").fill(address);
      await page.getByRole("button", { name: "Connect", exact: true }).click();
    },
    "verify-the-model": async (walk) => {
      const page = await walk.page();
      await page.getByLabel("Main model").waitFor();
      await walk.shot();
      await page.getByRole("button", { name: "Verify", exact: true }).click();
      await page.getByText("Inference ready").first().waitFor({ timeout: 300_000 });
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.waitForURL(/\/welcome\/ideas$/);
      expect(checklistState(walk.tavi, "model")).toBe("done");
    },
    "ask-your-first-question": async (walk) => {
      const page = await walk.page();
      await page.getByRole("textbox", { name: "Your first question" }).fill("In two sentences: what can you do for a family at home?");
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await page.getByRole("region", { name: "Who and what joins next" }).waitFor({ timeout: 300_000 });
      await walk.shot(undefined, { mask: [page.locator("main .markdown").last()] });
    },
  },
});

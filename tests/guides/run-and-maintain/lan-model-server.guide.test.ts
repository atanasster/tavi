import { expect } from "vitest";

import { MODEL } from "../../../scripts/docs/session.mjs";
import { startModelServer } from "../support/maintain.js";
import { dismissChecklist, modelTextMatcher, send } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

/**
 * Walks connecting Tavi via the Web UI to a LAN/Tailscale model server (`ser8`).
 * When `TAVI_GUIDE_BASE_URL` is set (e.g. `http://ser8:9931/v1`), connects directly
 * to the live server; otherwise starts a local stand-in OpenAI-compatible server.
 */
const liveUrl = process.env["TAVI_GUIDE_BASE_URL"];
const liveModel = process.env["TAVI_GUIDE_MODEL"] ?? "qwen4-35b";
const liveEmbed = process.env["TAVI_GUIDE_EMBED_MODEL"] ?? "qwen3-embed";

let endpointUrl = liveUrl ?? "";
const chatModel = liveModel;
const embedModel = liveEmbed;

walkGuide("run-and-maintain/lan-model-server", {
  configured: false,
  model: liveUrl !== undefined && liveUrl !== "",
  timeoutMs: 600_000,
  steps: {
    "open-the-custom-connection-form": async (walk) => {
      if (liveUrl === undefined || liveUrl === "") {
        const server = await startModelServer({ port: 0, models: [chatModel, embedModel] });
        endpointUrl = server.baseUrl;
      } else {
        endpointUrl = liveUrl;
      }
      const page = await walk.open("/settings/models");
      await page
        .getByRole("button", { name: /Add connection|Add a connection|Add/ })
        .first()
        .click();
      await page.getByRole("button", { name: /Custom/ }).waitFor();
      await walk.shot();
    },
    "enter-your-server-address-as-local-only": async (walk) => {
      const page = await walk.page();
      await page.getByRole("button", { name: /Custom/ }).click();
      const requiresKey = page.getByLabel("Server requires a key");
      if (await requiresKey.isChecked()) await requiresKey.uncheck();
      const localOnly = page.getByLabel("Local only: chats on this server never go to a cloud model");
      if (!(await localOnly.isChecked())) await localOnly.check();
      await page.getByLabel("Model address").fill(endpointUrl);
      await page.getByLabel("Connection label").fill("SER8");
      await page.getByLabel("Connection name").fill("ser8");
      await page.getByLabel("Seconds to wait for an answer to begin").fill("600");
      await walk.shot();
      await page.getByRole("button", { name: "Connect and discover models" }).click();
      await page.getByText("SER8").first().waitFor({ timeout: 30_000 });
    },
    "pick-your-chat-model-and-bind-local-embeddings": async (walk) => {
      // Pin default + all four chat roles to chatModel so single-model servers never swap mid-turn,
      // and bind embedding to the persistent local embedding model.
      walk.tavi("models", "set-default", "--connection", "ser8", "--model", chatModel);
      for (const role of ["main", "extraction", "compaction", "fast"]) {
        walk.tavi("models", "set-role", role, "--connection", "ser8", "--model", chatModel);
      }
      walk.tavi("models", "set-role", "embedding", "--connection", "ser8", "--model", embedModel);
      walk.tavi("config", "set", "tools.profile", "compact");
      const page = await walk.open("/settings/models");
      await page.getByText(modelTextMatcher(chatModel)).first().waitFor({ timeout: 15_000 });
      await page.getByText(modelTextMatcher(embedModel)).first().waitFor({ timeout: 15_000 });
      await walk.shot();
    },
    "verify-in-a-chat": async (walk) => {
      const page = await walk.open("/");
      await dismissChecklist(page);
      if (MODEL.localOnly || (liveUrl !== undefined && liveUrl !== "")) {
        await send(page, "Say hello in five words.");
      } else {
        await page.locator(".composer-box textarea").fill("Say hello in five words.");
        await page.locator(".composer-box textarea").press("Enter");
        await page
          .getByRole("button", { name: /^Copy response/ })
          .first()
          .waitFor({ timeout: 30_000 });
      }
      expect((await page.locator("main .markdown").last().textContent()) ?? "").toMatch(/\S+/);
      await walk.shot(undefined, { mask: [page.locator("main .markdown")] });
    },
  },
});

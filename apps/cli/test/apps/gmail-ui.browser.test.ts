import { TaviError } from "@tavi/contracts";
import { launchChromium } from "@tavi/plugin-browser/chromium";
import { createFixtureModel, type ScriptedTurn } from "@tavi/test-support/fakes";
import { createIpcClient, readDiscovery, readToken } from "@tavi/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { temporaryDirectories, fakeFetch } from "@tavi/test-support";

import { builtCanvasDirectory } from "../../src/canvas-directory.js";
import type { CliIo } from "../../src/cli/io.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { startUiBridge, type UiBridge } from "../../src/server/ui-bridge.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/**
 * Gmail end to end through the UI: in
 * Chromium, the operator picks Google in the catalog, enters their OAuth
 * app, allows a person and signs in — Google's sign-in page stood in for by
 * the browser, its token and Gmail API by fakes the owner calls. The labelled mail then starts a turn; the agent, told of the channel
 * in its prompt, replies in the thread and sends with `send_to`.
 *
 * Without Chromium, or without a built canvas, the test skips.
 */

const quietIo: CliIo = { stdout: () => undefined, stderr: () => undefined, isTty: false };
type Chromium = Awaited<ReturnType<typeof launchChromium>>;

const ACCOUNT = "me@example.com";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const AUTHENTICATED =
  "mx.google.com; dkim=pass header.i=@example.com; spf=pass smtp.mailfrom=ana@example.com; dmarc=pass header.from=example.com";

let chromium: Chromium | undefined;
const directories = temporaryDirectories();
let directory = "";
let handle: ServeHandle | undefined;
let bridge: UiBridge | undefined;
let skip: string | undefined;

/** The agent's script, filled in once the connection it names exists. */
const turns: ScriptedTurn[] = [{ text: "(not yet)" }];
const model = createFixtureModel({ turns });

/** Google's token endpoint, as the owner exchanges a code with it. */
const token = { exchanges: 0, clientId: "" };
const oauthFetch = fakeFetch(async (url, init) => {
  if (url === "https://oauth2.googleapis.com/token") {
    const body = new URLSearchParams(String(init?.body));
    token.exchanges += 1;
    token.clientId = body.get("client_id") ?? "";
    if (
      body.get("grant_type") !== "authorization_code" ||
      body.get("code") !== "google-code" ||
      (body.get("code_verifier") ?? "").length < 43
    )
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({
      access_token: "ya29.access",
      refresh_token: "1//refresh",
      expires_in: 3600,
      // Google names each scope granted in full, as its token response does.
      scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.modify",
      token_type: "Bearer",
    });
  }
  // Who signed in, from Google's userinfo, as the sign-in names its account.
  if (url === "https://openidconnect.googleapis.com/v1/userinfo")
    return init?.headers !== undefined && JSON.stringify(init.headers).includes("ya29.access")
      ? Response.json({ email: ACCOUNT })
      : new Response("{}", { status: 401 });
  return new Response("{}", { status: 404 });
});

/** The Gmail API: one labelled message from Ana, listed until it is marked processed. */
const gmail = { modified: [] as string[], sent: [] as { raw: string; threadId?: string }[] };
const inbound = {
  id: "m1",
  threadId: "thread-1",
  internalDate: String(Date.now()),
  snippet: "ping",
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: "Ana <ana@example.com>" },
      { name: "Subject", value: "Plans" },
      { name: "Message-ID", value: "<m1@mail>" },
      { name: "Authentication-Results", value: AUTHENTICATED },
    ],
    body: { data: Buffer.from("ping").toString("base64url") },
  },
};
const gmailFetch = fakeFetch(async (url, init) => {
  const path = url.replace(API, "");
  if (!JSON.stringify(init?.headers ?? {}).includes("ya29.access")) return new Response("{}", { status: 401 });
  if (path === "/profile") return Response.json({ emailAddress: ACCOUNT });
  if (path === "/labels" && init?.method !== "POST") return Response.json({ labels: [{ id: "L-tavi", name: "tavi" }] });
  if (path === "/labels") return Response.json({ id: "L-processed", name: "tavi-processed" });
  if (path.startsWith("/messages?")) return Response.json({ messages: gmail.modified.includes("m1") ? [] : [{ id: "m1" }] });
  if (path === "/messages/m1?format=full") return Response.json(inbound);
  if (path === "/messages/m1/modify") {
    gmail.modified.push("m1");
    return Response.json({});
  }
  if (path === "/messages/send") {
    gmail.sent.push(JSON.parse(String(init?.body)) as { raw: string; threadId?: string });
    return Response.json({ id: `sent-${gmail.sent.length}`, threadId: "thread-1" });
  }
  return new Response("{}", { status: 404 });
});

beforeAll(async () => {
  const canvas = builtCanvasDirectory();
  if (canvas === undefined) {
    skip = "the canvas is not built";
    return;
  }
  try {
    chromium = await launchChromium({ headless: true });
  } catch (error) {
    if (error instanceof TaviError && error.code === "CAPABILITY_MISSING") {
      skip = error.message;
      return;
    }
    throw error;
  }
  directory = directories.create("tavi-gmail-ui-");
  handle = await serve(
    fixtureServeOptions(directory, {
      defaultConnectionId: "running-conn",
      defaultModel: "running-model",
      openSavedChannels: true,
      approvalRequiredFor: [],
      messagingAllowedDestinations: ["*:bo@example.com"],
    }),
    {
      dataDirectory: directory,
      drainDeadlineMs: 5_000,
      modelTarget: { source: "default", connectionId: "running-conn", model: "running-model", workspaceId: "default" },
    },
    quietIo,
    { modelOverride: model, channelFetch: { gmail: gmailFetch }, oauthFetchOverride: oauthFetch },
  );
  bridge = await startUiBridge({ dataDirectory: directory, staticDirectory: canvas });
}, 120_000);

afterAll(async () => {
  await chromium?.close();
  await bridge?.close();
  await handle?.shutdown("test");
  directories.cleanup();
});

/** The connection's id, as the owner lists it. */
async function connectionIdOf(): Promise<string> {
  const discovery = readDiscovery(directory);
  const secret = readToken(directory);
  if (discovery === undefined || secret === undefined) throw new Error("no owner");
  const client = await createIpcClient({ endpoint: discovery.endpoint, sessionId: discovery.sessionId, token: secret });
  try {
    const answer = await client.request("channels", { action: "list", workspaceId: "default" }, "gmail-ui-list");
    return (
      (answer.result as { connections: { connectionId: string; providerId: string }[] }).connections.find(
        (connection) => connection.providerId === "gmail",
      )?.connectionId ?? ""
    );
  } finally {
    client.close();
  }
}

describe("Gmail through the UI", () => {
  it("is added, allows a person, connects with Google, and its mail starts a turn the agent replies to and sends from", async (ctx) => {
    if (skip !== undefined || chromium === undefined || bridge === undefined) return ctx.skip();
    const context = await chromium.newContext();
    // Google's sign-in page: the person consents, and Google redirects back with a code for the flow's state.
    const authorized: URL[] = [];
    await context.route("https://accounts.google.com/**", async (route) => {
      const asked = new URL(route.request().url());
      authorized.push(asked);
      const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", "google-code");
      back.searchParams.set("state", asked.searchParams.get("state") ?? "");
      await route.fulfill({ status: 302, headers: { location: back.toString() } });
    });
    const page = await context.newPage();
    await page.goto(bridge.mintLink());
    await page.waitForSelector(".canvas", { timeout: 20_000 });

    // Picked from the catalog; its account is made once the operator's OAuth app is given (the store is encrypted from
    // the directory's first open).
    await page.goto(`${bridge.origin}/settings/apps/discover`);
    await page.locator(".apps-catalog button", { hasText: "Google" }).first().click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "Next" }).click();
    await sheet.getByText("More: paste the client id and secret instead").click();
    await sheet.getByLabel("Client id").fill("operator-client.apps.googleusercontent.com");
    await sheet.getByLabel(/^Client secret/u).fill("operator-secret");
    await sheet.getByRole("button", { name: "Save and next" }).click();
    const signIn = sheet.getByRole("button", { name: "Sign in to Google" });
    await signIn.waitFor({ timeout: 20_000 });
    const connectionId = await connectionIdOf();
    expect(connectionId).not.toBe("");

    // The agent's script, now that it can name the connection: reply in the thread, then send to Bo.
    turns.splice(
      0,
      turns.length,
      { toolCall: { id: "reply", name: "messaging.send", input: { content: "Sounds good" } } },
      {
        toolCall: {
          id: "note",
          name: "messaging.send_to",
          input: { kind: "text", connectionId, to: "bo@example.com", content: "Ana says the plans are on" },
        },
      },
      { text: "done" },
    );

    // Ana allowed in a tab beside the open sheet, before any mail of hers is read.
    const people = await context.newPage();
    await people.goto(bridge.mintLink());
    await people.waitForSelector(".canvas", { timeout: 20_000 });
    await people.goto(`${bridge.origin}/settings/people`);
    await people.getByRole("button", { name: /Pair with a code…/u }).click();
    const pairing = people.getByRole("dialog");
    await pairing.getByRole("combobox", { name: "Who is this?" }).click();
    await people.getByRole("option", { name: "Someone new" }).click();
    await pairing.getByRole("textbox", { name: "Their name" }).fill("Ana");
    await pairing.getByText("Details", { exact: true }).last().click();
    await pairing.getByRole("textbox", { name: "Email address" }).fill("ana@example.com");
    await pairing.getByRole("button", { name: "Allow without a code" }).click();
    await pairing.waitFor({ state: "detached", timeout: 20_000 });
    await people.close();

    const popup = context.waitForEvent("page");
    await signIn.click();
    await (await popup).waitForLoadState();
    await sheet.getByText(`Connected Google as ${ACCOUNT}.`).first().waitFor({ timeout: 20_000 });
    expect(authorized[0]?.searchParams.get("client_id")).toBe("operator-client.apps.googleusercontent.com");
    expect(authorized[0]?.searchParams.get("code_challenge_method")).toBe("S256");
    expect(token).toEqual({ exchanges: 1, clientId: "operator-client.apps.googleusercontent.com" });

    // Ana's labelled mail started a turn: the agent replied in the thread, then sent to Bo.
    await expect.poll(() => gmail.sent.length, { timeout: 30_000 }).toBe(2);
    // Marked only once the owner has recorded it, which its turn does not wait for.
    await expect.poll(() => gmail.modified, { timeout: 30_000 }).toEqual(["m1"]);
    const [reply, note] = gmail.sent.map((sent) => ({ threadId: sent.threadId, raw: Buffer.from(sent.raw, "base64url").toString("utf8") }));
    expect(reply?.threadId).toBe("thread-1");
    expect(reply?.raw).toContain(`From: ${ACCOUNT}\r\nTo: ana@example.com\r\nSubject: Re: Plans\r\nIn-Reply-To: <m1@mail>`);
    expect(note?.raw).toContain("To: bo@example.com\r\n");
    // It saw the channel, and the target it may send to, in its prompt.
    // The first call, before any tool call of its own could name them.
    const prompt = JSON.stringify(model.calls[0]);
    expect(prompt).toContain(connectionId);
    expect(prompt).toContain("bo@example.com");
    await context.close();
  }, 120_000);
});

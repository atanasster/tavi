// @vitest-environment jsdom
import type { LocalModelStatus, OnboardingConnectAnswer, OnboardingStatus } from "@tavi/contracts";
import axe from "axe-core";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Welcome } from "../../../src/features/welcome/Welcome.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { flush, settledBy, unmountAll } from "../../support/dom.js";
import { WELCOME_FLOW } from "../../support/onboarding.js";

/**
 * The model step's two ways to a model at home: one on this computer, from what fits it through Ollama's installer and
 * the download to the check, and one on another computer, found or by its address.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { settle, mount, click } = settledBy(() => flush(6));
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
});

const button = (page: HTMLElement, text: string): HTMLButtonElement | undefined =>
  [...page.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes(text)) as HTMLButtonElement | undefined;
/** The page a second later: it reads the owner's job again. */
async function second(): Promise<void> {
  await act(async () => void vi.advanceTimersByTime(1_000));
  await settle();
}

const STATUS: OnboardingStatus = {
  workspaceId: "default",
  providerId: "tavi.onboarding",
  steps: [{ kind: "model", state: "todo", detail: "No model is set up" }],
  complete: false,
  firstRun: true,
  open: ["model"],
};
const COMPUTER: LocalModelStatus["computer"] = { memoryGb: 16, freeDiskGb: 200, graphics: { kind: "shared", memoryGb: 16 } };
const OFFER = {
  model: "qwen3.5:9b",
  name: "Qwen 3.5 9B",
  licence: "Apache-2.0",
  downloadBytes: 7_600_000_000,
  context: 32_768,
  firstSeconds: 25,
  here: false,
};
const CONNECTION: OnboardingConnectAnswer = {
  connectionId: "ollama",
  models: ["qwen3.5:9b", "tavi-qwen3.5:9b-32k"],
  suggested: { main: "tavi-qwen3.5:9b-32k" },
};

function owner(answers: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  const all: Record<string, unknown> = {
    flow: WELCOME_FLOW,
    status: STATUS,
    detect: { env: [], local: [], existing: [] },
    reached: { recorded: true },
    ...answers,
  };
  const client: SettingsClient = {
    request: (async (_command: string, payload: Record<string, unknown>) => {
      sent.push(payload);
      const answer = all[String(payload["action"])];
      const value = typeof answer === "function" ? (answer as (payload: Record<string, unknown>) => unknown)(payload) : answer;
      if (value instanceof Error) return { ok: false, error: { code: "INVALID_INPUT", message: value.message } };
      return { ok: true, result: value ?? {} };
    }) as SettingsClient["request"],
  };
  return { client, sent, last: (action: string) => sent.findLast((payload) => payload["action"] === action) };
}
const open = async (client: SettingsClient): Promise<HTMLElement> =>
  await mount(<Welcome client={client} workspaceId="default" onStep={() => {}} onLeave={() => {}} onSettings={() => {}} />);

describe("a model on this computer", () => {
  it("installs Ollama after a yes, downloads the model that fits with its progress, and goes on to the check", async () => {
    let now: LocalModelStatus = {
      computer: COMPUTER,
      ollama: "missing",
      offer: OFFER,
      installer: { command: "curl -fsSL https://ollama.com/install.sh | sh", automatic: true, downloadBytes: 243_000_000 },
    };
    const { client, last } = owner({
      "local-status": () => now,
      "local-install": () => (now = { ...now, job: { state: "running", phase: "install" } }),
      "local-download": () =>
        (now = { ...now, job: { state: "running", phase: "download", received: 1_900_000_000, total: 7_600_000_000, secondsLeft: 300 } }),
      "local-stop": () => (now = { ...now, job: { state: "stopped", phase: "download", received: 1_900_000_000, total: 7_600_000_000 } }),
      verify: (payload: Record<string, unknown>) => ({
        results: [
          {
            role: "main",
            connectionId: "ollama",
            model: (payload["target"] as { model: string }).model,
            ok: true,
            wait: { firstSeconds: 6.4, everyToolSeconds: 9 },
          },
        ],
        status: STATUS,
      }),
      set: {},
    });
    const page = await open(client);
    await click(button(page, "A model on this computer"));
    expect(last("local-status")).toMatchObject({ look: true });
    expect(page.textContent).toContain("Qwen 3.5 9B fits this computer. It is a download of about 7.6 GB, under the Apache-2.0 licence");
    expect(page.textContent).toContain("On a computer like this one, the first answer took about 25 seconds.");
    expect(page.textContent).toContain("ollama.com, a download of about 0.2 GB");
    // Nothing runs before the person says so.
    expect(last("local-install")).toBeUndefined();
    expect((await axe.run(page, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations).toEqual([]);
    vi.useFakeTimers();
    await click(button(page, "Install Ollama"));
    expect(page.textContent).toContain("Installing Ollama…");
    // An installer that is stopped begins again: nothing of it is said to be kept.
    expect(page.textContent).toContain("You can leave this page: Tavi goes on.");
    now = { ...now, job: { state: "running", phase: "install", received: 60_000_000, total: 243_000_000, secondsLeft: 100 } };
    await second();
    expect(page.querySelector("progress")?.value).toBe(60_000_000);
    expect(page.textContent).toContain("About 2 minutes left.");
    now = { ...now, ollama: "running", job: { state: "done", phase: "start" } };
    await second();
    await click(button(page, "Download Qwen 3.5 9B"));
    expect(last("local-download")).toMatchObject({ model: "qwen3.5:9b" });
    expect(page.textContent).toContain("1.9 GB of 7.6 GB. About 5 minutes left.");
    expect(page.querySelector("progress")?.value).toBe(1_900_000_000);
    now = { ...now, job: { state: "running", phase: "download", received: 2_000_000_000, total: 7_600_000_000, waiting: true } };
    await second();
    expect(page.textContent).toContain("The download broke off. Tavi goes on with it");
    await click(button(page, "Stop"));
    await click(button(page, "Go on with the download"));
    now = { ...now, job: { state: "done", phase: "size", connection: CONNECTION } };
    await second();
    // The copy with room for a chat is the one chosen, then checked and made the default.
    await click(button(page, "Verify"));
    expect(last("set-default")).toMatchObject({ connectionId: "ollama", model: "tavi-qwen3.5:9b-32k" });
    expect(page.textContent).toContain("The first answer of a new chat begins after about 6 seconds");
    await click(page.querySelector<HTMLInputElement>("input[type='checkbox']") ?? undefined);
    expect(last("set")).toMatchObject({ key: "toolProfile", value: "full" });
  });

  it("says why none is offered, and leads to another computer's", async () => {
    const { client } = owner({
      "local-status": { computer: { memoryGb: 8, raspberryPi: true }, ollama: "missing", none: { reason: "raspberry-pi" } },
    });
    const page = await open(client);
    await click(button(page, "A model on this computer"));
    expect(page.textContent).toContain("a model on it is too slow to talk to");
    await click(button(page, "A model on another computer at home"));
    expect(page.querySelector("input[type='text']")).toBe(document.activeElement);
  });

  it("shows the installer's command where it asks for a password, and says what failed", async () => {
    const { client } = owner({
      "local-status": {
        computer: COMPUTER,
        ollama: "missing",
        offer: OFFER,
        installer: { command: "curl -fsSL https://ollama.com/install.sh | sh", automatic: false, downloadBytes: 1_760_000_000 },
        job: { state: "failed", phase: "download", message: "no space left on device" },
      } satisfies LocalModelStatus,
    });
    const page = await open(client);
    await click(button(page, "A model on this computer"));
    expect(page.querySelector("code.command")?.textContent).toBe("curl -fsSL https://ollama.com/install.sh | sh");
    expect(button(page, "Install Ollama")).toBeUndefined();
    expect(button(page, "Check again")).toBeDefined();
    expect(page.textContent).toContain("It did not work: no space left on device");
  });
});

describe("a model on another computer at home", () => {
  it("looks for it when asked, and uses the copy the check made with room for a chat", async () => {
    const { client, last } = owner({
      "home-servers": { servers: [{ address: "http://192.168.1.20:11434", preset: "ollama", models: 2 }] },
      "connect-home": { connectionId: "ollama", models: ["qwen3.5:9b"], suggested: { main: "qwen3.5:9b" } },
      verify: {
        results: [
          {
            role: "main",
            connectionId: "ollama",
            model: "tavi-qwen3.5:9b-16k",
            ok: true,
            sized: { from: "qwen3.5:9b", context: 16_384 },
            wait: { firstSeconds: 12, everyToolSeconds: 60 },
          },
        ],
        status: STATUS,
      },
    });
    const page = await open(client);
    await click(button(page, "A model on another computer at home"));
    expect(last("home-servers")).toBeUndefined();
    await click(button(page, "Look for it"));
    await click(button(page, "192.168.1.20:11434, with 2 models"));
    expect(last("connect-home")).toMatchObject({ address: "http://192.168.1.20:11434" });
    await click(button(page, "Verify"));
    expect(last("set-default")).toMatchObject({ model: "tavi-qwen3.5:9b-16k" });
    expect(page.textContent).toContain(
      "qwen3.5:9b had too little room for a chat, so Tavi uses its own copy, tavi-qwen3.5:9b-16k, with 16K",
    );
    // A minute before each first answer is not worth offering.
    expect(page.textContent).not.toContain("List every tool");
  });

  it("says so when nothing answers", async () => {
    const { client } = owner({ "home-servers": { servers: [] } });
    const page = await open(client);
    await click(button(page, "A model on another computer at home"));
    await click(button(page, "Look for it"));
    expect(page.textContent).toContain("No model server answered on this network");
  });
});

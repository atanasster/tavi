import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

import {
  SESSION_ZERO_CAUSE,
  augmentMxcRequest,
  filterMxcCallerEnv,
  joinWindowsArgv,
  probeWindowsMxcHost,
  relayMxcProcess,
  wrapMxcSdk,
  type ExtendedMxcSdk,
  type MxcRequest,
} from "../src/mxc.js";
import { compile } from "../src/policy-compile.js";

function sampleRequest(): MxcRequest {
  return {
    command: "git status",
    workingDirectory: "C:\\work\\repo",
    environment: { PATH: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" },
    inheritDefaultEnvironment: false,
    filesystem: {
      readwritePaths: ["C:\\work\\repo"],
      readonlyPaths: ["C:\\"],
      deniedPaths: ["C:\\work\\repo\\.git\\hooks"],
    },
    network: { egress: { default: "deny" }, ingress: { default: "allow", hostLoopback: "allow" } },
    ui: { disable: false, clipboard: "none", allowInputInjection: false },
  };
}

describe("MXC BaseContainer helpers", () => {
  it("passes the exact same augmented request to both probe() and spawn()", async () => {
    const seen: { probe?: MxcRequest; spawn?: MxcRequest } = {};
    const fakeSdk: ExtendedMxcSdk = {
      probe(request) {
        seen.probe = request;
        return {
          tier: "base-container",
          warnings: [],
          probes: {
            baseContainerSupportsDenyPaths: true,
            baseContainerSupportsIngressHostLoopbackAllow: true,
            baseContainerSupportsIdentitylessLoopbackProxy: true,
            uiCapabilities: {
              canBlockClipboardRead: true,
              canBlockClipboardWrite: true,
              canBlockInputInjection: true,
            },
          },
        };
      },
      async spawn(request) {
        seen.spawn = request;
        return {
          id: 42,
          standardInput: null,
          standardOutput: null,
          standardError: null,
          wait: async () => ({ exitCode: 0, timedOut: false }),
          kill: () => undefined,
          dispose: () => undefined,
        };
      },
    };

    const wrapped = wrapMxcSdk(fakeSdk, ["C:\\work\\repo\\.git\\config"]);
    const base = sampleRequest();
    wrapped.probe(base);
    await wrapped.spawn(base);

    expect(seen.probe).toEqual(seen.spawn);
    expect(seen.probe?.filesystem.readonlyPaths).toContain("C:\\work\\repo\\.git\\config");
    // Must not mutate caller's request.
    expect(base.filesystem.readonlyPaths).toEqual(["C:\\"]);
    expect(augmentMxcRequest(base, ["C:\\work\\repo\\.git\\config"])).toEqual(seen.probe);
  });

  it("strips runtime-managed environment variables and injects GIT_CONFIG_PARAMETERS", () => {
    const filtered = filterMxcCallerEnv({
      PATH: "C:\\bad",
      Path: "C:\\also-bad",
      LOCALAPPDATA: "C:\\bad",
      TEMP: "C:\\bad",
      TMP: "C:\\bad",
      HTTP_PROXY: "http://evil",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.directory",
      GIT_CONFIG_VALUE_0: "*",
      git_config_parameters: "'user.name=test'",
      CUSTOM_TOKEN: "keep-me",
    });
    expect(filtered).toEqual({
      CUSTOM_TOKEN: "keep-me",
      GIT_CONFIG_PARAMETERS: "'user.name=test' 'core.hookspath=NUL'",
    });
  });

  it("quotes Windows command-line arguments with spaces, quotes, and trailing backslashes", () => {
    expect(joinWindowsArgv(["node", "-e", 'console.log("hi")', "C:\\dir with space\\"])).toBe(
      'node -e "console.log(\\"hi\\")" "C:\\dir with space\\\\"',
    );
  });

  it("refuses Session 0 before invoking the MXC SDK", async () => {
    let probed = false;
    const fakeSdk: ExtendedMxcSdk = {
      probe() {
        probed = true;
        throw new Error("should not be called in session 0");
      },
      async spawn() {
        throw new Error("should not be called");
      },
    };
    const result = await probeWindowsMxcHost({ sdk: fakeSdk, sessionId: 0, cwd: "C:\\work" });
    expect(result.available).toBe(false);
    expect(result.cause).toBe(SESSION_ZERO_CAUSE);
    expect(probed).toBe(false);
  });

  it("reports available when BaseContainer and all required capabilities are supported", async () => {
    const fakeSdk: ExtendedMxcSdk = {
      probe() {
        return {
          tier: "base-container",
          warnings: [],
          probes: {
            baseContainerSupportsDenyPaths: true,
            baseContainerSupportsIngressHostLoopbackAllow: true,
            baseContainerSupportsIdentitylessLoopbackProxy: true,
            uiCapabilities: {
              canBlockClipboardRead: true,
              canBlockClipboardWrite: true,
              canBlockInputInjection: true,
            },
          },
        };
      },
      async spawn() {
        throw new Error("unused");
      },
      getTelemetryConsentStatus: async () => ({ state: "undetermined", effectiveState: "undetermined" }),
    };
    const result = await probeWindowsMxcHost({ sdk: fakeSdk, sessionId: 1, cwd: "C:\\work" });
    expect(result).toEqual({
      available: true,
      tier: "base-container",
      sessionId: 1,
      telemetryState: "undetermined",
    });
  });

  it("fails closed when the host reports a weaker tier than base-container", async () => {
    const fakeSdk: ExtendedMxcSdk = {
      probe() {
        return {
          tier: "app-container",
          warnings: [],
          probes: {
            baseContainerSupportsDenyPaths: true,
            baseContainerSupportsIngressHostLoopbackAllow: true,
            baseContainerSupportsIdentitylessLoopbackProxy: true,
            uiCapabilities: {
              canBlockClipboardRead: true,
              canBlockClipboardWrite: true,
              canBlockInputInjection: true,
            },
          },
        };
      },
      async spawn() {
        throw new Error("unused");
      },
    };
    const result = await probeWindowsMxcHost({ sdk: fakeSdk, sessionId: 1, cwd: "C:\\work" });
    expect(result.available).toBe(false);
    expect(result.cause).toMatch(/BaseContainer/i);
  });

  it("closes child stdin immediately when hasStdin is false and disposes handle", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let ended = false;
    let disposed = false;
    stdin.on("finish", () => {
      ended = true;
    });
    stdout.end("ok");
    stderr.end("");
    const code = await relayMxcProcess(
      {
        stdin,
        stdout,
        stderr,
        wait: async () => ({ exitCode: 0, timedOut: false }),
        kill: () => {},
        dispose: () => {
          disposed = true;
        },
      },
      { hasStdin: false },
    );
    expect(code).toBe(0);
    expect(ended).toBe(true);
    expect(disposed).toBe(true);
  });

  it("compiles win32 policy with denyEnv allowed and brokered masks refused", () => {
    const fakeFs = {
      kind: () => undefined,
      list: () => [],
      link: () => undefined,
      real: (p: string) => p,
      read: () => undefined,
      foldsCase: () => true,
    };
    const policy = {
      filesystem: { allowRead: ["C:\\work"], allowWrite: ["C:\\work"] },
      network: { allow: false },
      resources: { timeoutMs: 30_000, maxOutputBytes: 65_536 },
    };
    const compiled = compile(policy, { denyEnv: ["OPENAI_API_KEY"] }, "win32", fakeFs, { home: "C:\\Users\\test" });
    expect(compiled.config.windows?.backend).toBe("mxc");
    expect(compiled.config.credentials).toBeDefined();
    expect(() =>
      compile(policy, { denyEnv: [] }, "win32", fakeFs, {
        home: "C:\\Users\\test",
        masks: [{ name: "API_TOKEN", hosts: ["api.example.com"] }],
      }),
    ).toThrow(/TLS inspection/);
  });
});

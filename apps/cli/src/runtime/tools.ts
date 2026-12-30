import { connectionLocality } from "@tavi/agent-host/task-summarizer";
import {
  BROWSER_ENGINE_PLUGIN_ID,
  DESKTOP_PLUGIN_ID,
  PDF_ENGINE_PLUGIN_ID,
  VIDEO_ENGINE_PLUGIN_ID,
  builtinMissing,
} from "../features/plugins/catalog.js";
import { optionalImport } from "../shared/optional-import.js";
import { readsImagesOf } from "../features/models/reads-images.js";
import { readAgentTree } from "../features/agents/tree.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  flightSearchOn,
  pdfToolsOn,
  localeOf,
  ocrLanguageFor,
  videoToolsOn,
  googleFlightsOn,
  browserVisionEngineOf,
  visionMarksOf,
  presetOf,
  type OcrLanguage,
  type PdfEnginePort,
  type VideoDecoderPort,
  type ModelTarget,
  type InvocationContext,
  promptLayoutOf,
  TaviError,
} from "@tavi/contracts";
import { HeartbeatReports, registerHeartbeatFetchTool, registerHeartbeatReportTool } from "../features/heartbeat/turns.js";
import {
  folderFileReader,
  folderFileTaint,
  folderFileWriter,
  folderSaver,
  fsRootResolver,
  registerFsTools,
} from "../features/folders/fs-tools.js";
import { htmlToText, publicFetch } from "@tavi/runtime";
import { memoryActorFrom } from "../features/memory/tools.js";
import { loadPdfHost, pdfNotInstalled } from "../features/pdf/load-host.js";
import { loadVideoHost } from "../features/video/load-host.js";
import {
  noVideoAnalyzers,
  reloadableAnalyzers,
  analyzerConfigStamp,
  transcribeSetupNote,
  type ReloadableAnalyzers,
  type VideoAnalyzers,
} from "../features/video/probe.js";
import { createVoiceSetup } from "../features/video/voice-setup.js";
import { attendedVideoOrigin, registerVideoTools } from "../features/video/tools.js";
import { createOwnerVoice } from "../features/speech/owner-voice.js";
import { registerSpeakTool } from "../features/speech/tools.js";
import { registerAudioTools } from "../features/video/audio.js";
import { pdfPasswordRef } from "../features/pdf/password-ref.js";
import { readPictureText, registerPdfTools } from "../features/pdf/tools.js";
import { registerBrowserExtractTool, type BrowserExtractOptions } from "../features/browser/extract.js";
import { registerBrowserFindTool } from "../features/browser/find.js";
import { registerBrowserVisionTool } from "../features/browser/vision.js";
import { BROWSER_WORKER_AGENT_ID } from "../features/agents/builtin.js";
import { registerFindingsTools } from "../features/tools/findings.js";
import { FLIGHTS_PLUGIN_ID } from "../features/flights/ids.js";
import { utilityTarget, visionTarget } from "../features/browser/models.js";
import { registerDesktopTools } from "../features/desktop/tools.js";
import type { ChannelsContext } from "./channels.js";
import { sharedSinceOf } from "./chat-scope.js";

/** The model's tools for pages, findings, flights, files, PDFs and video. */
export async function composeTools(composed: ChannelsContext) {
  const {
    browser,
    browserMissing,
    browserOffered,
    browserTools,
    localChatModels,
    clock,
    confinement,
    disabledBuiltins,
    fsToolOptions,
    keptFindings,
    late,
    limits,
    logger,
    mcpHost,
    memory,
    modelAdapter,
    modelConnectionLocality,
    options,
    overrides,
    persistencePort,
    recipes,
    sandboxHost,
    secrets,
    sitePolicy,
    tools,
    readMemos,
  } = composed;
  // `http.request` — the keystone capability: credentials are
  // resolved inside the handler from the same read-only chain the model and
  // connectors use, and never returned to the model.
  // Extraction and finding an element are utility work: the
  // workspace's extraction model, else its fast one, else its main, else its default, else the owner's.
  // A chat that used or runs on a local connection reads pages with local models only.
  // A worker is judged by its chat too.
  const localChat = async (context: InvocationContext) =>
    (await localChatModels.callIsLocal(context)) ? modelConnectionLocality : undefined;
  const extraction: BrowserExtractOptions = {
    browser,
    models: modelAdapter,
    target: async (workspaceId, context) =>
      await utilityTarget(
        persistencePort.repositories.modelConfig,
        workspaceId,
        { connectionId: options.defaultConnectionId, model: options.defaultModel },
        await localChat(context),
      ),
    newId: () => randomUUID(),
    now: () => clock.now(),
    sessionOpener: (sessionId) => browserTools.sessionOpener(sessionId),
    noteObservation: async (observation, workspaceId) => await browserTools.noteObservation(observation, workspaceId),
    findings: keptFindings,
    recipes,
    sites: sitePolicy,
    ...(browserOffered === undefined ? {} : { offered: browserOffered }),
  };
  // Reading a page with a model rides the browser: offered while `tavi.browser` is enabled.
  const browserOn = !disabledBuiltins.has(BROWSER_ENGINE_PLUGIN_ID) && !browserMissing;
  if (browserOn) registerBrowserExtractTool(tools, extraction);
  if (browserOn) registerBrowserFindTool(tools, extraction);
  // Acting by sight wants the best model that reads the page's pictures, not the cheapest.
  const readsImages = async (target: ModelTarget): Promise<boolean> =>
    await readsImagesOf(persistencePort.repositories.modelConfig, target);
  /** A vision loop's prompt layout: the workspace's `models.promptLayout`, as the agent loop's. */
  /** Speech's language when a transcription names none: the workspace's, when one other than English is set (SER8 AIR-7). */
  const spokenLanguageOf = async (workspaceId: string): Promise<string | undefined> => {
    const locale = (await readMemos.workspaceSettings.get(workspaceId)).settings.locale;
    return locale === undefined || locale === "en" ? undefined : locale;
  };
  /** What a workspace's text is read in: its locale's language, with English beside Bulgarian. */
  const ocrLanguageOf = async (workspaceId: string): Promise<OcrLanguage> =>
    ocrLanguageFor(localeOf((await readMemos.workspaceSettings.get(workspaceId)).settings));
  const visionLayout = async (workspaceId: string) => promptLayoutOf((await readMemos.workspaceSettings.get(workspaceId)).settings);
  if (browserOn)
    registerBrowserVisionTool(tools, {
      ...extraction,
      urlNow: (sessionId) => browserTools.urlNow(sessionId),
      promptLayout: visionLayout,
      readsImages,
      target: async (workspaceId, context) =>
        await visionTarget(
          persistencePort.repositories.modelConfig,
          workspaceId,
          { connectionId: options.defaultConnectionId, model: options.defaultModel },
          readsImages,
          await localChat(context),
        ),
      visionMarks: async (workspaceId) => visionMarksOf((await readMemos.workspaceSettings.get(workspaceId)).settings),
      localTarget: async (target) => {
        const connection = await persistencePort.repositories.modelConfig.getConnection(target.connectionId);
        return connection !== undefined && connectionLocality(connection) === "local";
      },
      // The model's own computer-use tool, only where the workspace chose it and the connection speaks it.
      nativeVendor: async (target, workspaceId) => {
        const settings = (await readMemos.workspaceSettings.get(workspaceId)).settings;
        if (browserVisionEngineOf(settings) !== "native") return undefined;
        const connection = await persistencePort.repositories.modelConfig.getConnection(target.connectionId);
        // A local connection keeps the generic loop: the vendors' tools are theirs, and a local chat stays local.
        if (connection === undefined || connectionLocality(connection) === "local") return undefined;
        if (connection.kind === "anthropic-messages") return "anthropic";
        return presetOf(connection.baseUrl)?.id === "openai" ? "openai" : undefined;
      },
    });
  /** Whether `taskId` is a worker spawned as the built-in browser worker, not a workspace's own `browser` definition. */
  const builtinWorkerOf = async (taskId: string): Promise<boolean> => {
    const delegation = await readMemos.agentDelegations.getByWorkerTaskId(taskId);
    if (delegation?.agentDefinitionId !== BROWSER_WORKER_AGENT_ID) return false;
    return (await persistencePort.repositories.agents.get(delegation.workspaceId, BROWSER_WORKER_AGENT_ID)) === undefined;
  };
  // The task's findings and their check against the request's constraints.
  // A planner reads what its browser workers kept: the task and every task under it.
  const taskTree = async (workspaceId: string, taskId: string): Promise<readonly string[]> =>
    (await readAgentTree(persistencePort.repositories, workspaceId, taskId)).nodes.map((node) => node.taskId);
  registerFindingsTools(tools, {
    findings: keptFindings,
    now: () => clock.now(),
    taskTree,
    sharedSince: (taskId) => sharedSinceOf(persistencePort.repositories, taskId),
    browserExtract: browserOn,
  });
  // What a heartbeat turn reports, collected by its task for the host.
  const heartbeatReports = new HeartbeatReports();
  registerHeartbeatReportTool(tools, heartbeatReports);
  // The guarded public fetch, dialling only the hosts the heartbeat may read: its watched pages and its turns' own fetch.
  const heartbeatFetchPage =
    overrides.heartbeatFetchPage ??
    (async (url: string, allowedHosts: readonly string[], signal: AbortSignal) => {
      const fetched = await publicFetch({ networkMode: "custom_hosts", allowedHosts }, { url }, signal);
      return {
        status: fetched.status,
        text: /html/i.test(fetched.contentType) ? htmlToText(fetched.body, fetched.finalUrl) : fetched.body,
      };
    });
  registerHeartbeatFetchTool(tools, heartbeatReports, heartbeatFetchPage, sitePolicy);
  // Desktop control (`tavi.desktop`, experimental, off until enabled): macOS only, one helper for the owner, a gate per
  // workspace over the apps it granted (`desktop.grantedApps`). Its package is the `desktop` pack's: without it no
  // `desktop.*` tool is offered, and the plugin is listed as not installed.
  const desktopOn = !disabledBuiltins.has(DESKTOP_PLUGIN_ID) && process.platform === "darwin";
  const desktopMissing = desktopOn ? builtinMissing(DESKTOP_PLUGIN_ID) : undefined;
  if (desktopMissing !== undefined)
    logger.warn("tavi.desktop is on but not installed; no desktop tool is offered", {
      pluginId: DESKTOP_PLUGIN_ID,
      package: desktopMissing.package,
    });
  // Loaded only when the plugin is on and installed: a disabled plugin costs no heap.
  const desktopHost =
    !desktopOn || desktopMissing !== undefined
      ? undefined
      : await optionalImport<typeof import("../features/desktop/host.js")>(
          "../features/desktop/host.js",
          "@tavi/plugin-desktop",
          () => import("../features/desktop/host.js"),
        );
  if (desktopHost !== undefined) {
    const { DESKTOP_STOPPED_NOTICE, createDesktopWorkspaces, createOwnerDesktopBridge, requireDesktopHelper } = desktopHost;
    // The helper's abort hotkey stops every workspace's gate.
    const bridge = createOwnerDesktopBridge(options.dataDirectory, () => workspaces.abortAll());
    late.desktopBridge = bridge;
    const workspaces = createDesktopWorkspaces({
      desktop: bridge,
      grantedApps: async (workspaceId) => (await readMemos.workspaceSettings.get(workspaceId)).settings.desktopGrantedApps ?? [],
      // Each run the hotkey stopped says so in its chat, on its own stream after its last attempt (the bus is bound later).
      onStopped: (runs) => {
        const bus = late.runEventBus;
        for (const { runId } of runs) {
          const attemptId = bus.lastAttempt(runId);
          if (attemptId === undefined) continue;
          bus.publish(runId, { kind: "plugin.notice", runId, attemptId, pluginId: DESKTOP_PLUGIN_ID, notice: DESKTOP_STOPPED_NOTICE });
        }
      },
    });
    registerDesktopTools(tools, {
      desktop: workspaces.portFor,
      grantTierOf: (workspaceId, bundleId, name) => workspaces.tierOf(workspaceId, { bundleId, name }),
      grantedApps: workspaces.grantedApps,
      noteRun: workspaces.noteRun,
      artifacts: persistencePort.repositories.artifacts,
      refresh: async (workspaceId, runId) => {
        requireDesktopHelper(options.dataDirectory);
        await workspaces.refresh(workspaceId, runId);
      },
      models: modelAdapter,
      promptLayout: visionLayout,
      target: async (workspaceId, context) =>
        await visionTarget(
          persistencePort.repositories.modelConfig,
          workspaceId,
          { connectionId: options.defaultConnectionId, model: options.defaultModel },
          readsImages,
          await localChat(context),
        ),
      newId: () => randomUUID(),
      now: () => clock.now(),
      ocrLanguage: ocrLanguageOf,
      readImageText: async (image, language) => await readImageText(image, language),
    });
  }
  // Flight search as a domain tool, before browsing (`tavi.flights`): Kiwi.com's public MCP server, no key, and
  // Google Flights beside it — through SerpApi with the person's stored key, else Google's own page.
  // Its package is the `flights` pack's, and it reaches Kiwi through the `mcp` pack's client: without either, no tool is
  // offered, and the plugin is listed as not installed, saying which.
  const flightsMissing = disabledBuiltins.has(FLIGHTS_PLUGIN_ID) ? undefined : builtinMissing(FLIGHTS_PLUGIN_ID);
  if (flightsMissing !== undefined)
    logger.info("flight search is not composed: a package it needs is not installed", {
      pluginId: FLIGHTS_PLUGIN_ID,
      package: flightsMissing.package,
      ...(flightsMissing.pack === undefined ? {} : { pack: flightsMissing.pack }),
    });
  const flightsHost =
    disabledBuiltins.has(FLIGHTS_PLUGIN_ID) || flightsMissing !== undefined
      ? undefined
      : await optionalImport<typeof import("../features/flights/host.js")>(
          "../features/flights/host.js",
          // What its chunk imports statically: the plugin. The MCP client is loaded with the first search.
          "@tavi/plugin-flights",
          () => import("../features/flights/host.js"),
        );
  if (flightsHost !== undefined) {
    const { registerOwnerFlightsTools } = flightsHost;
    registerOwnerFlightsTools(tools, {
      secret: async (reference) => await secrets.getSecret(reference),
      findings: persistencePort.repositories.findings,
      now: () => clock.now(),
      settings: async (workspaceId) => {
        const settings = (await readMemos.workspaceSettings.get(workspaceId)).settings;
        return { search: flightSearchOn(settings), googleFlights: googleFlightsOn(settings) };
      },
      // Its fallbacks name the browser's tools only while `tavi.browser` offers them.
      browser: browserOn,
    });
  }
  // The working tools: files in the calling chat's working folder —
  // always offered, built per call from the folder stamped on the turn
  // — a plan, past conversations, and
  // images. The data directory is closed to them but for the chat's own
  // managed folder; a dev plugin's folder is read-only to them: no
  // turn can reload code into the owner.
  registerFsTools(tools, fsToolOptions);
  // Reading PDFs and filling forms: one
  // single-use parser child per call, started on the first call. On macOS it
  // runs under srt with no network and nothing writable, as on Linux wherever the sandbox works; where it is
  // unavailable a call is refused unless `serve --pdf-allow-unconfined` runs it bare, which `doctor` says.
  // The engine is a port: `@tavi/plugin-pdf` by default, put together with its confinement and the OCR
  // add-on in `features/pdf/host.ts`, or an override; the tools see only `PdfEnginePort`.
  // That package is the `pdf` pack's: its host is loaded at start only while it is installed and `tavi.pdf` is on, or
  // the video engine will be composed (a contact sheet's labels and the `pdf-ocr` analyser ask the engine at once);
  // reading a picture's text loads it on its first call. Without the pack no `pdf.*` tool is offered, and what renders
  // or reads through the engine says how to install it.
  late.pdfService = overrides.pdfOverride;
  const pdfOn = !disabledBuiltins.has(PDF_ENGINE_PLUGIN_ID);
  const pdfMissing = builtinMissing(PDF_ENGINE_PLUGIN_ID);
  // On by default, and an install may leave its pack out by choice: said, not warned.
  if (pdfOn && pdfMissing !== undefined)
    logger.info("PDF reading and writing is not composed: its package is not installed", {
      pluginId: PDF_ENGINE_PLUGIN_ID,
      package: pdfMissing.package,
    });
  const videoComposed = !disabledBuiltins.has(VIDEO_ENGINE_PLUGIN_ID) && builtinMissing(VIDEO_ENGINE_PLUGIN_ID) === undefined;
  let pdfHost = pdfMissing === undefined && (pdfOn || videoComposed) ? await loadPdfHost() : undefined;
  // Scans are read by OCR where the add-on is installed.
  let pdfOcr = await pdfHost?.pdfOcrAssets();
  /** The engine: an embedder's, else the built-in one once its host is loaded; refused with how to install the pack. */
  const pdfEngine = (): PdfEnginePort => {
    if (late.pdfService !== undefined) return late.pdfService;
    if (pdfHost === undefined) throw pdfNotInstalled();
    return (late.pdfService = pdfHost.createPdfEngine(options.dataDirectory, pdfOcr, confinement, {
      host: sandboxHost,
      ...(limits === undefined ? {} : { limits }),
      ...(options.pdf?.allowUnconfined === true ? { allowUnconfined: true } : {}),
    }));
  };
  /** The engine for a caller that may wait: the host loaded now when it was not at start (and is installed). */
  // Loaded once however many callers arrive together: the OCR assets are read before the host is published, so no
  // caller builds (and caches) an engine without them. A failed load is tried again on the next call.
  let pdfLoading: Promise<void> | undefined;
  const pdfEngineLoaded = async (): Promise<PdfEnginePort> => {
    if (late.pdfService === undefined && pdfHost === undefined && pdfMissing === undefined)
      await (pdfLoading ??= (async () => {
        const host = await loadPdfHost();
        pdfOcr = await host?.pdfOcrAssets();
        pdfHost = host;
      })().catch((error: unknown) => {
        pdfLoading = undefined;
        throw error;
      }));
    return pdfEngine();
  };
  // The built-in engine (or an embedder's) is there to render and read through, whether or not `tavi.pdf` is on.
  const pdfAvailable = late.pdfService !== undefined || pdfHost !== undefined;
  // Offered while `tavi.pdf` is enabled and installed; the engine itself stays, for what renders through it (video
  // sheets' fonts).
  if (pdfOn && pdfMissing === undefined)
    registerPdfTools(tools, {
      service: pdfEngine,
      artifacts: persistencePort.repositories.artifacts,
      readFile: folderFileReader(fsToolOptions),
      fileTaint: folderFileTaint(fsToolOptions),
      writeFile: folderFileWriter(fsToolOptions),
      resolvePath: fsRootResolver(fsToolOptions),
      memoryText: async (context, recordId) => {
        const record = await memory.get({ actor: memoryActorFrom(context), recordId });
        if (record.status !== "approved" || record.currentRevisionId === undefined) return undefined;
        const revision = await persistencePort.repositories.memory.getRevision(record.currentRevisionId);
        return revision?.body === undefined ? undefined : { text: revision.body, revisionId: revision.revisionId };
      },
      enabled: async (workspaceId) => pdfToolsOn((await readMemos.workspaceSettings.get(workspaceId)).settings),
      ocrLanguage: ocrLanguageOf,
      // The engine's own core font; a font add-on's would follow it.
      fonts: () => pdfEngine().coreFonts(),
      now: () => Date.parse(clock.now()),
      // A PDF's user password, set on the host as `pdf.<its sha256>`: never a tool input.
      // A store that fails is an error, not "no password": the person is never told to set one already set.
      password: async (sha256) => (await secrets.getSecret(pdfPasswordRef(sha256))) ?? undefined,
    });
  // Video understanding: the person's own FFmpeg, found now and run on the
  // first call, each video read in a confined, capped run. Without FFmpeg the tools are not offered and `doctor` says
  // how to install it. The decoder is a port: `@tavi/plugin-video` by default, put together in `features/video/host.ts`.
  // That package is the `video` pack's: its host is loaded only while `tavi.video` is on and installed (a disabled
  // plugin costs no heap); otherwise no `video.*` tool is offered and voice messages say why.
  const videoOn = !disabledBuiltins.has(VIDEO_ENGINE_PLUGIN_ID);
  const videoMissing = videoOn ? builtinMissing(VIDEO_ENGINE_PLUGIN_ID) : undefined;
  // On by default, and an install may leave its pack out by choice: said, not warned.
  if (videoMissing !== undefined)
    logger.info("video understanding is not composed: its package is not installed", {
      pluginId: VIDEO_ENGINE_PLUGIN_ID,
      package: videoMissing.package,
    });
  const videoHost = videoOn && videoMissing === undefined ? await loadVideoHost() : undefined;
  // Why there is no decoder here, when there is none: the plugin turned off, or its pack not installed.
  const videoUnavailable =
    videoHost !== undefined
      ? undefined
      : !videoOn
        ? `the video plugin (${VIDEO_ENGINE_PLUGIN_ID}) is turned off here (turn it on with \`tavi plugins enable ${VIDEO_ENGINE_PLUGIN_ID}\`, then restart tavi serve)`
        : `the video plugin (${VIDEO_ENGINE_PLUGIN_ID}) is not installed here (install it with \`tavi plugins install ${VIDEO_ENGINE_PLUGIN_ID}\`, then restart tavi serve)`;
  const videoOptions = { ...(options.video ?? {}), host: sandboxHost, ...(limits === undefined ? {} : { limits }) };
  late.videoDecoder = overrides.videoDecoderOverride === undefined ? undefined : Promise.resolve(overrides.videoDecoderOverride);
  const videoDecoderOf = (): Promise<VideoDecoderPort> =>
    (late.videoDecoder ??=
      videoHost === undefined
        ? Promise.reject(new TaviError("UNAVAILABLE", `No video decoder: ${videoUnavailable ?? "the video host is not loaded"}`))
        : videoHost.createVideoDecoder(options.dataDirectory, confinement, videoOptions));
  // Offered only with the host loaded: an embedder's decoder stands in for FFmpeg, never for a plugin turned off or a
  // pack left out (animated pictures are sent to `video.frames` only while it is offered).
  const videoOffered =
    videoHost !== undefined && (overrides.videoDecoderOverride !== undefined || !("missing" in videoHost.videoFfmpeg(videoOptions)));
  // The owner's analysers: `<data>/video/analyzers.json`'s chains, read at start and again when voice setup writes it;
  // `doctor` lists them. None without the video host.
  // An add-on is imported only when the file names its built-in: one nobody uses is not loaded at start.
  const readAnalyzers = async (): Promise<VideoAnalyzers> => {
    if (videoHost === undefined) return noVideoAnalyzers();
    const { pose, transcribe } = await videoHost.namedVideoAddOns(options.dataDirectory);
    return videoHost.createVideoAnalyzers(
      options.dataDirectory,
      confinement,
      videoOptions,
      videoHost.videoBuiltins(options.dataDirectory, confinement, videoOptions, pose, transcribe, pdfEngine),
      await videoHost.resolveVideoMcpTools(options.dataDirectory, mcpHost),
    );
  };
  const videoAnalyzers: ReloadableAnalyzers =
    overrides.videoAnalyzersOverride === undefined
      ? reloadableAnalyzers(await readAnalyzers(), readAnalyzers, () => analyzerConfigStamp(options.dataDirectory))
      : reloadableAnalyzers({ registry: overrides.videoAnalyzersOverride, chains: {}, close: async () => undefined });
  if (videoOffered) {
    registerVideoTools(tools, {
      decoder: videoDecoderOf,
      analyzers: videoAnalyzers.registry,
      pose: videoHost.videoPoseEngine(),
      // The rule the adapter's resolveVideo applies when the clip is sent: the task's own origin.
      attended: async (runId) => attendedVideoOrigin((await persistencePort.repositories.tasks.get(runId))?.origin),
      artifacts: persistencePort.repositories.artifacts,
      readFile: folderFileReader(fsToolOptions),
      fileTaint: folderFileTaint(fsToolOptions),
      defaultLanguage: spokenLanguageOf,
      freshen: () => videoAnalyzers.freshen(),
      enabled: async (workspaceId) => videoToolsOn((await readMemos.workspaceSettings.get(workspaceId)).settings),
      // A sheet's time labels, where the person's FFmpeg can draw text: the PDF engine's core font. Without the engine
      // (the `pdf` pack left out), sheets are drawn without labels.
      ...(pdfAvailable ? { font: () => pdfEngine().coreFonts()[0] ?? new Uint8Array() } : {}),
      now: () => Date.parse(clock.now()),
    });
  }
  // A voice message's speech, on the same decoder and analysers. Offered even without FFmpeg or whisper.cpp: then
  // it says what is missing and how to install it, so a voice note is never answered as if it had not arrived.
  // FFmpeg is looked for at each call, not only at start: voice setup may install it while the owner runs.
  const ffmpegMissing = (): string | undefined => {
    if (overrides.videoDecoderOverride !== undefined) return undefined;
    if (videoHost === undefined) return videoUnavailable;
    const found = videoHost.videoFfmpeg(videoOptions);
    return "missing" in found ? found.missing : undefined;
  };
  // The voice a chat's text is read into sound with. Making it starts nothing: its engine, which has no recogniser,
  // starts when something is first to be said and ends after a quiet minute.
  late.ownerVoice =
    overrides.ownerVoiceOverride ??
    createOwnerVoice({
      dataDirectory: options.dataDirectory,
      confinement: () => confinement,
      log: (line) => logger.info(line),
      checkSandbox: async () => {
        const now = sandboxHost.current();
        return now.tier === "checking" ? await sandboxHost.check() : now;
      },
    });
  // Registered whether or not speech is set up: asked to read aloud where it is not, it says what is missing.
  registerSpeakTool(tools, {
    voice: late.ownerVoice,
    saver: folderSaver(fsToolOptions),
    readFile: folderFileReader(fsToolOptions),
    fileTaint: folderFileTaint(fsToolOptions),
  });
  // Registered even with the video plugin off or not installed: a voice note's line names this tool, which then says
  // how to turn it on or install it.
  registerAudioTools(tools, {
    ...(videoUnavailable === undefined ? {} : { disabled: videoUnavailable }),
    readFile: folderFileReader(fsToolOptions),
    fileTaint: folderFileTaint(fsToolOptions),
    defaultLanguage: spokenLanguageOf,
    freshen: () => videoAnalyzers.freshen(),
    decoder: async () => {
      // A decoder made before FFmpeg was installed is the missing one: made again now that it is found.
      const made = await videoDecoderOf();
      if (!("missing" in made.facts())) return made;
      late.videoDecoder = undefined;
      return await videoDecoderOf();
    },
    ffmpegMissing,
    analyzers: videoAnalyzers.registry,
    transcribeSetup: () => transcribeSetupNote(videoAnalyzers),
    modelsDirectory: join(options.dataDirectory, "video", "models"),
    artifacts: persistencePort.repositories.artifacts,
    enabled: async (workspaceId) => videoToolsOn((await readMemos.workspaceSettings.get(workspaceId)).settings),
  });
  const voiceSetup = createVoiceSetup({
    dataDirectory: options.dataDirectory,
    ...(videoUnavailable === undefined ? {} : { unavailable: videoUnavailable }),
    ffmpegFound: () => ffmpegMissing() === undefined,
    // Asked only while the video host is loaded: without it, voice setup says what is unavailable instead.
    whisperFound: async () => (await videoHost?.findWhisperCli()) !== undefined,
    transcriberReady: () => videoAnalyzers.registry.for("transcribe").length > 0,
    reload: () => videoAnalyzers.reload(),
    freshen: () => videoAnalyzers.freshen(),
  });
  /** The text in one picture held in memory, read by the PDF engine's confined OCR child (`readPictureText`). */
  const readImageText = async (image: Uint8Array, language: OcrLanguage): Promise<string> =>
    await readPictureText(await pdfEngineLoaded(), image, language);

  return {
    builtinWorkerOf,
    heartbeatFetchPage,
    readImageText,
    ocrLanguageOf,
    heartbeatReports,
    taskTree,
    videoAnalyzers,
    videoDecoderOf,
    videoOffered,
    videoOptions,
    voiceSetup,
  };
}

export type ToolsContext = ChannelsContext & Awaited<ReturnType<typeof composeTools>>;

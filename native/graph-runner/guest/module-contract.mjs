// The guest module contract: every specifier node code may import from the
// packages the native host provides, with each export it imports and where
// that export comes from. guest/build.mjs resolves these specifiers through
// this table, and the build fails when bundled code imports a name the table
// does not classify, or when the table classifies a name its provider does
// not have (module-contract-build.mjs). See guest/host/README.md.
//
// Each export has one kind:
//   guest(from)          the real package code, bundled through `guest-real:`
//                        or the normal resolution. `from` names the module.
//   impl(file, as?)      a hand-written guest module, relative to guest/.
//                        `as` is its export name when it differs.
//   host(...ops)         forwards to C++ host operations, `__host.<ns>.<op>`,
//                        through guest/host/media-native.mjs.
//   unavailable(reason, note)
//                        not provided. The bundle carries a stub that throws
//                        "guest: <spec>.<name> is unavailable in the native
//                        runner (<reason>: <note>)" when called or read.
//
// A module record has:
//   provider   the guest file (relative to guest/) the specifier resolves
//              to, or `{ package }` for an npm package bundled instead.
//   wrap       true when the specifier resolves straight to the provider, so
//              the module has exactly the provider's exports. Otherwise the
//              module is a generated stub with every export of the real
//              package: listed exports come from the provider or throw,
//              other exports come from the provider when it has them.
//   exports    the classified names. "default" is the default export.
//   rest       the classification of exports not listed, required when
//              bundled code uses the module as a whole (a namespace passed
//              around, or a `require()` whose result is not destructured).
//   whole      an unavailable() for every export, for packages the guest
//              cannot load at all. `subpaths` extends it to `<pkg>/<path>`.
//
// Node builtins are keyed `node:<name>` and match with or without the prefix.

export const REASONS = {
  "server-only": "needs a NodeTool server service, process or account",
  python: "needs the Python bridge",
  "host-binary": "starts a host program",
  "native-addon": "loads a native addon or WebAssembly module QuickJS cannot run",
  kernel: "part of the TypeScript workflow kernel, which the C++ kernel in src/kernel/ replaces",
  "not-yet-ported": "has no guest implementation yet"
};

const guest = (from) => ({ kind: "guest", from });
const impl = (file, as) => ({ kind: "guest-impl", file, ...(as ? { as } : {}) });
const host = (...ops) => ({ kind: "host", file: "host/media-native.mjs", ops });
const unavailable = (reason, note) => ({ kind: "unavailable", reason, note });

const RT = "@nodetool-ai/runtime";
const realRuntime = (path) => guest(`${RT}/${path}`);
const realWorkspace = guest("@nodetool-ai/runtime-core");
const nodeMedia = (note = "the runtime implements it with node-av, and host media has no equivalent yet") =>
  unavailable("not-yet-ported", note);
const hostBinaries = unavailable("host-binary", "part of the runtime's host program launcher");
const comfy = unavailable("server-only", "talks to a ComfyUI server");
const wan2gp = unavailable("server-only", "talks to a local Wan2GP server");
const google = unavailable("server-only", "uses the server's Google account tokens");
const ytDlp = unavailable("host-binary", "configures the yt-dlp program");
const blender = unavailable("host-binary", "runs Blender");
const providerRegistry = unavailable("server-only", "reads the server's provider registry instead of the context's providers");
const generations = unavailable("server-only", "part of the server's durable generation registry");
const pure = (note) => unavailable("not-yet-ported", note);
const tsKernel = unavailable("kernel", "part of the TypeScript workflow kernel, which the C++ kernel in src/kernel/ replaces");

export const MODULES = {
  [RT]: {
    provider: "host/runtime.mjs",
    exports: {
      ACTIVE_MODEL_CONTEXT_KEY: realRuntime("active-model.js"),
      APPROVAL_DECISIONS: realRuntime("permission-gate.js"),
      AntigravityProvider: unavailable("host-binary", "runs the Antigravity CLI (agy)"),
      BaseProvider: realRuntime("providers/base-provider.js"),
      ClaudeAgentProvider: unavailable("host-binary", "runs the Claude Code CLI (claude)"),
      CodexProvider: unavailable("server-only", "builds a Codex provider from the server's ChatGPT sign-in instead of the context's providers"),
      DEFAULT_YT_DLP_FORMAT: realRuntime("yt-dlp-format.js"),
      GenerationAlreadyAcceptedError: generations,
      HostBinaryMissingError: impl("host/exec.mjs"),
      MAX_ARTIFACT_BYTES: hostBinaries,
      MAX_CAPTURED_BYTES: hostBinaries,
      MINIMAX_H3_IMAGE_MODELS: { ...realRuntime("providers/minimax-image.js"), externalPack: true },
      PERMISSION_GATE_CONTEXT_KEY: realRuntime("permission-gate.js"),
      RESERVED_WORKSPACE_DIR: realWorkspace,
      ProcessingContext: impl("host/context.mjs", "GuestContext"),
      RECOMMENDED_MODELS: realRuntime("recommended-models.js"),
      RecoverableNodeError: realRuntime("recoverable-node-error.js"),
      SVG_MIME: realRuntime("providers/image-mime.js"),
      WEB_SEARCH_TOOL_NAME: realRuntime("providers/types.js"),
      WorkspacePathError: realWorkspace,
      WorkspaceReservedPathError: realWorkspace,
      assertLocalPathIsOwn: impl("host/runtime.mjs"),
      assetRefToPromptToken: realRuntime("prompt-asset-refs"),
      budgetFromContext: realRuntime("turn-budget.js"),
      calendarCreateEvent: google,
      calendarDeleteEvent: google,
      calendarListCalendars: google,
      calendarListEvents: google,
      clampTimeoutSeconds: hostBinaries,
      configureRunTraceStore: unavailable("server-only", "configures the server's run trace store"),
      connectPythonBridgeForGraph: impl("host/python.mjs"),
      createLocalWorkspace: impl("host/runtime.mjs"),
      createRunBudget: realRuntime("turn-budget.js"),
      createSemaphore: realRuntime("turn-budget.js"),
      createWorkspace: unavailable("server-only", "creates a server workspace instead of using context.workspace"),
      creditBlockReason: realRuntime("providers/provider-credits.js"),
      ensureRunFile: impl("host/runtime.mjs"),
      currentBoundMcpServer: unavailable("server-only", "reads the server's bound external MCP server context"),
      currentGenerationReceipt: generations,
      decidePermission: realRuntime("permission-gate.js"),
      detectImageMime: realRuntime("providers/image-mime.js"),
      docsAppendText: google,
      docsCreateDocument: google,
      docsCreateFromMarkdown: google,
      docsExportMarkdown: google,
      docsGetDocument: google,
      driveCreateFile: google,
      driveGetFile: google,
      driveReadFile: google,
      driveSearchFiles: google,
      encodeRawRgbaToPng: impl("host/runtime.mjs"),
      estimatePromptTokens: realRuntime("token-counter.js"),
      expandAssetReferences: realRuntime("prompt-asset-refs"),
      extForImageMime: realRuntime("providers/image-mime.js"),
      externalMcpAccessFor: unavailable("server-only", "resolves external MCP server access policy on the server"),
      extractAttemptProviderResults: generations,
      extractImageRegion: impl("host/runtime.mjs"),
      extractJson: realRuntime("providers/structured-output.js"),
      fetchExternalMedia: impl("host/media-fetch.mjs"),
      generateStructured: realRuntime("providers/structured-output.js"),
      generationDeliveryOf: generations,
      generationRegistry: generations,
      getDefaultModelInterfaces: impl("host/runtime.mjs"),
      getProcessSandboxModuleCatalog: unavailable("server-only", "reads the server's sandbox pack catalog"),
      getProviderAuthMethods: providerRegistry,
      getProviderCacheVersion: realRuntime("provider-cache.js"),
      getProviderCredentialGroups: providerRegistry,
      getProviderSecretKey: providerRegistry,
      getProviderStreamTrace: realRuntime("providers/loop-tracing.js"),
      getRegisteredProvider: providerRegistry,
      getRunTraceScope: realRuntime("run-trace-context.js"),
      getTracer: realRuntime("telemetry.js"),
      gmailGetMessage: google,
      gmailListLabels: google,
      gmailModifyLabels: google,
      gmailSearchMessages: google,
      gmailSendMessage: google,
      grantsStandingApproval: realRuntime("permission-gate.js"),
      headlessDenialReason: realRuntime("permission-gate.js"),
      headlessGate: realRuntime("permission-gate.js"),
      imageModelSupportsTask: realRuntime("image-model-tasks.js"),
      inAppRunCostAccount: unavailable("server-only", "part of the server's app run billing"),
      initTelemetry: unavailable("server-only", "starts the server's OpenTelemetry exporter"),
      isApprovingDecision: realRuntime("permission-gate.js"),
      isChunk: guest("@nodetool-ai/protocol"),
      isHostError: guest("@nodetool-ai/runtime-core/host"),
      isOAuthTokenKey: providerRegistry,
      isPreapproved: realRuntime("permission-gate.js"),
      isProviderConfigured: providerRegistry,
      isProviderGenerationsUnsupported: realRuntime("providers/provider-generations.js"),
      isProviderStop: realRuntime("providers/types.js"),
      isRecoverableNodeError: realRuntime("recoverable-node-error.js"),
      isRunBudget: realRuntime("turn-budget.js"),
      isSafePublicHttpsUrl: realRuntime("providers/safe-url.js"),
      isSvgBytes: realRuntime("providers/image-mime.js"),
      isToolCall: realRuntime("providers/types.js"),
      listOfflineModelIds: unavailable("server-only", "reads the server's offline model manifests"),
      listOfflineRequiredTextInputs: unavailable("server-only", "reads the server's offline model manifests"),
      listRegisteredProviderIds: providerRegistry,
      loadCanvas: impl("host/canvas.mjs"),
      loadMediaModule: impl("host/media-native.mjs"),
      loadMediaRefBytes: impl("host/runtime.mjs"),
      loadSharpOrThrow: impl("host/sharp.mjs", "loadSharp"),
      openNodeWebSocket: impl("host/runtime.mjs"),
      mapPromptAssetsToInputs: realRuntime("prompt-asset-refs"),
      maxConcurrentHostBinaries: hostBinaries,
      mediaResolverFor: realRuntime("active-model.js"),
      memoryKeys: unavailable("server-only", "part of the server's agent memory store"),
      messageText: realRuntime("providers/structured-output.js"),
      mimeFromFilename: hostBinaries,
      minimaxImageData: { ...realRuntime("providers/minimax-image.js"), externalPack: true },
      mp4DurationSeconds: unavailable("server-only", "part of the ComfyUI Cloud provider module"),
      objectTrackingRequestSchema: realRuntime("providers/object-tracking.js"),
      observeWorkspace: unavailable("server-only", "watches a server workspace"),
      parseObjectTrackingResult: realRuntime("providers/object-tracking.js"),
      parseWithTypeCoercion: guest("@nodetool-ai/protocol/zod-schema"),
      probeVideoDurationSeconds: impl("host/runtime.mjs"),
      rasterizeSvgInput: impl("host/runtime.mjs"),
      readCredentialEnv: impl("host/runtime.mjs"),
      rasterizeSvg: impl("host/runtime.mjs"),
      recordStandingApproval: realRuntime("permission-gate.js"),
      recordTraceEvent: realRuntime("run-trace-context.js"),
      registerCostReconciler: realRuntime("cost-reconciler.js"),
      requireGoogleAccessToken: google,
      resolveEntities: realRuntime("entities"),
      resolvePythonNodeExecutor: impl("host/python.mjs"),
      runHostBinary: impl("host/exec.mjs"),
      runNativeWebSearch: realRuntime("providers/native-web-search.js"),
      safeFetch: impl("host/media-fetch.mjs"),
      // The guest keeps no project folders: the asset goes through the assets
      // capability and the file through the files capability, where the node
      // reads it back. See host/runtime.mjs.
      saveRunFileAsset: impl("host/runtime.mjs"),
      selectedYtDlpFormats: realRuntime("yt-dlp-format.js"),
      // Real state, not a stub: execution's project folder module installs a
      // resolver when it loads, and a stub would throw at bundle start.
      setProjectFolderResolver: realWorkspace,
      sheetsAppendRows: google,
      sheetsCreateSpreadsheet: google,
      sheetsReadRange: google,
      sheetsUpdateRange: google,
      sniffAudioMime: realRuntime("providers/audio-mime.js"),
      sniffAudioMimeOrNull: realRuntime("providers/audio-mime.js"),
      sniffImageMime: realRuntime("providers/image-mime.js"),
      sniffMedia: realRuntime("providers/media-mime.js"),
      splitYtDlpFormat: realRuntime("yt-dlp-format.js"),
      stringifyTraceContent: realRuntime("run-trace-serialization.js"),
      suppressRunTraceContent: realRuntime("run-trace-context.js"),
      withAgentSpanGen: realRuntime("tracing-helpers.js"),
      withRunTrace: realRuntime("run-trace-context.js"),
      withSpan: realRuntime("tracing-helpers.js"),
      withTimelineRenderSlot: impl("host/runtime.mjs"),
      zodToJsonSchema: guest("@nodetool-ai/protocol/zod-schema")
    }
  },
  [`${RT}/context`]: {
    provider: "host/runtime.mjs",
    exports: {
      ProcessingContext: impl("host/context.mjs", "GuestContext")
    }
  },
  [`${RT}/cost-calculator`]: {
    provider: "host/runtime.mjs",
    exports: {
      calculateChatCost: realRuntime("providers/cost-calculator.js")
    }
  },
  [`${RT}/entities`]: {
    provider: "host/runtime.mjs",
    exports: { resolveEntities: realRuntime("entities") }
  },
  [`${RT}/generation`]: {
    provider: "host/runtime.mjs",
    exports: {
      ACESTEP_PROVIDER_ID: unavailable("server-only", "identifies the local ACE-Step music server provider"),
      GenerationAlreadyAcceptedError: generations,
      IMAGE_MIME_TO_EXT: realRuntime("providers/image-mime.js"),
      createFalQueueOperations: unavailable("server-only", "the fal queue client of the server's durable generation recovery"),
      detectImageMime: realRuntime("providers/image-mime.js"),
      expandEntitiesForGeneration: realRuntime("prompt-asset-refs"),
      fetchExternalMedia: impl("host/media-fetch.mjs"),
      generateStructured: realRuntime("providers/structured-output.js"),
      generationDeliveryOf: generations,
      generationRegistry: generations,
      getAttachedGenerationOutputs: generations,
      getCostReconciler: realRuntime("cost-reconciler.js"),
      loadMediaModule: impl("host/media-native.mjs"),
      messageText: realRuntime("providers/structured-output.js"),
      rasterizeSvgInput: impl("host/runtime.mjs")
    }
  },
  [`${RT}/provider-registry`]: {
    provider: "host/runtime.mjs",
    exports: {
      getRegisteredProvider: providerRegistry,
      imageModelTasks: realRuntime("image-model-tasks.js"),
      listRegisteredProviderIds: providerRegistry
    }
  },
  [`${RT}/ffmpeg-codecs`]: {
    provider: "host/runtime.mjs",
    exports: {
      decodeAudioToFloatPcmWithFfmpeg: unavailable("host-binary", "runs the host ffmpeg helper binary"),
      hasFfmpeg: unavailable("host-binary", "probes for the host ffmpeg helper binary")
    }
  },
  [`${RT}/media`]: {
    provider: "host/runtime.mjs",
    exports: {
      concatCopy: host("media.concatCopy"),
      concatSegments: host("media.abort", "media.close", "media.finish", "media.hasEncoder", "media.muxAudio", "media.next",
        "media.openEncoder", "media.openFilter", "media.probe", "media.write"),
      convertAudioToWav: host("media.close", "media.next", "media.openFilter", "media.probe"),
      decodeAudioChunks: host("media.close", "media.next", "media.openFilter"),
      decodeAudioToPcm: host("media.close", "media.next", "media.openFilter"),
      encodeAudioToFile: host("media.encodeAudio", "media.hasEncoder"),
      hasEncoder: host("media.hasEncoder"),
      lastFramePng: host("media.close", "media.next", "media.openFilter", "media.probe"),
      muxAudioWithVideoCopy: host("media.hasEncoder", "media.muxAudio"),
      muxStreamCopy: host("media.muxStreamCopy", "media.probe"),
      openFilterComplex: host("media.close", "media.next", "media.openFilter"),
      openFilterGraph: host("media.close", "media.next", "media.openFilter"),
      openRgbaFrameReader: host("media.close", "media.next", "media.openFilter"),
      openVideoFrameEncoder: host("media.abort", "media.finish", "media.hasEncoder", "media.openEncoder", "media.write"),
      packetTimes: host("media.packetTimes"),
      pngFrames: host("media.close", "media.next", "media.openFilter", "media.probe"),
      probeDurationSec: host("media.probe"),
      probeHasAudio: host("media.probe"),
      probeMedia: host("media.probe"),
      probeVideoStream: host("media.probe"),
      transcodeVideo: host("media.abort", "media.close", "media.encodeAudio", "media.finish", "media.hasEncoder",
        "media.muxAudio", "media.muxStreamCopy", "media.next", "media.openEncoder", "media.openFilter", "media.probe",
        "media.runPipeline", "media.write"),
      transformMedia: host("media.abort", "media.close", "media.encodeAudio", "media.finish", "media.hasEncoder",
        "media.muxAudio", "media.muxStreamCopy", "media.next", "media.openEncoder", "media.openFilter", "media.probe",
        "media.runPipeline", "media.write")
    }
  },
  [`${RT}/media-ref-bytes`]: {
    provider: "host/runtime.mjs",
    exports: { loadMediaRefBytes: impl("host/runtime.mjs") }
  },
  [`${RT}/prompt-asset-refs`]: {
    provider: "host/runtime.mjs",
    exports: { mapPromptAssetsToInputs: realRuntime("prompt-asset-refs") }
  },
  [`${RT}/provider-transport`]: {
    provider: "host/runtime.mjs",
    exports: {
      downloadWithRetry: realRuntime("providers/http-transport.js"),
      fetchWithRetry: realRuntime("providers/http-transport.js"),
      imageRefFromBytes: realRuntime("providers/image-ref.js"),
      sleep: realRuntime("providers/http-transport.js")
    }
  },
  [`${RT}/safe-url`]: {
    provider: "host/runtime.mjs",
    exports: { isBlockedIpLiteral: realRuntime("providers/safe-url.js") }
  },
  [`${RT}/speech-audio`]: {
    provider: "host/runtime.mjs",
    exports: {
      transcribeSpeech: unavailable("server-only", "compacts and uploads speech audio for transcription")
    }
  },
  [`${RT}/compose-clip-edits`]: {
    provider: "host/runtime.mjs",
    exports: {
      composeClipEdits: impl("host/compose-clip-edits.mjs"),
      fitClipEditResult: impl("host/compose-clip-edits.mjs")
    }
  },
  [`${RT}/trim-video-window`]: {
    provider: "host/runtime.mjs",
    exports: { trimVideoWindow: impl("host/media-native.mjs") }
  },

  "@nodetool-ai/storage": {
    provider: "host/storage.mjs",
    exports: {
      FileStorageAdapter: unavailable("server-only", "stores in a server directory instead of the assets capability"),
      InMemoryStorageAdapter: impl("host/storage.mjs"),
      assetKeyCandidates: guest("@nodetool-ai/storage/storage-keys"),
      assetObjectKey: guest("@nodetool-ai/storage/storage-keys"),
      getMaxLocalUploadBytes: unavailable("server-only", "reads the server's upload limit")
    }
  },

  "@nodetool-ai/storage/storage-keys": {
    provider: "host/storage.mjs",
    exports: {
      assetKeyCandidates: guest("@nodetool-ai/storage/storage-keys"),
      assetObjectKey: guest("@nodetool-ai/storage/storage-keys"),
      normalizeStorageKey: guest("@nodetool-ai/storage/storage-keys")
    }
  },

  "@nodetool-ai/config": {
    provider: "host/config.mjs",
    exports: {
      IS_NODE: impl("host/config.mjs"),
      SHIPPED_SANDBOX_PACKS_BUNDLE_DIR: unavailable("server-only", "an install directory of the server"),
      SHIPPED_SANDBOX_PACKS_SOURCE_DIR: unavailable("server-only", "an install directory of the server"),
      SHIPPED_SYSTEM_SKILLS_BUNDLE_DIR: unavailable("server-only", "an install directory of the server"),
      SHIPPED_SYSTEM_SKILLS_SOURCE_DIR: unavailable("server-only", "an install directory of the server"),
      createLogger: impl("host/config.mjs"),
      createTraceTextRedactor: guest("@nodetool-ai/config"),
      esmExportPath: unavailable("server-only", "resolves package files on the server's disk"),
      getDefaultAssetsPath: unavailable("server-only", "a data directory of the server"),
      getDefaultVectorstoreDbPath: impl("host/config.mjs"),
      getEnv: impl("host/config.mjs"),
      getHfHubCacheDir: unavailable("server-only", "the server's Hugging Face cache directory"),
      getManagedWorkspaceDir: unavailable("server-only", "a data directory of the server"),
      getNodeBuiltinSync: impl("host/config.mjs"),
      getNodetoolCacheDir: unavailable("server-only", "a data directory of the server"),
      getNodetoolDataDir: unavailable("server-only", "a data directory of the server"),
      getProjectsDir: unavailable("server-only", "the server's directory of project folders"),
      importHidden: impl("host/config.mjs"),
      importNodeBuiltin: impl("host/config.mjs"),
      importOptionalModule: impl("host/config.mjs"),
      isAuthEnforced: unavailable("server-only", "reads the server's auth settings"),
      isAutomaticStorageCleanupEnabled: impl("host/config.mjs"),
      isCloudProfileEnv: unavailable("server-only", "reads the server's deployment profile"),
      isCreditModelAllowed: unavailable("server-only", "reads the server's credit settings"),
      isServerEnvOnlySetting: unavailable("server-only", "reads the server's auth settings"),
      isSharedServer: impl("host/config.mjs"),
      loadPackageAssetBytes: unavailable("server-only", "reads package files from the server's disk instead of the packageAssets capability"),
      loadPackageAssetJson: impl("host/config.mjs"),
      managedWorkspaceKey: unavailable("server-only", "names a server workspace"),
      mayUseServerCredential: impl("host/config.mjs"),
      oauthGrantMaxAgeMs: unavailable("server-only", "reads the server's OAuth grant settings"),
      packageManifestSchema: guest("@nodetool-ai/config"),
      redactPrivateKeys: guest("@nodetool-ai/config"),
      redactTraceText: guest("@nodetool-ai/config"),
      registerUserCredentialKey: impl("host/config.mjs"),
      resolvePackageAssetPath: unavailable("server-only", "resolves package files on the server's disk instead of the packageAssets capability"),
      runtimeLocations: unavailable("server-only", "the server's runtime install directories"),
      safeProcessEnv: impl("host/config.mjs"),
      setLogHook: impl("host/config.mjs"),
      settingCatalog: guest("@nodetool-ai/config"),
      settingDefinition: guest("@nodetool-ai/config"),
      signupGrantCredits: unavailable("server-only", "reads the server's credit settings"),
      workspaceStorageKind: unavailable("server-only", "reads the server's workspace settings")
    }
  },

  "@nodetool-ai/kernel": {
    provider: "shims/kernel.cjs",
    exports: {
      BoundedHandle: tsKernel,
      DEFAULT_MAX_ITERATIONS: impl("shims/kernel.cjs"),
      DEFAULT_MESSAGE_BUFFER_LIMIT: tsKernel,
      Graph: tsKernel,
      MAX_ITERATIONS_LIMIT: impl("shims/kernel.cjs"),
      MessageStream: tsKernel,
      WorkflowRunner: tsKernel,
      mergeDerivedSlots: tsKernel,
      rewriteBypassedNodes: tsKernel,
      validateSubstituteOutputs: tsKernel,
      withExplicitNodeFlags: tsKernel
    }
  },

  // Node builtins with a guest implementation.
  "node:fs": {
    provider: "host/fs.mjs",
    exports: {
      accessSync: impl("host/fs.mjs"),
      chmodSync: pure("file modes are not part of the files capability"),
      constants: impl("host/fs.mjs"),
      copyFileSync: impl("host/fs.mjs"),
      createReadStream: pure("file streams are not part of the files capability"),
      createWriteStream: pure("file streams are not part of the files capability"),
      default: impl("host/fs.mjs"),
      existsSync: impl("host/fs.mjs"),
      lstatSync: impl("host/fs.mjs"),
      mkdirSync: impl("host/fs.mjs"),
      promises: impl("host/fs.mjs"),
      readFile: impl("host/fs.mjs"),
      readFileSync: impl("host/fs.mjs"),
      readdirSync: impl("host/fs.mjs"),
      realpathSync: impl("host/fs.mjs"),
      rmSync: impl("host/fs.mjs"),
      statSync: impl("host/fs.mjs"),
      unlink: impl("host/fs.mjs"),
      unlinkSync: impl("host/fs.mjs"),
      watch: unavailable("server-only", "watches the host file system"),
      writeFile: impl("host/fs.mjs"),
      writeFileSync: impl("host/fs.mjs")
    },
    rest: pure("not part of the files capability")
  },
  "node:fs/promises": {
    provider: "host/fs-promises.mjs",
    exports: Object.fromEntries(
      ["access", "copyFile", "default", "lstat", "mkdir", "mkdtemp", "open", "readFile", "readdir", "realpath", "rename", "rm", "stat", "unlink", "writeFile"]
        .map((name) => [name, impl("host/fs-promises.mjs")])
        .concat([["statfs", unavailable("server-only", "reads free space on the server's disks")]])
    )
  },
  "node:path": {
    provider: "host/path.mjs",
    exports: Object.fromEntries(
      ["basename", "default", "dirname", "extname", "isAbsolute", "join", "normalize", "parse", "posix", "relative", "resolve", "sep"]
        .map((name) => [name, impl("host/path.mjs")])
    ),
    rest: pure("not implemented by guest/host/path.mjs")
  },
  "node:os": {
    provider: "host/os.mjs",
    exports: {
      arch: pure("not implemented by guest/host/os.mjs"),
      default: impl("host/os.mjs"),
      endianness: impl("host/os.mjs"),
      homedir: impl("host/os.mjs"),
      hostname: impl("host/os.mjs"),
      platform: impl("host/os.mjs"),
      release: pure("not implemented by guest/host/os.mjs"),
      tmpdir: impl("host/os.mjs")
    },
    rest: pure("not implemented by guest/host/os.mjs")
  },
  "node:url": {
    provider: "host/url.mjs",
    exports: {
      URL: impl("host/url.mjs"),
      default: impl("host/url.mjs"),
      fileURLToPath: impl("host/url.mjs"),
      pathToFileURL: impl("host/url.mjs")
    },
    rest: pure("not implemented by guest/host/url.mjs")
  },
  "node:process": {
    provider: "host/process.mjs",
    exports: { default: impl("host/process.mjs") },
    rest: pure("not implemented by guest/host/process.mjs")
  },
  "node:timers": { provider: "host/timers.mjs", exports: {} },
  "node:crypto": {
    provider: "shims/crypto.cjs",
    wrap: true,
    exports: {
      createCipheriv: impl("host/crypto.mjs"),
      createDecipheriv: impl("host/crypto.mjs"),
      createHash: impl("host/crypto.mjs"),
      createHmac: impl("host/crypto.mjs"),
      default: impl("host/crypto.mjs"),
      pbkdf2Sync: impl("host/crypto.mjs"),
      randomBytes: impl("host/crypto.mjs"),
      randomInt: impl("host/crypto.mjs"),
      randomUUID: impl("host/crypto.mjs"),
      timingSafeEqual: impl("host/crypto.mjs")
    }
  },
  "node:async_hooks": {
    whole: unavailable("server-only", "AsyncLocalStorage, which the models package uses only for database transactions")
  },
  "node:buffer": {
    provider: { package: "buffer/" },
    wrap: true,
    exports: { Buffer: guest("buffer") }
  },

  // Node builtins without a guest implementation.
  "node:child_process": { whole: unavailable("host-binary", "starts host processes") },
  "node:cluster": { whole: unavailable("server-only", "forks server processes") },
  "node:dns": { whole: unavailable("server-only", "performs direct DNS lookups") },
  "node:diagnostics_channel": { whole: pure("Node's diagnostics channels") },
  "node:events": {
    provider: "shims/events.cjs",
    wrap: true,
    exports: {
      EventEmitter: impl("host/events.mjs"),
      default: impl("host/events.mjs")
    }
  },
  "node:http": { whole: unavailable("server-only", "opens network servers and sockets") },
  "node:https": { whole: unavailable("server-only", "opens network servers and sockets") },
  "node:module": { whole: unavailable("server-only", "Node's module loader") },
  "node:net": { whole: unavailable("server-only", "opens network servers and sockets") },
  "node:readline": { whole: unavailable("host-binary", "reads the output of a host program line by line") },
  "node:perf_hooks": { whole: pure("Node's perf_hooks module, not the global performance the guest has") },
  "node:sqlite": {
    provider: "host/node-sqlite.mjs",
    wrap: true,
    exports: {
      DatabaseSync: impl("host/node-sqlite.mjs")
    }
  },
  "node:stream": {
    provider: "shims/stream.cjs",
    wrap: true,
    exports: {
      Duplex: impl("host/stream.mjs"),
      PassThrough: impl("host/stream.mjs"),
      Readable: impl("host/stream.mjs"),
      Stream: impl("host/stream.mjs"),
      Transform: impl("host/stream.mjs"),
      Writable: impl("host/stream.mjs"),
      default: impl("host/stream.mjs"),
      finished: impl("host/stream.mjs"),
      pipeline: impl("host/stream.mjs")
    }
  },
  "node:stream/promises": {
    provider: "host/stream-promises.mjs",
    wrap: true,
    exports: {}
  },
  "node:stream/web": {
    provider: "env/streams.mjs",
    wrap: true,
    exports: {
      ReadableStream: impl("env/streams.mjs")
    }
  },
  "node:string_decoder": { whole: pure("Node's StringDecoder") },
  "node:timers/promises": {
    provider: "host/timers-promises.mjs",
    wrap: true,
    exports: {
      setImmediate: impl("host/timers-promises.mjs"),
      setTimeout: impl("host/timers-promises.mjs")
    }
  },
  "node:tls": { whole: unavailable("server-only", "opens network servers and sockets") },
  "node:tty": { whole: pure("terminal queries") },
  "node:util": { whole: pure("Node's util module") },
  "node:v8": { whole: pure("V8 serialization") },
  "node:worker_threads": { whole: unavailable("server-only", "starts worker threads") },
  "node:zlib": {
    provider: "host/zlib.mjs",
    wrap: true,
    exports: {
      crc32: impl("host/zlib.mjs"),
      default: impl("host/zlib.mjs"),
      deflateSync: impl("host/zlib.mjs"),
      gunzipSync: impl("host/zlib.mjs")
    }
  },

  // Packages a host capability provides.
  "@nodetool-ai/agents": {
    provider: "host/agents.mjs",
    wrap: true,
    exports: {
      TOOL_CALL_ID_FIELD: guest("packages/agents/src/tools/subtask-fields.ts"),
      Tool: guest("packages/agents/src/tools/base-tool.ts"),
      agentActivityReporter: guest("packages/agents/src/capabilities/agent-activity.ts"),
      gateFromContext: guest("packages/agents/src/capabilities/gate-from-context.ts"),
      gateLegacyTools: guest("packages/agents/src/capabilities/legacy-tools.ts"),
      getBuiltinTools: impl("host/agents.mjs"),
      getMediaTools: impl("host/agents.mjs")
    }
  },
  "@nodetool-ai/agents/js-sandbox": {
    provider: "host/sandbox.mjs",
    wrap: true,
    exports: {
      mergeCapabilityFacades: guest("packages/agents/src/codeact/nodetool-api-modules.ts"),
      prepareNodetoolModules: guest("packages/agents/src/codeact/nodetool-api-modules.ts"),
      runInSandbox: impl("host/sandbox.mjs")
    }
  },
  "@nodetool-ai/gpu/node": {
    provider: "host/gpu-node.mjs",
    wrap: true,
    exports: {
      compositeImageLayers: impl("host/gpu-node.mjs"),
      createNodeGPUContext: impl("host/gpu-node.mjs"),
      getNodeGPUDevice: impl("host/gpu-node.mjs")
    }
  },
  "sqlite-vec": { provider: "host/sqlite-vec.mjs", wrap: true, exports: { load: impl("host/sqlite-vec.mjs") } },
  "file-type": {
    provider: "shims/file-type.mjs",
    wrap: true,
    exports: {
      fileTypeFromBuffer: guest("file-type/core"),
      fileTypeFromFile: impl("shims/file-type.mjs")
    }
  },
  "@napi-rs/canvas": {
    provider: "host/canvas.mjs",
    wrap: true,
    exports: { createCanvas: impl("host/canvas.mjs"), loadImage: impl("host/canvas.mjs") }
  },

  // Server packages the guest does not load.
  "@nodetool-ai/asset-services": {
    whole: unavailable("server-only", "keeps asset files in the server's project folders"),
    subpaths: true
  },
  "@nodetool-ai/config/app-binary-runtime": {
    whole: unavailable("host-binary", "finds and installs Blender and Chrome on the server")
  },

  "@nodetool-ai/huggingface": {
    whole: unavailable("server-only", "downloads into the server's Hugging Face cache"),
    subpaths: true
  },

  // Packages QuickJS cannot load: native addons, WebAssembly and launchers
  // for host processes.
  sharp: { whole: unavailable("native-addon", "the libvips addon, which the image nodes replace with the native image adapter"), subpaths: true },
  webgpu: { whole: unavailable("native-addon", "Dawn, which the gpu capability replaces"), subpaths: true },
  playwright: { whole: unavailable("host-binary", "launches a browser"), subpaths: true },
  "playwright-core": { whole: unavailable("host-binary", "launches a browser"), subpaths: true },
  "@hyzyla/pdfium": { whole: unavailable("native-addon", "the PDFium WebAssembly build"), subpaths: true },
  "onnxruntime-node": { whole: unavailable("native-addon", "the ONNX Runtime addon"), subpaths: true },
  "onnxruntime-web": { whole: unavailable("native-addon", "the ONNX Runtime WebAssembly build"), subpaths: true },
  "@huggingface/transformers": { whole: unavailable("native-addon", "runs models on ONNX Runtime"), subpaths: true },
  "node-llama-cpp": { whole: unavailable("native-addon", "the llama.cpp addon"), subpaths: true },
  canvas: { whole: unavailable("native-addon", "the Cairo addon, not the @napi-rs/canvas the guest provides"), subpaths: true },
  fsevents: { whole: unavailable("native-addon", "the macOS file events addon"), subpaths: true },
  keytar: { whole: unavailable("native-addon", "the OS keychain addon"), subpaths: true }
};

/**
 * Node types whose reach of an unavailable export is known not to happen in
 * the native runner, with the exports and the reason. The admission check
 * ignores exactly these; the build fails when one is no longer reached.
 */
export const NODE_EXCEPTIONS = {
  "nodetool.workflows.subgraph.Subgraph": {
    exports: ["@nodetool-ai/kernel.Graph", "@nodetool-ai/kernel.WorkflowRunner", "@nodetool-ai/kernel.withExplicitNodeFlags"],
    note: "the C++ kernel runs Subgraph nodes itself (src/kernel/runner.cpp), not the TypeScript body"
  },
  "nodetool.workflows.workflow_node.Workflow": {
    exports: ["@nodetool-ai/kernel.Graph", "@nodetool-ai/kernel.WorkflowRunner", "@nodetool-ai/kernel.withExplicitNodeFlags"],
    note: "the C++ kernel runs Workflow nodes itself (src/kernel/runner.cpp, subgraph.cpp), not the TypeScript body"
  },
  "nodetool.workflows.app_node.App": {
    exports: ["@nodetool-ai/kernel.Graph", "@nodetool-ai/kernel.WorkflowRunner", "@nodetool-ai/kernel.withExplicitNodeFlags"],
    note: "the C++ kernel runs App nodes itself (src/kernel/runner.cpp, subgraph.cpp), not the TypeScript body"
  },
  "nodetool.model3d.Boolean3D": {
    exports: ["node:module.createRequire"],
    note: "guest/host/plugins.mjs strips the Node branch of manifold-3d/manifold.js at bundle time and loads manifold.wasm from __host.bundleAssets"
  },
  "nodetool.timeline.RenderTimeline": {
    exports: [
      "@nodetool-ai/config.getNodetoolCacheDir",
      "@nodetool-ai/config.loadPackageAssetBytes",
      "@nodetool-ai/config.runtimeLocations",
      "@nodetool-ai/config/app-binary-runtime.installedAppBinary",
      "node:child_process.execFileSync",
      "node:child_process.spawn",
      "node:fs.chmodSync",
      "node:fs.createReadStream",
      "node:fs.createWriteStream",
      "node:http.createServer",
      "node:os.arch",
      "node:tty.isatty",
      "node:worker_threads.*"
    ],
    note: "reached on optional paths: the browser renderer and its Chrome launcher, PNG-sequence output and Google Fonts downloads. " +
      "The native runner renders through host media (NODETOOL_TIMELINE_RENDERER=node), which the media tests run"
  }
};

/**
 * The harness registry — the machine-readable inventory behind
 * harness-first engineering (docs/HARNESS_FIRST.md).
 *
 * Two lists, one invariant:
 *
 *  - HARNESSES: every headless, agent-drivable way to exercise a NodeTool
 *    surface — validate it, run it, replay interactions against it, or score
 *    a model driving it. A harness with a `selfcheck` can prove its surface
 *    still works with no target, no key, and no human: that's what
 *    `nodetool harness gate` runs.
 *  - SURFACES: every product surface a user (or agent) can touch. Each names
 *    the harnesses that cover it and the code paths that belong to it, or
 *    carries a `gap` note saying why nothing covers it yet and what a
 *    harness for it would look like.
 *
 * The invariant — no surface without a harness or a documented gap — is
 * enforced two ways: `nodetool harness audit` reports it (exit 1 with
 * `--strict` on any gap), and tests/harness-registry.test.ts fails the build
 * on an undocumented one. Shipping a new surface means adding it here, which
 * means either pointing at its harness or writing down the debt.
 *
 * The `paths` on each surface are what make the registry executable:
 * `nodetool harness gate` maps a diff onto surfaces by path prefix and runs
 * the selfchecks of every harness covering a touched surface. The gate — not
 * the author — selects the checks.
 */

import { computeAffected, type PackageInfo } from "../affected/affected.js";
import { isGlobalGateFile } from "./changed-files.js";

export type HarnessKind = "static" | "execution" | "eval" | "meta";

export type HarnessCapability =
  | "json" // machine-readable report (--json or JSON file output)
  | "watch" // re-run on save with a verdict diff
  | "supervise" // agent/LLM on the failure path (--supervise / interactive)
  | "interact" // scripted interaction sequences
  | "browser" // real-browser surface (Playwright)
  | "no-db" // can run hermetically, no database
  | "gated:pr" // wired into CI as a pass/fail gate on every pull request
  | "gated:nightly"; // wired into CI as a pass/fail gate on a nightly schedule only

interface HarnessSelfcheck {
  /** Keyless, deterministic, target-free invocation from the repo root. */
  command: string;
  /**
   * "cheap" runs in the default gate; "expensive" (multi-minute: bundle
   * staging, image builds) needs `--expensive`.
   */
  cost: "cheap" | "expensive";
  /**
   * True when the command is only workspace test-suite runs (`npm run test
   * --workspace=...`) that `npm run test:affected` already runs in full for
   * the same diff. Set only when that holds for every path of every covering
   * surface: a suite in a workspace the diff does not make affected, or in
   * `web`/`electron` (related tests only), is not redundant. The registry test
   * derives this from the real workspace graph and fails on drift.
   */
  suiteOnly?: boolean;
}

export interface HarnessEntry {
  id: string;
  title: string;
  /** Canonical invocation, copy-pasteable from the repo root. */
  command: string;
  kind: HarnessKind;
  capabilities: HarnessCapability[];
  /** Server-side agent tool exposing the same check, when one exists. */
  agentTool?: string;
  /** Where the harness is documented (repo-relative). */
  docs: string;
  /**
   * How the gate exercises this harness without a target. Absent when every
   * invocation needs a target, a key, or a model (the gate then lists the
   * harness as "manual" for its touched surfaces).
   */
  selfcheck?: HarnessSelfcheck;
}

export interface SurfaceEntry {
  id: string;
  title: string;
  /** Harness ids that cover this surface. */
  harnesses: string[];
  /**
   * Repo-relative path prefixes owned by this surface. A changed file
   * matching any prefix means the diff touches the surface. Overlaps are
   * fine — one file can touch several surfaces.
   */
  paths: string[];
  /**
   * Required when `harnesses` is empty: why the surface is uncovered and
   * what a harness for it would look like. An empty list without a gap note
   * fails the registry test.
   */
  gap?: string;
}

/**
 * The pure suites behind the script↔storyboard link and the guided creation
 * flows. One constant because the entry's `command` and its `selfcheck` must
 * not drift: a selfcheck that runs less than the command it stands for reports
 * green on code it never executed.
 *
 * Vitest and Jest both take these positional arguments as file-path filters.
 */
const SCRIPT_STORYBOARD_LINK_SUITES =
  "npm run test --workspace=packages/protocol -- script-link shot-prompt " +
  "render-record creative-scenes screenplay-authoring api-schemas-storyboards && " +
  "npm run test --workspace=packages/timeline -- script-link linked storyboard && " +
  "npm run test --workspace=packages/execution -- linked-timeline-validate && " +
  "npm run test --workspace=web -- src/lib/storyboard src/components/setup";

/**
 * The Workflow flow's pure suites (PRD § 11): the plan schema and the plan→graph
 * builder in protocol, the shipped inspiration chips built against the real node
 * registry, the plan-to-graph case's grading, and the browser flow's steps and
 * tools. One constant so the entry's `command` and its `selfcheck` cannot drift.
 */
const WORKFLOW_PLAN_SUITES =
  "npm run test --workspace=packages/protocol -- workflow && " +
  "npm run test --workspace=packages/base-nodes -- workflow-plan-chips && " +
  "npm run test --workspace=packages/agents -- app-build-workflow-plan && " +
  "npm run test --workspace=web -- src/components/setup/workflow src/hooks/workflow src/lib/tools/builtin/__tests__/workflowSetupTools";

/**
 * Native game performance commands: the tick bench on real games, the capture
 * and tick budgets, and the exported-play frame benchmark. The perf suite plays
 * a deliberately slow player that each `--fail-on-budget` overrun must catch.
 */
const GAME_PERF_SUITES =
  "npm run test --workspace=packages/cli-game -- game-command-bench-cli game-command-benchmark game-command-capture-budget game-command-perf && " +
  "npm run test --workspace=packages/game-renderer -- perf frame-budget";

/** Native game schemas, simulation, renderer, graph, and persistence checks. */
const GAME_FLOW_SUITES =
  "npm run test --workspace=packages/protocol -- game && " +
  "npm run test --workspace=packages/base-nodes -- game-graph-chips && " +
  "npm run test --workspace=packages/game-nodes && " +
  "npm run test --workspace=packages/game-runtime && " +
  "npm run test --workspace=packages/game-renderer && " +
  "npm run test --workspace=packages/websocket -- trpc-games trpc-game-asset-browser gameDraftHistory style-presets && " +
  "npm run test --workspace=packages/agents -- game && " +
  "npm run test --workspace=packages/cli-game -- game-command && " +
  "npm run test --workspace=web -- src/stores/game src/components/game src/components/setup/game src/hooks/game";

/**
 * Durable generation recovery without a provider call. These suites exercise
 * acceptance and lease fencing, explicit FAL queue binding, receipt ordering,
 * lifecycle persistence, and signed inbox deduplication against local fakes.
 */
const GENERATION_RECOVERY_SUITES =
  "npm run test --workspace=packages/models -- durable-generation prediction-generations schema-parity migration-schema-parity && " +
  "npm run test --workspace=packages/execution -- durable-generation-lifecycle generation-recovery-worker generation-attachment-recovery fal-output-decoder fal-media-shape-parity && " +
  "npm run test --workspace=packages/runtime -- generation-acceptance-order generation-receipt-binding fal-queue && " +
  "npm run test --workspace=packages/websocket -- fal-webhook generation-recovery-media";

/**
 * The AtlasCloud callback suites: the Ed25519 ingress route's verification and
 * dispatch, the pending-prediction registry, and the submit/wait wiring that
 * decides whether a run waits for a callback or polls. One constant so the
 * entry's `command` and its `selfcheck` cannot drift.
 */
const ATLASCLOUD_CALLBACK_SUITES =
  "npm run test --workspace=packages/runtime -- atlascloud-webhook && " +
  "npm run test --workspace=packages/websocket -- atlascloud-webhook";

/**
 * The provider sidecar of the native apps (packages/sidecar/README.md):
 * its unit suites with a fake daemon, the bundle, and the bundle check that
 * fails on a native addon or a package that owns data (rules R1 and R4). The
 * loopback suite needs a built nodetool-daemon and stays manual.
 */
const SIDECAR_CHECKS =
  "npm run test --workspace=packages/sidecar && " +
  "npm run bundle --workspace=packages/sidecar && " +
  "npm run check:bundle --workspace=packages/sidecar";

/**
 * The 3D-clip suites: the render session `model3d` layers draw through in the
 * browser, the headless pre-pass that draws them for
 * `preview_timeline_frame`, and the blockout path (a set built from
 * primitives, a free camera, keyed camera moves, a clay frame). One constant
 * so the entry's `command` and its `selfcheck` cannot drift.
 *
 * Vitest takes these positional arguments as file-path filters.
 */
const TIMELINE_MODEL3D_SUITES =
  "npm run test --workspace=packages/video-nodes -- model3d-render && " +
  "npm run test --workspace=packages/timeline -- ops.model3dCamera && " +
  "npm run test --workspace=packages/agents -- timeline-model3d-frames timeline-blockout-path";

/**
 * A trimmed imported source receives a candidate edit, keeps its active take
 * inactive until the explicit promotion, then restores it with one undo. The
 * package test exercises the headless contract and the web test drives the
 * live TimelineStore path through its agent handler.
 */
const TIMELINE_NATIVE_MEDIA_EDITING_SUITES =
  "npm run test --workspace=packages/timeline -- extension && " +
  "npm run test --workspace=packages/runtime -- video-extension && " +
  "npm run test --workspace=packages/websocket -- video-extension-inference && " +
  "npm run test --workspace=packages/agents -- timeline-headless-media-parity timeline-tool-contracts timeline-generative-edit timeline-tool-loop && " +
  "npm run test --workspace=web -- useTimelineAgentBridge timelineTools nativeMediaEditingAcceptance nativeMediaEditingPreview timelineExtension useTimelineExtension ExtendClipPanel" +
  " && npm run test --workspace=packages/websocket -- generation-recovery-media";

/**
 * The SVG and audio editor agent tools: the headless `svg-tools` and
 * `audio-tools` bridges with a golden transcript per eval case, and the browser
 * side of the same `ui_svg_*` / `ui_audio_*` contracts (tool parsing, the live
 * editor handlers, the shared effect catalog). One constant so the entry's
 * `command` and its `selfcheck` cannot drift.
 */
const ASSET_EDITOR_TOOL_SUITES =
  "npm run test --workspace=packages/agents -- svg-tool-loop audio-tool-loop && " +
  "npm run test --workspace=web -- svgTools audioTools audioAgentOps audioEffects AudioSampleEditor SvgSurface AudioSurface";

/**
 * The mobile document harness: a scripted agent drives mobile's own
 * `ui_storyboard_*` tools, agent bridge, document store, and `resources.*`
 * backend over an in-memory server, and the saved board is checked against the
 * protocol's storyboard schema. It lives in the agents suite because `mobile/`
 * is not a root workspace.
 */
/**
 * The library search harness (docs/plans/library-search.md, D29): the index,
 * the indexer and its extractors, and the retrieval eval, on SQLite and on
 * PGlite with the production PostgreSQL migrations. No model and no network.
 */
const LIBRARY_SEARCH_SUITES =
  "npm run test --workspace=packages/search-services && " +
  "npm run test --workspace=packages/agents -- capabilities-search && " +
  "npm run test --workspace=packages/websocket -- search-enricher search-indexer trpc-search";

const MOBILE_DOCUMENT_TOOL_SUITES =
  "npm run test --workspace=packages/agents -- mobile-storyboard-tool-loop";

/**
 * Both ends of every Electron IPC channel: preload invokes against main
 * handlers, sends against listeners, subscriptions against emitters, read from
 * source so no `electron` mock can hide a missing end.
 */
const ELECTRON_IPC_SURFACE_SUITES = "npm run test --workspace=electron -- ipc.surface";

/**
 * The audio-driven-motion suites: `bake_audio_animation`'s own arithmetic
 * (the two clock hops, the envelope/beats curve shapes) plus the end-to-end
 * demonstration that bakes a beat-synced pulse onto a clip that already
 * carries a hand-authored preset and checks the two compose by multiplying
 * rather than one replacing the other. One constant so the entry's `command`
 * and its `selfcheck` cannot drift.
 */
const TIMELINE_AUDIO_DRIVE_SUITES =
  "npm run test --workspace=packages/agents -- timeline-audio-drive-demo capabilities-bake-audio-animation";

/**
 * The generated-matte suites: the pure helpers a clip's own cutout is written
 * and re-selected through, the way the scene model resolves one into a luma
 * keyhole, `isolate_subject`'s document state machine (with a fake runner —
 * the provider is never called), the op/bridge parity for
 * `set_generated_matte`, and the HTTP door the inspector posts to. One
 * constant so the entry's `command` and its `selfcheck` cannot drift.
 *
 * Vitest takes these positional arguments as file-path filters.
 */
const TIMELINE_GENERATED_MATTE_SUITES =
  "npm run test --workspace=packages/timeline -- generatedMatte && " +
  "npm run test --workspace=packages/agents -- capabilities-isolate-subject timeline-op-parity && " +
  "npm run test --workspace=packages/websocket -- timeline-isolate-subject-route";

/**
 * The per-capability contract suites. One constant because the entry's
 * `command` and its `selfcheck` must not drift — a selfcheck that runs less
 * than the command it stands for reports green on code it never executed.
 *
 * The arguments are vitest path filters, so a suite whose filename matches
 * none of them is not run however well it is written: `timeline-video-flow`
 * is named explicitly for that reason.
 */
const CAPABILITY_SUITES =
  "npm run test --workspace=packages/agents -- capabilities capability " +
  "mcp-tools memory-tools workflow-version-tools nodetool-api-workflows " +
  "sandbox-package-docs sandbox-package-listing browser-tools " +
  "media-read-bytes timelines-op-input timeline-video-flow game-asset-pipeline";

/**
 * The pure derivations behind the graph-resource nodes plus the node suites
 * that drive them, in dependency order (design §7). One constant because the
 * entry's `command` and its `selfcheck` must not drift: a selfcheck that runs
 * less than the command it stands for reports green on code it never executed.
 *
 * The arguments are vitest path filters, so a suite whose filename matches
 * none of them is not run however well it is written.
 */
const GRAPH_RESOURCES_SUITES =
  "npm run test --workspace=packages/storyboard && " +
  "npm run test --workspace=packages/timeline -- derive && " +
  "npm run test --workspace=packages/protocol -- script-fill game-slot-prompt && " +
  "npm run test --workspace=packages/game-nodes && " +
  "npm run test --workspace=packages/core-nodes -- entity-nodes && " +
  "npm run test --workspace=packages/video-nodes -- storyboard-nodes script-nodes";

/**
 * Jest suites for the web feature areas outside the graph canvas. Each
 * positional argument is a Jest path pattern; together they select the related
 * component, store, hook and server-state tests for one surface. One constant
 * per surface so the entry's `command` and its `selfcheck` cannot drift.
 */
const WEB_CHAT_SUITES =
  "npm run test --workspace=web -- src/components/chat/ src/__tests__/components/chat/ " +
  "src/core/chat/ src/hooks/chat/ src/lib/chat/ stores/__tests__/GlobalChatStore " +
  "stores/__tests__/CanvasChatDockStore stores/__tests__/ChatDraftStore serverState/__tests__/useThreadVersions";
const WEB_LIBRARY_SUITES =
  "npm run test --workspace=web -- src/components/assets/ src/components/asset_viewer/ " +
  "src/components/collections/ src/components/workflows/ stores/__tests__/AssetStore " +
  "stores/__tests__/AssetGridStore stores/__tests__/CollectionStore.test stores/__tests__/RecentAssetsStore " +
  "stores/__tests__/WorkflowAssetStore " +
  "stores/__tests__/FavoriteWorkflowsStore serverState/__tests__/useAsset";
const WEB_MODELS_SUITES =
  "npm run test --workspace=web -- src/components/hugging_face/ src/components/model_menu/ " +
  "src/components/provider_onboarding/ stores/__tests__/Model stores/__tests__/HfCacheStatusStore " +
  "stores/__tests__/ProviderOnboardingStore stores/__tests__/ProviderCallFailureStore " +
  "stores/__tests__/UnavailableModelStore hooks/__tests__/useProviders hooks/__tests__/useModelsByProvider " +
  "serverState/__tests__/checkHfCacheStatus";
const WEB_SETTINGS_SUITES =
  "npm run test --workspace=web -- src/components/settings/ src/components/menus/ src/components/costs/ " +
  "src/components/workers/ src/components/packages/ src/components/sharing/ stores/__tests__/SecretsStore " +
  "stores/__tests__/SettingsStore stores/__tests__/RemoteSettingStore stores/__tests__/PacksStore " +
  "stores/__tests__/NodePacksStore stores/__tests__/OptionalNodePacksStore stores/__tests__/RuntimePackage " +
  "stores/__tests__/WorkflowShareDialogStore hooks/__tests__/useSecrets hooks/__tests__/useApiKeyValidation";
const WEB_PROJECT_FILES_SUITES =
  "npm run test --workspace=web -- src/components/projects/ src/components/workspaces/ " +
  "src/components/textEditor/ stores/__tests__/DocumentDraftStore stores/__tests__/SidebarDocumentActionsStore " +
  "stores/__tests__/AssetStore.projectFolders serverState/__tests__/useAssetUploadProject";
const CANVAS_SUITES =
  "npm run test --workspace=packages/canvas-core && " +
  "npm run test --workspace=packages/canvas-stage && " +
  "node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/pi-roam-canvas.test.mjs " +
  "scripts/__tests__/setup-pi-roam-canvas.test.mjs && npm run test --workspace=web -- creative_canvas";
const PI_EDITOR_SUITES =
  "node scripts/run-vitest.mjs run --config vitest.config.ts " +
  "scripts/__tests__/pi-roam-editors.test.mjs scripts/__tests__/pi-roam-history.test.mjs";
const EDITOR_PACKAGE_SUITES =
  "npm run check:editor-boundaries && " +
  "node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/editor-wasm-assets.test.mjs && " +
  "npm run test --workspace=packages/editor-host-memory --workspace=packages/editor-host-server && " +
  "npm run test --workspace=packages/websocket -- document-backend-conformance && " +
  "npm run test --workspace=web -- editor_host/jsScript jsScriptTools webEditorHost";
const PACKED_EDITOR_BROWSER = "npm run test:editor:packed";
const WEB_DOCUMENTS_SUITES =
  "npm run test --workspace=packages/document-editor && npm run test --workspace=web -- src/editor_host/document/ " +
  "workspace/__tests__/TextDocumentEditor stores/__tests__/DocumentProposalStore " +
  "serverState/__tests__/useTextDocumentVersions serverState/__tests__/useTextDocumentTransfer";
const WEB_CLOUD_WINDOW_SUITES =
  "npm run test --workspace=web -- src/lib/cloud/ useCloudWindow stores/__tests__/CloudSyncStatusStore " +
  "cloudWindow && npm run test --workspace=electron -- cloudWindow";
const WEB_TIMELINE_BLOCKOUT_SUITES =
  "npm run test --workspace=web -- model3dFreeCamera model3dSet useBlockoutReference blockoutRequest";

/**
 * The trigger scheduler, its cron rules and polling, the triggers router, the
 * trigger nodes and `nodetool triggers`. One constant so the entry's `command` and its `selfcheck`
 * cannot drift.
 */
const TRIGGER_SUITES =
  "npm run test --workspace=packages/websocket -- trigger- triggers-router && " +
  "npm run test --workspace=packages/nodes-utils -- cron-schedule && " +
  "npm run test --workspace=packages/automation-nodes -- schedule-trigger trigger-entry trigger-fixes && " +
  "npm run test --workspace=packages/cli-workflow -- triggers-command";

const LEAN_SERVER_PACKAGES = [
  "cli", "pack-core", "pack-manager", "sandbox-runtime", "server-feature-packs",
  "database-postgres", "database-sqlite", "document-processing", "execution-core",
  "models-core", "nodes-core", "provider-anthropic",
  "runtime-core", "security-core", "server-core", "server-feature-sandbox",
  "server-features", "server-minimal"
];
const NATIVE_UI_PYTHON = process.platform === "win32" ? "py -3" : "python3";
const NATIVE_UI_DESIGN_CHECK =
  `${NATIVE_UI_PYTHON} native/ui_primitives/tools/check_design.py --strict && ` +
  `${NATIVE_UI_PYTHON} native/ui_primitives/tools/check_dependencies.py && ` +
  `${NATIVE_UI_PYTHON} native/ui_primitives/tools/check_performance.py`;

const LEAN_SERVER_CHECK =
  `npm run test ${LEAN_SERVER_PACKAGES.map(name => `--workspace=packages/${name}`).join(" ")} && ` +
  "node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/minimal-dependency-guard.test.mjs && " +
  "node scripts/generate-minimal-feature-catalog.mjs --check";

const CLI_COMMAND_PACKAGES = [
  "cli-admin", "cli-apps", "cli-chat", "cli-common", "cli-execution",
  "cli-game", "cli-local", "cli-mcp", "cli-models", "cli-providers",
  "cli-script", "cli-server", "cli-sketch", "cli-timeline", "cli-workflow"
];

export const HARNESSES: HarnessEntry[] = [
  { id: "preset-compilation", title: "Preset compilation across model families", command: "npm run test --workspace=packages/presets -- compile-all", kind: "execution", capabilities: ["gated:pr"], docs: "packages/presets/README.md", selfcheck: { command: "npm run test --workspace=packages/presets -- compile-all", cost: "cheap" } },
  {
    id: "preset-ejection",
    title: "Preset workflow ejection",
    command: "npm run test --workspace=packages/cli-execution -- preset-ejection",
    kind: "execution",
    capabilities: ["gated:pr"],
    docs: "packages/presets/README.md",
    selfcheck: { command: "npm run test --workspace=packages/cli-execution -- preset-ejection", cost: "cheap", suiteOnly: true }
  },
  ...CLI_COMMAND_PACKAGES.map((name): HarnessEntry => ({
    id: `${name}-module`,
    title: `Command package ${name}`,
    command: `npm run test --workspace=packages/${name} -- --passWithNoTests=false`,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § nodetool harness",
    selfcheck: { command: `npm run test --workspace=packages/${name} -- --passWithNoTests=false`, cost: "cheap", suiteOnly: true }
  })),
  {
    id: "runtime-install",
    title: "Runtime installer shared by the desktop app and the CLI",
    command: "npm run test --workspace=packages/runtime-install",
    kind: "execution",
    capabilities: [],
    docs: "packages/runtime-install/README.md",
    selfcheck: { command: "npm run test --workspace=packages/runtime-install", cost: "cheap", suiteOnly: true }
  },
  {
    id: "cli-harness-commands",
    title: "Harness and evaluation command module",
    command: "npm run test --workspace=packages/cli-harness",
    kind: "execution",
    capabilities: [],
    docs: "packages/cli-harness/README.md",
    selfcheck: { command: "npm run test --workspace=packages/cli-harness", cost: "cheap", suiteOnly: true }
  },
  {
    id: "lean-server",
    title: "Minimal execution host and selected features",
    command: LEAN_SERVER_CHECK,
    kind: "execution",
    capabilities: ["gated:pr"],
    docs: "packages/server-minimal/README.md",
    selfcheck: { command: LEAN_SERVER_CHECK, cost: "cheap" }
  },
  {
    id: "lean-server-packed",
    title: "Clean packed minimal server consumer",
    command: "npm run test:minimal:packed",
    kind: "execution",
    capabilities: [],
    docs: "packages/server-minimal/README.md",
    selfcheck: { command: "npm run test:minimal:packed", cost: "expensive" }
  },
  {
    id: "validate",
    title: "Static workflow check",
    command: "nodetool validate <id|file.json|file.ts>",
    kind: "static",
    capabilities: ["json", "no-db", "gated:pr"],
    agentTool: "validate_workflow",
    docs: "docs/harnesses.md § nodetool validate",
    selfcheck: { command: "npm run validate:examples", cost: "cheap" }
  },
  {
    id: "debug",
    title: "Workflow debug harness (server + browser surfaces)",
    command: "nodetool debug <id|file> [--browser --trace --watch --supervise]",
    kind: "execution",
    capabilities: ["json", "watch", "supervise", "browser", "gated:nightly"],
    agentTool: "debug_workflow",
    docs: "docs/harnesses.md § nodetool debug",
    selfcheck: { command: "npm run examples:smoke", cost: "expensive" }
  },
  {
    id: "reliability-ring0",
    title:
      "Reliability Ring 0 (golden journeys on the kernel, strict lifecycle)",
    command: "npm run reliability:ring0",
    kind: "execution",
    capabilities: ["gated:pr"],
    docs: "docs/harnesses.md § nodetool reliability",
    selfcheck: { command: "npm run reliability:ring0", cost: "cheap" }
  },
  {
    id: "node-run",
    title: "Single-node harness",
    command: "nodetool node run <type> --props '{...}' [--no-secrets]",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "docs/harnesses.md § nodetool node run",
    selfcheck: {
      command:
        'npm run dev:nodetool -- node run nodetool.text.Concat --props \'{"a":"harness-","b":"gate"}\' --no-secrets',
      cost: "cheap"
    }
  },
  {
    id: "blender",
    title: "Blender headless render (nodetool.blender.* nodes)",
    command:
      "nodetool node run nodetool.blender.RenderImage --props '<fixture>'",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "docs/blender-headless-integration-design.md",
    selfcheck: {
      // Renders the checked-in triangle fixture through the real Blender.
      // Expensive on purpose: Blender startup plus a render, and it needs
      // the Blender binary, so the default gate skips it without --expensive.
      command:
        'npm run dev:nodetool -- node run nodetool.blender.RenderImage --props "$(cat packages/blender-nodes/tests/fixtures/render-image-props.json)" --no-secrets',
      cost: "expensive"
    }
  },
  {
    id: "dsl-native-flow",
    title:
      "Native flow (call a node as a function, host backend + guest surface)",
    // No CLI command owns it: the public surface is the sandbox pack
    // @nodetool-ai/sandbox-flow, and the host side is internal to
    // packages/dsl. The checked-in suites are the headless surface — they call
    // nodes on the flow's own invoke path, stream both directions, and abort
    // mid-call, with no key, no database, and no server.
    command:
      "npm run test --workspace=packages/dsl -- flow-core flow-streaming flow-abort",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/dsl-native-flow-design.md",
    selfcheck: {
      command:
        "npm run test --workspace=packages/dsl -- flow-core flow-streaming flow-abort",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "app-runs",
    title: "Durable app operation and generation attachment check",
    command: "npm run test --workspace=packages/execution -- app-operation app-run-generation",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § App runs phase 1",
    selfcheck: {
      command: "npm run test --workspace=packages/execution -- app-operation app-run-generation",
      cost: "cheap"
    }
  },
  {
    id: "guest-access-walk",
    title: "Guest sign-in and route walk on the live server, in every auth mode",
    command: "npm run test --workspace=packages/websocket -- guest-",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Guest access walk",
    selfcheck: {
      command: "npm run test --workspace=packages/websocket -- guest-",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "app-session-route-walk",
    title: "Deployed app session token route walk on the live server",
    command: "npm run test --workspace=packages/websocket -- app-session-route-walk",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Deployed app session walk",
    selfcheck: {
      command: "npm run test --workspace=packages/websocket -- app-session-route-walk",
      cost: "cheap"
    }
  },
  {
    id: "public-app-browser",
    title: "Deployed app link opened and run by a logged-out browser",
    command: "npm run test:public-app --workspace=web",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Deployed app session walk"
  },
  {
    id: "run-traces",
    title: "Durable app trace, content policy and ancestry check",
    command: "npm run test --workspace=packages/execution --workspace=packages/runtime --workspace=packages/models --workspace=packages/websocket -- run-trace external-trace-privacy http-tracing",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Run traces phase 2",
    selfcheck: {
      command: "npm run test --workspace=packages/execution --workspace=packages/runtime --workspace=packages/models --workspace=packages/websocket -- run-trace external-trace-privacy http-tracing",
      cost: "cheap"
    }
  },
  {
    id: "app-debug",
    title: "Mini-app debug harness",
    command: "nodetool app debug <id|bundle.json> [--interact ... --no-run]",
    kind: "execution",
    capabilities: ["json", "interact", "no-db"],
    docs: "docs/harnesses.md § nodetool app debug",
    selfcheck: {
      // Ad Maker shows one step at a time, so the check walks both steps the
      // way a person does before it judges whether every run is reachable.
      command:
        "npm run dev:nodetool -- app debug packages/base-nodes/nodetool/examples/apps/ad-maker.app.json --no-run --interact '[{\"set\":{\"key\":\"step\",\"value\":\"settle-the-message\"}},{\"set\":{\"key\":\"step\",\"value\":\"direct-the-campaign-image\"}}]'",
      cost: "cheap"
    }
  },
  {
    id: "run-readers",
    title: "Run reader, debug history and CLI failure-path check",
    command: "npm run test --workspace=packages/execution --workspace=packages/models --workspace=packages/websocket --workspace=packages/agents --workspace=packages/cli-workflow --workspace=packages/cli-apps -- runs-phase3 app-debug-versioned-targets app-debug-workflow-inputs-phase3 app-debug-command capabilities-runs runs-command runs-integration run-readers job-find runs-trpc sandbox-api-coverage",
    kind: "execution",
    capabilities: ["json"],
    docs: "docs/harnesses.md § Run readers phase 3",
    selfcheck: {
      command: "npm run test --workspace=packages/execution --workspace=packages/models --workspace=packages/websocket --workspace=packages/agents --workspace=packages/cli-workflow --workspace=packages/cli-apps -- runs-phase3 app-debug-versioned-targets app-debug-workflow-inputs-phase3 app-debug-command capabilities-runs runs-command runs-integration run-readers job-find runs-trpc sandbox-api-coverage",
      cost: "cheap"
    }
  },
  {
    id: "browser-run-spans",
    title: "Browser run ownership, ancestry and restart check",
    command: "npm run test --workspace=packages/websocket -- browser-run-spans-phase4 browser-app-run-phase4 app-runs-workflow",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Run inspection phase 4",
    selfcheck: {
      command: "npm run test --workspace=packages/websocket -- browser-run-spans-phase4 browser-app-run-phase4 app-runs-workflow",
      cost: "cheap"
    }
  },
  {
    id: "run-inspection-ui",
    title: "Stored trace, activity replay and browser recorder check",
    command: "npm run test --workspace=web -- --runInBand --testPathPattern='browserRunTrace|browserWorkflowRunner|WorkflowRunner.test|TracePanel.test|TraceStore|useRuns|runTraceCache|appRunActivity|AgentActivityWidget|useWidgetRuntime|sketchPadWidget|workflowFormWidget|chatWidgets|mediaWidgets|buttonWidget|recorderWidgets|conditionalWidget|errorTraceReporting|ChatSurface.test|AskRunAgentButton|useAppRuntime|runJsScript.test'",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Run inspection phase 4",
    selfcheck: {
      command: "npm run test --workspace=web -- --runInBand --testPathPattern='browserRunTrace|browserWorkflowRunner|WorkflowRunner.test|TracePanel.test|TraceStore|useRuns|runTraceCache|appRunActivity|AgentActivityWidget|useWidgetRuntime|sketchPadWidget|workflowFormWidget|chatWidgets|mediaWidgets|buttonWidget|recorderWidgets|conditionalWidget|errorTraceReporting|ChatSurface.test|AskRunAgentButton|useAppRuntime|runJsScript.test'",
      cost: "cheap"
    }
  },
  {
    id: "run-inspection-browser",
    title: "Browser action ancestry and Trace/Logs reload journey",
    command: "npm run test:journeys --workspace=web -- run-observability.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Run inspection phase 4"
  },
  {
    id: "app-instance-history",
    title: "Instance management, pinned versions and history projection check",
    command: "npm run test --workspace=packages/models --workspace=packages/execution --workspace=packages/websocket -- app-instance run-list-app-metadata runs-phase3 app-operation",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § App instances and history phase 5",
    selfcheck: {
      command: "npm run test --workspace=packages/models --workspace=packages/execution --workspace=packages/websocket -- app-instance run-list-app-metadata runs-phase3 app-operation",
      cost: "cheap"
    }
  },
  {
    id: "app-instance-history-ui",
    title: "Instance tabs, management cache and app host check",
    command: "npm run test --workspace=web -- --runInBand --testPathPattern='WorkspaceTabsStore|useAppInstances|useAppInstance|ApplicationSurface|ApplicationRunView|AppRuntimeView|AppRunHistory|useAppRuntime'",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § App instances and history phase 5",
    selfcheck: {
      command: "npm run test --workspace=web -- --runInBand --testPathPattern='WorkspaceTabsStore|useAppInstances|useAppInstance|ApplicationSurface|ApplicationRunView|AppRuntimeView|AppRunHistory|useAppRuntime'",
      cost: "cheap"
    }
  },
  {
    id: "app-instance-history-browser",
    title: "Independent app instances and read-only historical results journey",
    command: "npm run test:journeys --workspace=web -- app-instances.spec.ts run-observability.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § App instances and history phase 5"
  },
  {
    id: "web-chat-ui",
    title: "Chat panel, thread runtime and chat stores check",
    command: WEB_CHAT_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_CHAT_SUITES, cost: "cheap" }
  },
  {
    id: "web-chat-browser",
    title: "Chat history, streamed reply and phone layout journeys",
    command: "npm run test:journeys --workspace=web -- chat.spec.ts mobile-chat.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "web-library-ui",
    title: "Asset browser, collections and workflow library check",
    command: WEB_LIBRARY_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_LIBRARY_SUITES, cost: "cheap" }
  },
  {
    id: "web-library-browser",
    title: "Workflow library and asset browser journey",
    command: "npm run test:journeys --workspace=web -- library.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "web-models-ui",
    title: "Model menu, Hugging Face downloads and provider onboarding check",
    command: WEB_MODELS_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_MODELS_SUITES, cost: "cheap" }
  },
  {
    id: "web-settings-ui",
    title: "Settings, secrets, costs, workers and node packs check",
    command: WEB_SETTINGS_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_SETTINGS_SUITES, cost: "cheap" }
  },
  {
    id: "web-project-files-ui",
    title: "Projects, workspace file tree and text editor check",
    command: WEB_PROJECT_FILES_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_PROJECT_FILES_SUITES, cost: "cheap" }
  },
  {
    id: "creative-canvas",
    title: "Shared canvas geometry, Pi Roam plugin boundaries and the web canvas",
    command: CANVAS_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: CANVAS_SUITES, cost: "cheap" }
  },
  {
    id: "creative-canvas-browser",
    title: "Creative Canvas browser parity journeys",
    command: "npm run test:journeys --workspace=web -- creative-canvas-parity.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "pi-roam-editors",
    title: "Pi Roam editor history, offline installs and facet builds",
    command: PI_EDITOR_SUITES,
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: PI_EDITOR_SUITES, cost: "cheap" }
  },
  {
    id: "editor-packages",
    title: "Editor import boundaries, document host conformance and web integration",
    command: EDITOR_PACKAGE_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: EDITOR_PACKAGE_SUITES, cost: "cheap" }
  },
  {
    id: "packed-editor-browser",
    title: "Isolated browser installs of the UI, hosts and editors",
    command: PACKED_EDITOR_BROWSER,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: PACKED_EDITOR_BROWSER, cost: "expensive" }
  },
  {
    id: "web-documents-ui",
    title: "Document editor: Markdown codec, embeds, outline, versions and proposals check",
    command: WEB_DOCUMENTS_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_DOCUMENTS_SUITES, cost: "cheap" }
  },
  {
    id: "web-cloud-window-ui",
    title: "Desktop cloud window drafts, send pacing and workspace file receive check",
    command: WEB_CLOUD_WINDOW_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_CLOUD_WINDOW_SUITES, cost: "cheap" }
  },
  {
    id: "web-timeline-blockout-ui",
    title: "Timeline blockout inspector, free camera and reference request check",
    command: WEB_TIMELINE_BLOCKOUT_SUITES,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: WEB_TIMELINE_BLOCKOUT_SUITES, cost: "cheap" }
  },
  {
    id: "triggers",
    title: "Workflow triggers: scheduler, cron rules, polling, router and trigger nodes",
    command: TRIGGER_SUITES,
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § Web feature suites",
    selfcheck: { command: TRIGGER_SUITES, cost: "cheap" }
  },
  {
    id: "mini-app-browser",
    title: "Mini app run, App Builder save, phone fit and accessibility journeys",
    command:
      "npm run test:journeys --workspace=web -- mini-app.spec.ts recipe-builder.spec.ts mobile-example-app.spec.ts accessibility.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "native-game-browser",
    title: "Native game editor review, docking, 3D editor and scene music journeys",
    command:
      "npm run test:journeys --workspace=web -- native-game-editor.spec.ts native-game3d-editor.spec.ts native-game-audio.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "effects-gallery-browser",
    title: "Effects gallery: apply an effect and find it in the gallery and Generations",
    command: "npm run test:journeys --workspace=web -- effects-gallery.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "web-shell-browser",
    title: "First run on a phone, Help dialog, Create view and agent task list journeys",
    command:
      "npm run test:journeys --workspace=web -- first-run-phone.spec.ts help-dialog.spec.ts create-view.spec.ts agent-task-list.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "web-project-files-browser",
    title: "Project files, generated files, text file and Home creation journeys",
    command:
      "npm run test:journeys --workspace=web -- project-files.spec.ts project-generate.spec.ts text-file.spec.ts home-creation.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "storyboard-browser",
    title: "Storyboard design, phone layout and scene clip journeys",
    command:
      "npm run test:journeys --workspace=web -- storyboard-design.spec.ts storyboard-mobile.spec.ts storyboard-scene-clip.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "web-editor-browser",
    title: "Graph editor, canvas selection, subgraph and phone editor journeys",
    command:
      "npm run test:journeys --workspace=web -- editor.spec.ts canvas-selection.spec.ts subgraph.spec.ts mobile-editor.spec.ts",
    kind: "execution",
    capabilities: ["browser"],
    docs: "docs/harnesses.md § Web feature suites"
  },
  {
    id: "app-build",
    title: "Mini-app build harness (spec→plan→author→check→run→judge)",
    command: "nodetool app build <prompt|spec.json> -p <provider> -m <model>",
    kind: "execution",
    capabilities: ["json", "watch", "supervise", "gated:pr"],
    docs: "docs/harnesses.md § nodetool app build",
    selfcheck: {
      // The suite's three keyless cases: two scripted app authors and the
      // Workflow flow's plan-to-graph case, all on the real kernel with the
      // provider constructed but never called — the same invocation the
      // Quality Gate's app-build leg runs. `workflow-plan-to-graph` is graded
      // on what its built graph produced, not only on whether it validated
      // (PRD R6), so a plan that wires into a graph that runs and returns
      // nothing fails here.
      command:
        "npm run dev:nodetool -- eval app-build --cases greeting-card,draft-then-publish,workflow-plan-to-graph -p ollama -m none --no-find-model --min-success 1",
      cost: "cheap"
    }
  },
  {
    id: "timeline-validate",
    title: "Timeline static check",
    command: "nodetool timeline validate <id|file.json>",
    kind: "static",
    capabilities: ["json", "no-db"],
    agentTool: "validate_timeline",
    docs: "docs/harnesses.md § nodetool timeline validate / debug",
    selfcheck: {
      // The validator's own rule suites plus the harness host that drives it.
      // Keyless and target-free: every case is a document literal, so this is
      // the check a diff under `packages/execution/src/timeline-debug/` or
      // `packages/timeline/` earns.
      command:
        "npm run test --workspace=packages/execution -- timeline- linked-timeline-validate && " +
        "npm run test --workspace=packages/cli-timeline -- tests/timeline-harness.test.ts",
      cost: "cheap"
    }
  },
  {
    id: "timeline-debug",
    title: "Timeline edit-session replay",
    command: "nodetool timeline debug <id|file.json> --interact '[...]'",
    kind: "execution",
    capabilities: ["json", "interact", "no-db"],
    docs: "docs/harnesses.md § nodetool timeline validate / debug"
  },
  {
    id: "timeline-render",
    title: "Timeline GPU render (video, stills or contact sheet)",
    command:
      "nodetool timeline render <id|file.json> [--stills] [--sheet [columns]] [--only <clips>] [--frames <spec>] [--scale <n>]",
    kind: "execution",
    capabilities: ["json", "no-db"],
    agentTool: "render_timeline",
    docs: "docs/harnesses.md § nodetool timeline render",
    selfcheck: {
      // Frame selection, preview scale and zero-area layers through the real
      // GPU compositor. Skips with a reason when there is no WebGPU adapter.
      command:
        "npm run test --workspace=packages/video-nodes -- timeline-render-frames.gpu timeline-contact-sheet && " +
        "npm run test --workspace=packages/cli-timeline -- timeline-render timeline-command",
      cost: "cheap"
    }
  },
  {
    id: "timeline-preflight",
    title: "Timeline export preflight (GPU adapter and encoder on this machine)",
    command: "nodetool timeline preflight [--json]",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "docs/cli.md § Headless Linux rendering",
    selfcheck: {
      // Renders the built-in text-and-shape timeline through the real
      // compositor and encoder from the built CLI. Needs a WebGPU adapter,
      // which the CI image provides with lavapipe.
      command:
        "npm run test --workspace=packages/cli-timeline -- timeline-preflight && " +
        "npm run dev:nodetool -- timeline preflight --json",
      cost: "cheap"
    }
  },
  {
    id: "timeline-preview",
    title: "Timeline and storyboard web preview server (headless review)",
    command: "nodetool timeline preview <id|file.json> [--host <host>] [--port <port>] [--json]",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "docs/harnesses.md § nodetool timeline preview",
    selfcheck: {
      // Routes, caching, token and asset allowlist against a fake renderer.
      command: "npm run test --workspace=packages/cli-timeline -- timeline-preview",
      cost: "cheap"
    }
  },
  {
    id: "timeline-score",
    title: "Timeline craft scorecard (agent output vs. shipped showcase examples)",
    command:
      "nodetool timeline score <id|file.json> [--json] [--min-score <n>] [--sheet <out.png>]",
    kind: "static",
    capabilities: ["json", "no-db"],
    docs: "docs/harnesses.md § nodetool timeline score",
    selfcheck: {
      // Deterministic: the metrics/formula core, plus the reference band
      // computed from the shipped examples at test time — no model, no key.
      command:
        "npm run test --workspace=packages/execution -- timeline-score && " +
        "npm run test --workspace=packages/cli-timeline -- timeline-score",
      cost: "cheap"
    }
  },
  {
    id: "serein-timeline-repro",
    title: "Serein timeline motion frame reproduction",
    command: "npm run test --workspace=packages/agents -- timeline-serein-gaps-frames",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "demo/benchmarks/serein/EVAL.md",
    selfcheck: {
      command: "npm run test --workspace=packages/agents -- timeline-serein-gaps-frames",
      cost: "cheap"
    }
  },
  {
    id: "timeline-versions",
    title: "Timeline version history (snapshot, restore, validate the restore)",
    command:
      "nodetool timeline versions list|show|create|restore|delete <id> [<version>]",
    kind: "execution",
    capabilities: ["json"],
    agentTool: "restore_timeline_version",
    docs: "docs/harnesses.md § nodetool timeline versions"
  },
  {
    id: "timeline-model3d",
    title:
      "3D clips on the timeline (render session, headless preview frames, blockout camera)",
    // No CLI command owns it: a 3D layer is drawn by the browser preview and,
    // on the server, by the headless pre-pass behind `preview_timeline_frame`.
    // The checked-in suites are the headless surface — the session's pure
    // parts and the pre-pass's grouping, fallback and layer report, with no
    // key, no database and no server. The Chromium half of the render suite
    // skips without Chrome, as it did before the timeline used it.
    command: TIMELINE_MODEL3D_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    agentTool: "preview_timeline_frame",
    docs: "docs/harnesses.md § 3D clips in preview_timeline_frame",
    selfcheck: { command: TIMELINE_MODEL3D_SUITES, cost: "cheap" }
  },
  {
    id: "timeline-native-media-editing",
    title: "Native media editing (candidate take, apply, undo)",
    command: TIMELINE_NATIVE_MEDIA_EDITING_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    agentTool: "ui_timeline_generatively_edit_clip",
    docs: "docs/native-media-editing/prd.md § 9",
    selfcheck: { command: TIMELINE_NATIVE_MEDIA_EDITING_SUITES, cost: "cheap" }
  },
  {
    id: "asset-editor-tools",
    title: "SVG and audio editor agent tools (ui_svg_*, ui_audio_*)",
    command: ASSET_EDITOR_TOOL_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    agentTool: "ui_audio_edit",
    docs: "packages/agents/docs/evals.md § Tool-loop eval suites",
    selfcheck: { command: ASSET_EDITOR_TOOL_SUITES, cost: "cheap" }
  },
  {
    id: "library-search",
    title: "Library search (index, indexer, extractors, retrieval eval, search tools)",
    command: LIBRARY_SEARCH_SUITES,
    kind: "execution",
    capabilities: ["no-db"],
    agentTool: "search",
    docs: "packages/search-services/README.md",
    selfcheck: { command: LIBRARY_SEARCH_SUITES, cost: "cheap" }
  },
  {
    id: "mobile-document-tools",
    title: "Mobile storyboard agent tools (ui_storyboard_* over the document store)",
    command: MOBILE_DOCUMENT_TOOL_SUITES,
    kind: "execution",
    capabilities: ["interact", "no-db"],
    docs: "mobile/ARCHITECTURE.md § Documents",
    selfcheck: { command: MOBILE_DOCUMENT_TOOL_SUITES, cost: "cheap" }
  },
  {
    id: "electron-ipc-surface",
    title: "Electron IPC surface (preload channels against main handlers)",
    command: ELECTRON_IPC_SURFACE_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    docs: "electron/src/AGENTS.md § Tests",
    selfcheck: { command: ELECTRON_IPC_SURFACE_SUITES, cost: "cheap" }
  },
  {
    id: "timeline-audio-drive",
    title:
      "Audio-driven clip motion (bake_audio_animation → the animation fold)",
    // No CLI command owns it: the surface is the `bake_audio_animation`
    // capability plus the compose rule it depends on in the animation engine
    // (`scale: "multiply"` in `ANIMATED_PROPERTY_FOLD` — a baked curve must
    // drive a clip alongside a hand-authored preset, not replace it). The
    // checked-in suites are the headless surface: the bake's own arithmetic
    // (the two clock hops, envelope vs. beats curve shapes) plus the product
    // demonstration that bakes a beat-synced pulse onto a clip already
    // carrying a `pop` entrance, samples the result through
    // `resolveAnimatedLayerProps`, and confirms it in rendered pixels.
    command: TIMELINE_AUDIO_DRIVE_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    agentTool: "bake_audio_animation",
    docs: "docs/harnesses.md § Audio-driven timeline motion",
    selfcheck: {
      command: TIMELINE_AUDIO_DRIVE_SUITES,
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "timeline-generated-matte",
    title: "Generated mattes (isolate_subject → the clip's own luma keyhole)",
    // No CLI command owns it: the surface is the `isolate_subject` capability,
    // the `set_generated_matte` op both hosts write the knobs through, and the
    // scene model that resolves the result into a keyhole. The provider is
    // never called — the capability takes its runner as a dependency, and the
    // checked-in suites drive it with a fake one, so what is actually asserted
    // is the document: which matte is current, what status it carries, and
    // that a failed regenerate leaves the working one in place.
    command: TIMELINE_GENERATED_MATTE_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    agentTool: "isolate_subject",
    docs: "docs/harnesses.md § Generated mattes",
    selfcheck: { command: TIMELINE_GENERATED_MATTE_SUITES, cost: "cheap" }
  },
  {
    id: "sketch-validate",
    title: "Sketch static check",
    command: "nodetool sketch validate <id|file.json>",
    kind: "static",
    capabilities: ["json", "no-db"],
    agentTool: "validate_sketch",
    docs: "docs/harnesses.md § nodetool sketch validate / debug",
    selfcheck: {
      // The validator rules and report in execution, then the CLI wiring:
      // command registration, the validation renderer, and target resolution
      // for an id or a file.
      command:
        "npm run test --workspace=packages/execution -- sketch-debug && " +
        "npm run test --workspace=packages/cli-sketch -- sketch-command sketch-target",
      cost: "cheap"
    }
  },
  {
    id: "sketch-debug",
    title: "Sketch edit-session replay",
    command: "nodetool sketch debug <id|file.json> --interact '[...]'",
    kind: "execution",
    capabilities: ["json", "interact", "no-db"],
    docs: "docs/harnesses.md § nodetool sketch validate / debug",
    selfcheck: {
      // Interaction-script parsing and the validate/debug runners on
      // in-memory and on-disk documents.
      command: "npm run test --workspace=packages/cli-sketch -- sketch-harness",
      cost: "cheap"
    }
  },
  {
    id: "sketch-render",
    title: "Headless sketch renderer (PNG, layer, mask, PSD)",
    command: "nodetool sketch render <id|file.json> -o out.png [--format psd]",
    kind: "execution",
    capabilities: ["json", "no-db"],
    agentTool: "render_sketch",
    docs: "docs/harnesses.md § nodetool sketch render",
    selfcheck: {
      // The paint core (types, dependency hashing, raster ops, compositing)
      // the renderer draws with, the agent render capability, and the CLI
      // command that writes PNG and PSD files.
      command:
        "npm run test --workspace=packages/image-editor && " +
        "npm run test --workspace=packages/agents -- capabilities-sketch-render && " +
        "npm run test --workspace=packages/cli-sketch -- sketch-render-command",
      cost: "cheap"
    }
  },
  {
    id: "sketch-versions",
    title: "Sketch version history (snapshot, restore, validate the restore)",
    command:
      "nodetool sketch versions list|show|create|restore|delete <id> [<version>]",
    kind: "execution",
    capabilities: ["json"],
    agentTool: "restore_sketch_version",
    docs: "docs/harnesses.md § nodetool sketch versions",
    selfcheck: {
      // The agent version tools on an in-memory test database and the CLI
      // subcommands on a mocked client: no server, no keys.
      command:
        "npm run test --workspace=packages/agents -- sketch-version-tools && " +
        "npm run test --workspace=packages/cli-sketch -- sketch-versions-command",
      cost: "cheap"
    }
  },
  {
    id: "jsscript-validate",
    title: "JS script static check",
    command: "nodetool jsscript validate <id|file.json>",
    kind: "static",
    capabilities: ["json", "no-db"],
    agentTool: "validate_js_script",
    docs: "docs/harnesses.md § nodetool jsscript"
  },
  {
    id: "jsscript-run",
    title: "JS script single run (QuickJS sandbox)",
    command: "nodetool jsscript run <id|file.json> --inputs '{...}'",
    kind: "execution",
    capabilities: ["json", "no-db"],
    agentTool: "run_js_script",
    docs: "docs/harnesses.md § nodetool jsscript"
  },
  {
    id: "jsscript-test",
    title: "JS script saved-case regression run",
    command: "nodetool jsscript test <id|file.json>",
    kind: "execution",
    capabilities: ["json", "no-db"],
    agentTool: "test_js_script",
    docs: "docs/harnesses.md § nodetool jsscript",
    selfcheck: {
      // Three checked-in fixtures with deterministic cases: no network, no
      // secrets, no database. One sums a buffered list input; one reads the
      // numbers off `stream` from items the cases stage; one imports a shipped
      // sandbox pack, which resolves only when the CLI installs the catalog.
      command:
        "npm run dev:nodetool -- jsscript test packages/cli-script/tests/fixtures/js-script-sum.json && " +
        "npm run dev:nodetool -- jsscript test packages/cli-script/tests/fixtures/js-script-running-total.json && " +
        "npm run dev:nodetool -- jsscript test packages/cli-script/tests/fixtures/js-script-timeline-pack.json",
      cost: "cheap"
    }
  },
  {
    id: "jsscript-debug",
    title: "JS script edit-session replay",
    command: "nodetool jsscript debug <id|file.json> --interact '[...]'",
    kind: "execution",
    capabilities: ["json", "interact", "no-db"],
    docs: "docs/harnesses.md § nodetool jsscript"
  },
  {
    id: "jsscript-versions",
    title:
      "JS script version history (snapshot, restore, validate the restore)",
    command:
      "nodetool jsscript versions list|show|create|restore|delete <id> [<version>]",
    kind: "execution",
    capabilities: ["json"],
    docs: "docs/harnesses.md § nodetool jsscript"
  },
  {
    id: "eval",
    title:
      "Agent evaluation suites (graph-planner, graph-e2e, code-gen, task-planner, subtask, codeact, tool-loop variants, app-build)",
    command: "nodetool eval <suite> -p <provider> -m <model> [--min-success N]",
    kind: "eval",
    // workflow_dispatch only (.github/workflows/agent-eval.yml) — no PR or
    // schedule trigger, so this is not a `gated:*` harness.
    capabilities: ["json"],
    docs: "packages/agents/AGENTS.md"
  },
  {
    id: "chat-terminal",
    title: "Terminal chat (keyboard, viewport, sessions, approvals, transport)",
    command: "npm run test --workspace=packages/cli-chat -- tests/chat-app.test.ts tests/chat-media.test.ts tests/terminal-keyboard.test.ts tests/terminal-input.test.ts tests/terminal-mouse.test.ts tests/terminal-screen.test.ts tests/chat-prompts.test.ts tests/chat-sessions.test.ts tests/websocket-client.test.ts",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § nodetool chat",
    selfcheck: {
      command: "npm run test --workspace=packages/cli-chat -- tests/chat-app.test.ts tests/chat-media.test.ts tests/terminal-keyboard.test.ts tests/terminal-input.test.ts tests/terminal-mouse.test.ts tests/terminal-screen.test.ts tests/chat-prompts.test.ts tests/chat-sessions.test.ts tests/websocket-client.test.ts",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "chat-stdin",
    title: "Headless chat agent (piped stdin)",
    command: 'echo "<prompt>" | nodetool-chat -p <provider> -m <model>',
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § nodetool chat"
  },
  {
    id: "telegram-bridge",
    title: "Telegram messaging bridge (renderer, router, identity, adapter)",
    command: "nodetool telegram serve",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/telegram-bot-design.md",
    selfcheck: {
      // The bridge suites are hermetic (fake Bot API, fake socket, injected
      // clock) and include the dependency-cone test; the websocket files run
      // the identity routes, the shared link-code store, and the tRPC router.
      command:
        "npm run test --workspace=packages/telegram && npx vitest run tests/integrations-routes.test.ts tests/link-codes.test.ts tests/trpc-integrations.test.ts --root packages/websocket",
      cost: "cheap"
    }
  },
  {
    id: "backend-smoke",
    title: "Packaged-backend smoke (bundle staging + /health boot)",
    command: "npm run backend:smoke",
    kind: "meta",
    capabilities: ["gated:pr"],
    docs: "AGENTS.md § Common Pitfalls",
    selfcheck: { command: "npm run backend:smoke", cost: "expensive" }
  },
  {
    id: "packed-core-cli",
    title: "Core-only packed CLI install and execution smoke",
    command: "node scripts/smoke-packed-cli.mjs --core-only",
    kind: "meta",
    capabilities: ["gated:pr"],
    docs: "docs/harnesses.md § Packed CLI smoke",
    selfcheck: {
      command: "node scripts/smoke-packed-cli.mjs --core-only",
      cost: "expensive"
    }
  },
  {
    id: "release-pins",
    title: "Release catalog integrity, install measurement and packing order",
    command: "node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/pin-catalog.test.mjs scripts/__tests__/publish-packages.test.mjs scripts/__tests__/install-pins.test.mjs scripts/__tests__/staging-release.test.mjs scripts/__tests__/publish-tarballs.test.mjs scripts/__tests__/daemon-packages.test.mjs scripts/__tests__/daemon-notices.test.mjs scripts/__tests__/native-services.test.mjs scripts/__tests__/native-service-notices.test.mjs scripts/__tests__/guest-notices.test.mjs",
    kind: "meta",
    capabilities: ["gated:pr"],
    docs: "docs/harnesses.md § Release catalog pins",
    selfcheck: {
      command: "node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/pin-catalog.test.mjs scripts/__tests__/publish-packages.test.mjs scripts/__tests__/install-pins.test.mjs scripts/__tests__/staging-release.test.mjs scripts/__tests__/publish-tarballs.test.mjs scripts/__tests__/daemon-packages.test.mjs scripts/__tests__/daemon-notices.test.mjs scripts/__tests__/native-services.test.mjs scripts/__tests__/native-service-notices.test.mjs scripts/__tests__/guest-notices.test.mjs",
      cost: "cheap"
    }
  },
  {
    id: "docker-smoke",
    title: "Deploy-image smoke (build, boot, load app in a browser)",
    command: "node scripts/docker-smoke.mjs http://localhost:7777",
    kind: "meta",
    capabilities: ["browser", "gated:pr"],
    docs: "AGENTS.md § Common Pitfalls"
  },
  {
    id: "antigravity-install",
    title: "Managed Antigravity CLI download and provider discovery",
    command: "npm run test --workspace=packages/antigravity-cli",
    kind: "static",
    capabilities: ["no-db"],
    docs: "packages/antigravity-cli/README.md",
    selfcheck: {
      command: "npm run test --workspace=packages/antigravity-cli",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "lipsync-studio",
    title: "Lipsync studio consent and speech-to-video flow",
    command: "npm run test:journeys --workspace=web -- lipsync-studio.spec.ts",
    kind: "meta",
    capabilities: ["browser"],
    docs: "docs/presets.md",
    selfcheck: {
      command: "npm run test --workspace=web -- --runInBand --runTestsByPath src/stores/__tests__/LipsyncStudioStore.test.ts src/components/lipsync/__tests__/LipsyncStudio.test.tsx",
      cost: "cheap"
    }
  },
  {
    id: "provider-contract",
    title:
      "Provider contract probes (raw response fixtures + one live request per provider)",
    command: "npm run probe:providers [--json] [--out report.json]",
    kind: "meta",
    // Nightly-only (.github/workflows/provider-contract-probe.yml: schedule +
    // workflow_dispatch, no pull_request) — the offline selfcheck below is
    // exercised there, not on every PR.
    capabilities: ["json", "gated:nightly"],
    docs: "docs/provider-contract-probes.md",
    selfcheck: {
      // The offline half: every manifest entry decodes its checked-in raw
      // response, and every declared required field is removed once to prove
      // the check can fail. No key, no network.
      command:
        "npm run test --workspace=packages/runtime -- provider-contract-probes",
      cost: "cheap"
    }
  },
  {
    id: "compute-provider-lifecycle",
    title:
      "GPU worker lifecycle (provision, poll, reap) against a fake RunPod and Vast.ai API",
    command:
      "npm run test --workspace=packages/compute -- provider-lifecycle-harness",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § GPU worker and self-hosted rollout fixtures",
    selfcheck: {
      // The real WorkerManager, providers and HTTP transports against a
      // stateful fake of both provider APIs installed as `fetch`. Asserts the
      // exact provider calls; any unrouted call fails the case.
      command:
        "npm run test --workspace=packages/compute -- provider-lifecycle-harness",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "deploy-rollout",
    title: "Self-hosted Docker rollout (plan, apply) over a fake SSH host",
    command:
      "npm run test --workspace=packages/deploy -- self-hosted-rollout-harness",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § GPU worker and self-hosted rollout fixtures",
    selfcheck: {
      // DockerDeployer with the real SSHConnection, DockerRunGenerator and
      // StateManager; only the ssh2 transport is faked. Asserts the exact
      // command sequence a rollout sends over SSH.
      command:
        "npm run test --workspace=packages/deploy -- self-hosted-rollout-harness",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "affected",
    title: "Changed-file → workspace mapping",
    command: "nodetool affected [--base main]",
    kind: "meta",
    capabilities: ["json", "no-db"],
    docs: "docs/harnesses.md § nodetool affected"
  },
  {
    id: "packs-compile",
    title:
      "Sandbox npm module compiler (bundle, scan, probe, cache) and the shipped bridge packs",
    command: "nodetool packs compile [--json] [--force]",
    kind: "static",
    capabilities: ["json", "no-db"],
    docs: "docs/sandbox-package-design.md § Config-only modules from npm packages",
    selfcheck: {
      command: "npm run test --workspace=packages/sandbox-compiler",
      cost: "cheap"
    }
  },
  {
    id: "script-storyboard-link",
    title:
      "Script ↔ storyboard link (extract, scaffold, joint assemble, link validation)",
    // No CLI command owns the link: it is pure functions in protocol and
    // timeline plus the tools that call them. The checked-in suites are the
    // headless surface — they build a linked document and hand the assembled
    // timeline to the same validator `nodetool timeline validate` runs.
    //
    // The guided-creation-flow suites ride here too (PRD § 7.7): prompt
    // composition, scene ordering, staleness, the Director's scene output and
    // the P5 import parsers (`parseFdx`, `verifyImportedText`,
    // `parseShotlistCsv`) are pure functions on the same documents, and a diff
    // that touches one usually touches the link. `web/src/components/setup`
    // rides along because the flow steps are where those functions are wired:
    // an FDX import that stops reading back verbatim shows up there first.
    command: SCRIPT_STORYBOARD_LINK_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/script-storyboard-link/design.md § 6",
    selfcheck: {
      command: SCRIPT_STORYBOARD_LINK_SUITES,
      cost: "cheap"
    }
  },
  {
    id: "workflow-plan",
    title:
      "Workflow plan → graph (planner contract, builder, inspiration chips)",
    // No CLI command owns the planner: the surface is a plan on a workflow's
    // `settings.setup` and the graph it builds. The checked-in suites are the
    // headless surface — they build every shipped chip's plan against the real
    // node registry and hand the graph to the same validator
    // `validate_workflow` runs. What a graph *produces* is graded one harness
    // over, by the app-build suite's `workflow-plan-to-graph` case (PRD R6).
    command: WORKFLOW_PLAN_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/creation-flows/prd.md § 11",
    selfcheck: { command: WORKFLOW_PLAN_SUITES, cost: "cheap" }
  },
  {
    id: "game-flow",
    title: "Native game engine (validate, simulate, render, stage, persist)",
    command: GAME_FLOW_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/plans/builtin-game-engine-design.md",
    selfcheck: { command: GAME_FLOW_SUITES, cost: "cheap" }
  },
  {
    id: "game-perf",
    title: "Native game performance (tick bench, frame counters, exported frame time)",
    command: "nodetool game perf <game_file> --inputs <route.json> --fail-on-budget",
    kind: "execution",
    capabilities: ["json", "browser", "no-db"],
    docs: "docs/harnesses.md § Native game performance",
    selfcheck: { command: GAME_PERF_SUITES, cost: "cheap" }
  },
  {
    id: "game-preview",
    title: "Native game web preview server (play a game on a host with no display)",
    command: "nodetool game preview <game_file> [--assets-dir <dir>] [--host <host>] [--port <port>] [--json]",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "docs/harnesses.md § Native game pipeline",
    selfcheck: {
      // Rebuild on change, last good build on an invalid change, static
      // serving, path containment and the token, against a fake build.
      command: "npm run test --workspace=packages/cli-game -- game-preview",
      cost: "cheap"
    }
  },
  {
    id: "generations-preview",
    title: "Generations gallery server (review media outputs on a host with no display)",
    command: "nodetool generations preview [--status <s>] [--since <iso>] [--host <host>] [--port <port>] [--json]",
    kind: "execution",
    capabilities: ["json"],
    docs: "docs/harnesses.md § nodetool generations",
    selfcheck: {
      // Listing, the asset allowlist, byte ranges, error redaction and the
      // token, against a fake generation list.
      command: "npm run test --workspace=packages/cli-workflow -- generations-preview",
      cost: "cheap"
    }
  },
  {
    id: "capability-suites",
    title: "Agent capability suites (per-capability contract tests)",
    // No CLI command owns a capability: the surface is the wire name a guest
    // or a model calls. The checked-in suites are the headless surface, and
    // `packages/cli-harness/src/harness/capability-table.ts` says which suite covers
    // which capability — the audit fails on one that names none.
    command: CAPABILITY_SUITES,
    kind: "static",
    // Runs in CI as part of the whole-package `--filter=@nodetool-ai/agents`
    // leg, but no workflow names this filtered command specifically, so it
    // is not a `gated:*` harness by the substring-in-a-workflow rule.
    capabilities: ["no-db"],
    docs: "packages/agents/docs/capabilities.md § Capability coverage",
    selfcheck: {
      // `capabilities:check` re-derives the table from the live registry, so
      // a capability added without a mapping fails here rather than in review.
      command: "npm run capabilities:check && " + CAPABILITY_SUITES,
      cost: "cheap"
    }
  },
  {
    id: "generation-recovery",
    title: "Durable generation recovery (leases, FAL queue, and webhook inbox)",
    command: GENERATION_RECOVERY_SUITES,
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § Durable generation recovery selfcheck",
    selfcheck: { command: GENERATION_RECOVERY_SUITES, cost: "cheap" }
  },
  {
    id: "atlascloud-callbacks",
    title: "AtlasCloud prediction callbacks (Ed25519 ingress and the wait it settles)",
    command: ATLASCLOUD_CALLBACK_SUITES,
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/developer/providers/atlascloud.md § Prediction callbacks (webhooks)",
    selfcheck: { command: ATLASCLOUD_CALLBACK_SUITES, cost: "cheap" }
  },
  {
    id: "sidecar",
    title: "Provider sidecar of the native apps (tier 1 commands, bundle and dependency guard)",
    command: SIDECAR_CHECKS,
    kind: "static",
    capabilities: ["no-db"],
    docs: "packages/sidecar/README.md § Design rules",
    selfcheck: { command: SIDECAR_CHECKS, cost: "cheap" }
  },
  {
    id: "graph-resources",
    title:
      "Graph resources (recast, fill, retarget, slot prompts — pure suites plus fake-mode runs of the shipped examples)",
    // Two halves, and the second is what the first cannot claim. The suites
    // pin every derivation on fixtures; `fixtures:graph-resources` seeds a
    // scratch install with a template board, its approved cut and an entity
    // library, then runs the example graphs through `nodetool debug` on the
    // fake provider — no key, no network — and reads the result back out of
    // the database: E1's overlay has to come out filled on the exported
    // sequence, E4's retargets have to leave every clip's start and duration
    // where the approved cut put them, E3's export has to write every slot the
    // platformer manifest declares.
    command: `${GRAPH_RESOURCES_SUITES} && npm run fixtures:graph-resources`,
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § graph-resource fixtures",
    selfcheck: {
      command: `${GRAPH_RESOURCES_SUITES} && npm run fixtures:graph-resources`,
      cost: "cheap"
    }
  },
  {
    id: "jtbd",
    title: "Jobs to be done (end-to-end agent jobs, recorded for review)",
    command: "nodetool jtbd <list|run|optimize> [-p <provider> -m <model>]",
    kind: "eval",
    capabilities: ["json"],
    docs: "docs/harnesses.md § nodetool jtbd",
    selfcheck: {
      // Keyless: the catalogue's own invariants (every job states a purpose,
      // grades an outcome, and fails its checks on an untouched world) plus
      // the transcript capture the review step reads. No model is called.
      command:
        "npm run test --workspace=packages/agents -- jtbd-friction jtbd-transcript",
      cost: "cheap"
    }
  },
  {
    id: "comfy-templates",
    title: "Official ComfyUI template graph and example drift",
    command: "node scripts/comfy-templates/generate.mjs --check && node scripts/comfy-templates/ui-examples.mjs --check",
    kind: "static",
    capabilities: ["no-db", "gated:pr"],
    docs: "docs/comfyui.md § Bundled workflow templates",
    selfcheck: {
      command: "node scripts/comfy-templates/generate.mjs --check && node scripts/comfy-templates/ui-examples.mjs --check && node scripts/comfy-templates/gpu-catalog.mjs --check",
      cost: "cheap"
    }
  },
  {
    id: "provider-codegen",
    title: "Generated provider metadata drift (FAL and KIE fixture mode)",
    command: "npm run generate:fal:check && npm run generate:kie:check",
    kind: "static",
    capabilities: ["json", "no-db", "gated:pr"],
    docs: "AGENTS.md § Common Pitfalls",
    selfcheck: {
      command:
        "npm run generate:fal:check -- --strict && " +
        "npm run generate:kie:check -- --strict",
      cost: "cheap"
    }
  },
  {
    id: "node-catalog",
    title: "Node catalog ownership and metadata drift",
    command: "npm run check:node-catalog",
    kind: "static",
    capabilities: ["no-db", "gated:pr"],
    docs: "docs/cli-pack-system-plan.md § A1. The node catalog",
    selfcheck: {
      command: "npm run check:node-catalog && node scripts/run-vitest.mjs run --config vitest.config.ts scripts/__tests__/node-catalog.test.mjs scripts/__tests__/bump-version.test.mjs tools/oxlint/pack-boundaries/tests/no-direct-pack-imports.test.ts tools/oxlint/host-boundary/tests/no-ambient-host.test.ts",
      cost: "cheap"
    }
  },
  {
    id: "mutator",
    title: "Mutation testing (nodetool-mutator)",
    command: "npm run mutate -- --base origin/main packages/<name>/src",
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § npm run mutate",
    selfcheck: {
      // Parses and binds every site in the tool's own source through the
      // built CLI, without running a test.
      command: "npm run mutate -- --scan packages/mutator/src",
      cost: "cheap"
    }
  },
  {
    id: "recipes",
    title: "Recipe chains (shipped manifests, the app listing, the site pages)",
    // A recipe names shipped example workflows and stores no graph, so what
    // rots is a step whose example was renamed: the app drops the recipe from
    // its Examples listing and the site's page loses a workflow. Both readers
    // are checked — the resolver the app calls, and the generator the site
    // builds its pages and bundles with.
    command: "npx tsx marketing/scripts/generate-recipes.mjs --check",
    kind: "static",
    capabilities: ["no-db", "gated:pr"],
    docs: "docs/harnesses.md § Shipped recipes",
    selfcheck: {
      command:
        "npm run test --workspace=packages/websocket -- example-recipes && " +
        "npx tsx marketing/scripts/generate-recipes.mjs --check",
      cost: "cheap"
    }
  },
  {
    id: "repo-scripts",
    title: "Repo tooling scripts (test selection, validators, generators)",
    // The scripts a contributor and CI run from the repo root. Their pure
    // logic (test-affected's plan builder, the validators' rules) is pinned
    // by the suites under scripts/__tests__; a script with no suite is
    // covered only by the CI leg that runs it.
    command: "npm run test:scripts",
    kind: "meta",
    capabilities: ["json", "no-db"],
    docs: "AGENTS.md § Build, Lint & Test Commands",
    selfcheck: { command: "npm run test:scripts", cost: "cheap" }
  },
  {
    id: "workflow-contracts",
    title: "GitHub workflow contracts (release gates, scheduled agent routines)",
    // Parses the workflow YAML and pins the shape the release and agent
    // routines depend on, and unit-tests the scripts they call.
    command:
      "node --test .github/tests/docker-deploy.test.mjs .github/tests/agent-workflows.test.mjs",
    kind: "static",
    capabilities: ["no-db"],
    docs: ".github/workflows/README.md § Scheduled agent workflows",
    selfcheck: {
      command:
        "node --test .github/tests/docker-deploy.test.mjs .github/tests/agent-workflows.test.mjs",
      cost: "cheap"
    }
  },
  {
    id: "tutorial-rendering",
    title: "Tutorial render catalog, camera, and replay checks",
    command: "npm run test --workspace=demo",
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/plans/tutorial-focus-animation.md",
    selfcheck: {
      command: "npm run test --workspace=demo",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "harness-audit",
    title: "Harness coverage audit (this registry)",
    command: "nodetool harness audit [--strict]",
    kind: "meta",
    // Not run by name in any workflow today (the invariant it checks is
    // enforced by the registry test below, in the normal test:packages leg),
    // so it carries no `gated:*` tag under the substring-in-a-workflow rule.
    capabilities: ["json", "no-db"],
    docs: "docs/HARNESS_FIRST.md",
    selfcheck: {
      command:
        "npm run dev:nodetool -- harness audit && " +
        "npm run test --workspace=packages/cli-harness -- harness-registry.test.ts " +
        "harness-gate-cli.test.ts capability-coverage.test.ts",
      cost: "cheap"
    }
  },
  {
    id: "api-routes",
    title: "API server routes (Fastify HTTP + WebSocket)",
    command: "nodetool serve",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § nodetool serve",
    selfcheck: {
      // The websocket package's own suite: routes, the /ws runner, MCP tool
      // resolution, drain/shutdown. Multi-minute (255 files), so this stays
      // an --expensive selfcheck rather than the default gate.
      command: "npm run test --workspace=packages/websocket",
      cost: "expensive",
      suiteOnly: true
    }
  },
  {
    id: "api-access-control",
    title: "API access control (sharing, agent access, per-user tRPC routers)",
    command:
      "npm run test --workspace=packages/websocket -- trpc-document-sharing trpc-agent-access trpc-cloud-local trpc-bug-reports trpc-mcp-config trpc-project-folder-migration app-runs-phase1-api",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § nodetool serve",
    selfcheck: {
      // The router files that assert who may call what: an owner succeeds, a
      // collaborator, another user or no session is refused, and a share id
      // or token reaches only its own document. Seconds, against the
      // multi-minute full websocket suite of api-routes.
      command:
        "npm run test --workspace=packages/websocket -- trpc-document-sharing trpc-agent-access trpc-cloud-local trpc-bug-reports trpc-mcp-config trpc-project-folder-migration app-runs-phase1-api",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "data-models",
    title: "Data models (Drizzle ORM persistence layer)",
    command: "npm run test --workspace=packages/models",
    kind: "static",
    capabilities: ["no-db"],
    docs: "packages/models/AGENTS.md",
    selfcheck: {
      command: "npm run test --workspace=packages/models",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "analytics",
    title: "Product analytics (event schema, privacy validation, consent client)",
    command: "npm run test --workspace=packages/analytics",
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/analytics.md",
    selfcheck: {
      command: "npm run test --workspace=packages/analytics",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "project-folders",
    title: "Project folder lifecycle (create, rename on disk, copy and hard link, offline and restore)",
    command: "npm run test --workspace=packages/project-services -- project-folder-selfcheck",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "docs/project-folders/prd.md § Testing decisions",
    selfcheck: {
      command: "npm run test --workspace=packages/project-services -- project-folder-selfcheck",
      cost: "cheap",
      suiteOnly: true
    }
  },
  {
    id: "storage-and-security",
    title: "Storage, security, auth, and config packages",
    command:
      "npm run test --workspace=packages/storage && " +
      "npm run test --workspace=packages/security && " +
      "npm run test --workspace=packages/auth && " +
      "npm run test --workspace=packages/config",
    kind: "static",
    capabilities: ["no-db"],
    docs: "packages/AGENTS.md",
    selfcheck: {
      command:
        "npm run test --workspace=packages/storage && " +
        "npm run test --workspace=packages/security && " +
        "npm run test --workspace=packages/auth && " +
        "npm run test --workspace=packages/config",
      cost: "cheap"
    }
  },
  {
    id: "node-pack-parity",
    title:
      "Node-pack example-workflow parity (every shipped node covered by an example)",
    command:
      "npm test --workspace=@nodetool-ai/base-nodes -- parity example-workflows",
    kind: "static",
    // Runs in the quality-checks.yml typecheck leg (pull_request-triggered),
    // by this exact command.
    capabilities: ["no-db", "gated:pr"],
    docs: "packages/base-nodes/AGENTS.md",
    selfcheck: {
      command:
        "npm test --workspace=@nodetool-ai/base-nodes -- parity example-workflows",
      cost: "cheap"
    }
  },
  {
    id: "shared-services",
    title: "Shared service libraries (vector store, model pricing, presets)",
    command:
      "npm run test --workspace=packages/vectorstore && " +
      "npm run test --workspace=packages/model-pricing && " +
      "npm run test --workspace=packages/presets",
    kind: "static",
    capabilities: ["no-db"],
    docs: "packages/AGENTS.md",
    selfcheck: {
      command:
        "npm run test --workspace=packages/vectorstore && " +
        "npm run test --workspace=packages/model-pricing && " +
        "npm run test --workspace=packages/presets",
      cost: "cheap"
    }
  },
  {
    id: "execution-session-audit",
    title:
      "Execution session hydration audit (registry handed without a resolver)",
    command:
      "npm run test --workspace=packages/execution -- execution-session-hydration-audit",
    kind: "static",
    // No workflow names this test file by substring today (it runs inside
    // the whole-package `packages/execution` leg), so no `gated:*` tag.
    capabilities: ["no-db"],
    docs: "docs/HARNESS_FIRST.md",
    selfcheck: {
      command:
        "npm run test --workspace=packages/execution -- execution-session-hydration-audit",
      cost: "cheap"
    }
  },
  {
    id: "native-game-cpp",
    title: "Native C++ game documents and worker",
    command: "node scripts/check-native-game.mjs",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/game/README.md",
    selfcheck: { command: "node scripts/check-native-game.mjs", cost: "cheap" }
  },
  {
    id: "native-game-player",
    title: "Native game player rendering, capture, HUD, and audio",
    command: "node scripts/check-native-game-player.mjs",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/game/README.md",
    // Qt and a graphics device are provisioned by the dedicated native-game workflow.
    selfcheck: { command: "node scripts/check-native-game-player.mjs", cost: "expensive" }
  },
  {
    id: "native-game-service",
    title: "Native game authoring tools and CLI",
    command: "node scripts/check-native-game-service.mjs",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/game/README.md",
    selfcheck: { command: "node scripts/check-native-game-service.mjs", cost: "cheap" }
  },
  {
    id: "native-game-editor",
    title: "Native Qt game editor and shared transactions",
    command: "node scripts/check-native-game-editor.mjs",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/game/README.md",
    selfcheck: { command: "node scripts/check-native-game-editor.mjs", cost: "expensive" }
  },
  {
    id: "native-game-delivery",
    title: "Native game runtime installation and standalone export",
    command: "node scripts/check-native-game-delivery.mjs",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "native/game/README.md",
    selfcheck: { command: "node scripts/check-native-game-delivery.mjs", cost: "expensive" }
  },
  {
    id: "native-game-bench",
    title: "Native game simulation benchmark workloads",
    command: "node scripts/check-native-game-bench.mjs",
    kind: "execution",
    capabilities: ["no-db", "json"],
    docs: "native/game/README.md",
    selfcheck: { command: "node scripts/check-native-game-bench.mjs", cost: "cheap" }
  },
  {
    id: "native-game-cpp-browser",
    title: "Native browser installed export and closed static playback",
    command: "node scripts/check-native-game-browser.mjs",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "native/game/README.md",
    selfcheck: { command: "node scripts/check-native-game-browser.mjs", cost: "expensive" }
  },
  {
    id: "realtime-portable-spikes",
    title: "Realtime buffered audio and recording analysis preparation",
    command: "npm run test:affected:native -- --project realtime --all",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "native/realtime/README.md"
  },
  {
    id: "realtime-offline",
    title: "Realtime offline PNG/WAV export and native core",
    command: "node native/realtime/scripts/check.mjs",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "native/realtime/offline.md",
    selfcheck: {
      command: "node native/realtime/scripts/check.mjs",
      cost: "expensive"
    }
  },
  {
    id: "realtime-live-bench",
    title: "Realtime live session load profiles against the section 13 audio budget",
    command:
      "nodetool-realtime live bench <plan.json> --profile idle|busy|stall|swap --seconds <s> --null-audio --budget native/realtime/budgets/live-null.json",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "native/realtime/README.md"
  },
  {
    id: "realtime-browser-comparison",
    title: "Realtime C++/Wasm and TypeScript browser comparison",
    command: "node native/realtime/spike/browser/verify.mjs <candidate-directory> <native-executable>",
    kind: "execution",
    capabilities: ["browser", "no-db"],
    docs: "native/realtime/spike/browser/README.md"
  },
  {
    id: "realtime-browser-audio",
    title: "Realtime wasm32 AudioWorklet build and per-kernel audio parity (WP24)",
    command:
      "python3 native/realtime/wasm/build_audio_wasm.py --native-build native/realtime/build --out native/realtime/build/wp24/wasm && " +
      "node native/realtime/wasm/verify_audio_parity.mjs native/realtime/build/wp24/wasm native/realtime/build/nodetool-realtime",
    kind: "execution",
    capabilities: ["browser", "no-db"],
    docs: "native/realtime/audio.md"
  },
  {
    id: "realtime-compiler",
    title: "Pure realtime graph compiler and IR snapshots",
    command: "npm run test --workspace=packages/realtime-compiler",
    kind: "static",
    capabilities: ["no-db"],
    docs: "packages/realtime-compiler/README.md",
    selfcheck: { command: "npm run test --workspace=packages/realtime-compiler", cost: "cheap" }
  },
  {
    id: "realtime-audio-worklet-spike",
    title: "Realtime native and AudioWorklet offline parity spike",
    command:
      "node --test native/realtime/spike/audio-worklet/timing.test.mjs && " +
      "node native/realtime/spike/audio-worklet/build.mjs && " +
      "node native/realtime/spike/audio-worklet/verify.mjs",
    kind: "execution",
    capabilities: ["json", "browser", "no-db"],
    docs: "native/realtime/spike/audio-worklet/README.md"
  },
  {
    id: "native-graph-runner",
    title: "Native QuickJS graph runner",
    command: "node scripts/check-native-graph-runner.mjs",
    kind: "execution",
    capabilities: [],
    docs: "docs/harnesses.md § Native graph runner"
  },
  {
    id: "native-runtime",
    title: "Native services catalog/locator/process, native-runtime graph-runner client, and document-service runtime client",
    command:
      "npm run test --workspace=packages/native-runtime && " +
      "npm run test --workspace=packages/service-runtime && " +
      "npm run test --workspace=packages/native-services",
    kind: "execution",
    capabilities: ["no-db"],
    docs: "packages/native-runtime/README.md",
    selfcheck: {
      command:
        "npm run test --workspace=packages/native-runtime && " +
        "npm run test --workspace=packages/service-runtime && " +
        "npm run test --workspace=packages/native-services",
      cost: "cheap"
    }
  },
  {
    id: "native-host",
    title: "Flat native Host domain modules (core, net, qt-bridge, media-store, documents, rows, providers, secrets, settings)",
    command: "npm run test:affected:native",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/AGENTS.md"
  },
  {
    id: "native-guest-contract",
    title: "Native graph runner guest bundle against its module contract",
    command: "node native/graph-runner/guest/build.mjs native/graph-runner/build/contract-check/guest.js",
    kind: "static",
    capabilities: ["no-db"],
    docs: "docs/harnesses.md § Native graph runner guest contract",
    selfcheck: {
      command: "node native/graph-runner/guest/build.mjs native/graph-runner/build/contract-check/guest.js",
      cost: "cheap"
    }
  },
  {
    id: "native-node-editor",
    title: "Native workflow graph editor build and Qt tests",
    command: "node native/node-editor/scripts/check.mjs",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "docs/harnesses.md § Native node editor"
  },
  {
    id: "native-chat",
    title: "Native chat model, wire conformance and Qt Quick interactions",
    command: "node native/chat/scripts/check.mjs",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/chat/README.md"
  },
  {
    id: "native-ui-design",
    title: "Native UI presentation, dependency and performance contracts",
    command: NATIVE_UI_DESIGN_CHECK,
    kind: "static",
    capabilities: ["no-db"],
    docs: "native/ui_primitives/README.md",
    selfcheck: {
      command: NATIVE_UI_DESIGN_CHECK,
      cost: "cheap"
    }
  },
  {
    id: "native-ui-interactions",
    title: "Native UI control interactions and accessibility actions",
    command: "ctest --test-dir native/ui_primitives/build --output-on-failure",
    kind: "execution",
    capabilities: ["no-db", "interact"],
    docs: "native/ui_primitives/README.md"
  },
  // Native timeline checks need Qt and media build artifacts. Dedicated native
  // CI supplies them. The root gate lists these platform checks as manual work.
  {
    id: "native-timeline-bench",
    title: "Native timeline GPU preview bench (frame timing budget)",
    command:
      "native/timeline/build/nodetool-timeline native/timeline/fixtures/synthetic-8.json --bench --frames 600 --size 1920x1080 --budget native/timeline/budgets/m1a.json",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "native/timeline/README.md § Bench"
  },
  {
    id: "native-timeline-plan",
    title: "Native timeline frame plan vs the web scene model",
    command:
      "ctest --test-dir native/timeline/build && node native/timeline/scripts/plan-conformance.mjs --json && " +
      "node native/timeline/scripts/plan-conformance.mjs --examples --json",
    kind: "static",
    capabilities: ["json", "no-db"],
    docs: "native/timeline/README.md § Plan check"
  },
  {
    id: "native-timeline-media",
    title: "Native timeline media decode: frame numbers, colour vs timeline render, 4-track realtime bench",
    command:
      "node native/timeline/scripts/check-frame-numbers.mjs --json && " +
      "node native/timeline/scripts/compare-golden.mjs native/timeline/fixtures/video-colorbars-bt709-limited.json --frames 0,45 --min-psnr 40 --json && " +
      "native/timeline/build/nodetool-timeline native/timeline/fixtures/video-4tracks.json --bench --realtime 15 --size 1920x1080 --budget native/timeline/budgets/m1b.json",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Media checks"
  },
  {
    id: "native-timeline-videotoolbox",
    title: "Native timeline VideoToolbox zero copy: Metal validation, frame numbers, 8-track and 4K benches",
    command:
      "native/timeline/scripts/check-metal-validation.sh && " +
      "node native/timeline/scripts/check-frame-numbers.mjs --decode hw --json && " +
      "native/timeline/build/nodetool-timeline native/timeline/fixtures/video-8tracks.json --bench --realtime 15 --size 1920x1080 --decode hw --on-top --budget native/timeline/budgets/m1c.json",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Hardware decode"
  },
  {
    id: "native-timeline-scrub",
    title: "Native timeline scrubbing: seek latency, scrub settle, scrub cache (offscreen)",
    command:
      "node --test native/timeline/scripts/check-scrub.test.mjs && " +
      "node native/timeline/scripts/check-scrub.mjs native/timeline/fixtures/video-scrub-gop.json --max-p95-ms 100 --json && " +
      "node native/timeline/scripts/check-scrub.mjs native/timeline/fixtures/video-scrub-intra.json --max-p95-ms 30 --json",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Scrub and seek"
  },
  {
    id: "native-timeline-golden",
    title: "Native timeline golden import (media fixture through timeline render --stills)",
    command: "node native/timeline/scripts/golden-import.mjs && node native/timeline/scripts/check-group-surfaces.mjs --json",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Golden import"
  },
  {
    id: "native-timeline-server",
    title: "Native timeline server read and asset cache: examples and fixtures from scratch servers, proxy states, plan, warm open",
    command:
      "ctest --test-dir native/timeline/build-m5 -R 'tst_assetcache|tst_serverclient' && " +
      "node native/timeline/scripts/server-check.mjs --json",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Server open"
  },
  {
    id: "native-timeline-audio",
    title: "Native timeline audio: fade curves vs TypeScript, mixer vs the web rules, audio-master clock, headless A/V sync (null device, no sound)",
    command:
      "ctest --test-dir native/timeline/build -R 'fade|mixer|audioclock|mix_reference|av_sync' && " +
      "node native/timeline/scripts/check-av-sync.mjs --bin native/timeline/build/nodetool-timeline --json",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Audio"
  },
  {
    id: "native-timeline-package",
    title: "Native timeline packaging and portability: unsigned macOS bundle check, portable build, Linux hardware path compile",
    command:
      "native/timeline/scripts/package-macos.sh && native/timeline/scripts/check-package-macos.sh && " +
      "native/timeline/scripts/check-portable.sh",
    kind: "execution",
    capabilities: ["json"],
    docs: "native/timeline/README.md § Platforms and packaging (M6)"
  },
  {
    id: "mcp-connections-cli",
    title: "External MCP OAuth connections CLI (nodetool mcp connections list|connect|test|disconnect --json) and OAuth/provider contract suites",
    command:
      "npm run test --workspace=packages/cli-mcp -- mcp-connections-cli && " +
      "npm run test --workspace=packages/websocket -- external-mcp-oauth",
    kind: "execution",
    capabilities: ["json", "no-db"],
    docs: "docs/providers.md",
    selfcheck: {
      command:
        "npm run test --workspace=packages/cli-mcp -- mcp-connections-cli && " +
        "npm run test --workspace=packages/websocket -- external-mcp-oauth",
      cost: "cheap"
    }
  }
];

/**
 * Why `nodetool models hf-cache` and cache deletion have no agent capability.
 * Kept beside the CLI surface so an audit that finds the asymmetry finds the
 * decision too.
 */
const CLI_MODELS_HF_GAP =
  "Hugging Face cache listing (`models hf-cache`) and deletion are CLI-only on purpose. " +
  "packages/websocket/src/trpc/sandbox-coverage.ts withholds models.huggingfaceList, huggingfaceCacheStatus, " +
  "huggingfaceDelete, huggingfaceByType and pullOllamaModel from agents: a run that can delete a cached model can " +
  "remove one other runs depend on. Downloads (`models download-hf`) have the download_hf_model capability, which " +
  "asks the user with the repo and its size every time, refuses when the disk would keep less than 5 GB free, and " +
  "refuses on a production server.";

export const SURFACES: SurfaceEntry[] = [
  ...CLI_COMMAND_PACKAGES.map((name): SurfaceEntry => ({
    id: `${name}-module`,
    title: `Command package ${name}`,
    harnesses: [`${name}-module`],
    paths: [`packages/${name}/`],
    ...(name === "cli-models" && { gap: CLI_MODELS_HF_GAP })
  })),
  {
    id: "runtime-install",
    title: "Runtime installs: micromamba, conda, uv, Python packs, npm runtime libraries",
    harnesses: ["runtime-install"],
    paths: ["packages/runtime-install/"]
  },
  {
    id: "cli-harness-commands",
    title: "Harness, affected-workspace, evaluation and reliability commands",
    harnesses: ["cli-harness-commands"],
    paths: ["packages/cli-harness/"]
  },
  {
    id: "lean-server",
    title: "Separately installed execution server and explicit features",
    harnesses: ["lean-server", "lean-server-packed"],
    paths: [
      ...LEAN_SERVER_PACKAGES.map(name => `packages/${name}/`),
      "scripts/minimal-",
      "scripts/__tests__/minimal-",
      "scripts/generate-minimal-feature-catalog.mjs"
    ]
  },
  {
    id: "telegram-bridge",
    title: "Telegram bot bridge + messaging-integration identity",
    harnesses: ["telegram-bridge"],
    paths: [
      "packages/telegram/",
      "packages/websocket/src/routes/integrations.ts",
      "packages/websocket/src/lib/link-codes.ts",
      "packages/websocket/src/trpc/routers/integrations.ts",
      "packages/auth/src/providers/delegated-token-provider.ts",
      "packages/models/src/external-identity.ts"
    ]
  },
  {
    id: "workflow-execution",
    title: "Workflow execution (kernel runner)",
    harnesses: [
      "validate",
      "debug",
      "node-run",
      "reliability-ring0",
      "execution-session-audit"
    ],
    paths: [
      "packages/protocol/",
      "packages/kernel/",
      "packages/execution/",
      "packages/runtime/",
      "packages/node-sdk/",
      "packages/base-nodes/",
      "reliability/",
      // The CLI-facing example graphs. `npm run validate:examples` scans them,
      // so a diff that edits one runs the validate selfcheck.
      "examples/workflows/"
    ]
  },
  {
    id: "agent-capabilities",
    title: "Agent capabilities (the wire names a guest or a model calls)",
    harnesses: ["capability-suites", "eval", "jtbd"],
    paths: [
      "packages/agents/src/capabilities/",
      // The signal analysis behind the `analyze_*` / `detect_*` capabilities.
      // It exists only to serve them, so a change here is a change to them.
      "packages/agents/src/analysis/",
      "packages/agents/src/evals/",
      "packages/agents/src/jtbd/",
      "packages/cli-harness/src/harness/capability-table.ts",
      "packages/cli-harness/src/harness/capability-coverage.ts",
      "scripts/sync-capability-coverage.mjs"
    ]
  },
  {
    id: "library-search",
    title: "Library search (the index, the indexer process, search and search_read)",
    harnesses: ["library-search", "eval", "jtbd"],
    paths: [
      "packages/search-services/",
      "packages/protocol/src/search-metadata.ts",
      "packages/models/src/schema/search-index.ts",
      "packages/models/src/schema-pg/search-index.ts",
      "packages/websocket/src/search-indexer.ts",
      "packages/websocket/src/search-embedder.ts",
      "packages/websocket/src/search-enricher.ts",
      "packages/websocket/src/search-project-files.ts",
      "packages/websocket/src/trpc/routers/search.ts",
      "packages/agents/src/capabilities/search.ts",
      "packages/agents/src/capabilities/search.specs.ts",
      "packages/agents/src/capabilities/library-matches.ts",
      "packages/agents/src/evals/surfaces/library.ts",
      "packages/agents/src/evals/codeact-api-search.ts"
    ]
  },
  {
    id: "generation-tracking",
    title:
      "Media generation tracking (the seam, the tracker, the generations capabilities)",
    harnesses: ["capability-suites", "generation-recovery", "generations-preview"],
    // `capability-suites` runs the tracker, seam and capability suites named
    // in the capability table, plus the seam audit that fails on a provider
    // media call outside `runGeneration` (packages/execution/tests/
    // generation-seam-audit.test.ts). Design:
    // docs/media-generation-tracking-design.md.
    paths: [
      "packages/execution/src/generation-tracker.ts",
      "packages/execution/src/generation-lifecycle.ts",
      "packages/execution/src/generation-recovery-worker.ts",
      "packages/execution/src/fal-output-decoder.ts",
      "packages/execution/src/generation-store.ts",
      "packages/generation-services/",
      "packages/models/src/durable-generation.ts",
      "packages/models/src/schema/generation-",
      "packages/models/src/schema-pg/generation-",
      "packages/runtime/src/generation-receipt.ts",
      "packages/runtime/src/generation-registry.ts",
      "packages/runtime/src/providers/fal-queue.ts",
      "packages/runtime/src/providers/provider-queue.ts",
      "packages/runtime/src/redact-params.ts",
      "packages/websocket/src/routes/fal-webhook.ts",
      "packages/websocket/src/generation-recovery.ts",
      "packages/agents/src/capabilities/generations.ts",
      "packages/agents/src/capabilities/generations.specs.ts",
      "packages/cli-workflow/src/commands/generations.ts",
      "packages/cli-workflow/src/commands/generations-preview.ts"
    ]
  },
  {
    id: "sidecar",
    title: "Provider sidecar of the native apps",
    harnesses: ["sidecar"],
    // The sidecar bundles generation-services, daemon-store and daemon-client
    // from source. daemon-store sits here too so its vitest configs are claimed.
    paths: ["packages/sidecar/", "packages/daemon-store/"]
  },
  {
    id: "live-browser",
    title:
      "Live browser (browser_* capabilities, CDP, the Chrome extension relay)",
    harnesses: ["capability-suites"],
    // `capability-suites` covers the seam — dispatch, classification, and what
    // a process with no action layer answers. The half below it runs in
    // `npm run test:integration --workspace=packages/browser`, which
    // launches a real Chrome with the built extension loaded and its native
    // host registered, and drives the production transport end to end. It is
    // not a selfcheck: it downloads Chrome, so a diff to the relay still
    // needs it run by hand.
    paths: [
      "chrome-extension/",
      "packages/browser/",
      "packages/websocket/src/lib/extension-bridge.ts",
      "packages/agents/src/capabilities/browser.ts",
      "packages/agents/src/capabilities/browser.specs.ts"
    ]
  },
  {
    id: "antigravity-install",
    title: "Managed Antigravity CLI installation",
    paths: ["packages/antigravity-cli/"],
    harnesses: ["antigravity-install"]
  },
  {
    id: "provider-clients",
    title:
      "LLM and media provider clients (request shaping + response decoding)",
    harnesses: ["provider-contract", "eval"],
    paths: [
      "packages/runtime/src/providers/",
      // Local-models BaseProvider (transformers.js/kokoro-js) — same request/
      // response contract as the hosted providers, packaged separately
      // because its weights and native deps are optional.
      "packages/transformers-js-provider/"
    ]
  },
  {
    id: "atlascloud-callbacks",
    title: "AtlasCloud prediction callbacks (signed ingress, pending registry)",
    harnesses: ["atlascloud-callbacks"],
    paths: [
      "packages/runtime/src/providers/atlascloud-webhook-registry.ts",
      "packages/runtime/src/providers/atlascloud-transport.ts",
      "packages/websocket/src/routes/atlascloud-webhook.ts"
    ]
  },
  {
    id: "workflow-authoring",
    title: "Workflow authoring (planners + ui_* graph tools)",
    harnesses: ["validate", "eval"],
    paths: ["packages/agents/", "packages/dsl/"]
  },
  {
    id: "dsl-native-flow",
    title: "Native flow (typed node calls from guest code)",
    harnesses: ["dsl-native-flow", "packs-compile"],
    paths: [
      "packages/dsl/src/flow/",
      "packages/agents/src/capabilities/flow.ts",
      "packages/agents/src/capabilities/flow.specs.ts",
      "packages/sandbox-packs/sandbox-flow/"
    ]
  },
  {
    id: "workflow-creation-flow",
    title:
      "Workflow creation flow (settings.setup, planner, plan review, build from plan)",
    harnesses: ["workflow-plan", "app-build", "capability-suites", "validate"],
    paths: [
      "packages/protocol/src/workflow-plan.ts",
      "packages/protocol/src/api-schemas/workflows.ts",
      "packages/agents/src/evals/app-build-plan.ts",
      "packages/base-nodes/tests/workflow-plan-chips.test.ts",
      "web/src/components/setup/workflow/",
      "web/src/hooks/workflow/",
      "web/src/lib/tools/builtin/workflowSetup.ts"
    ]
  },
  {
    id: "game-creation-flow",
    title: "Native game creation and editing",
    harnesses: ["game-flow", "game-perf", "game-preview", "capability-suites", "validate", "native-game-browser"],
    paths: [
      "packages/cli-game/src/commands/game.ts",
      "packages/cli-game/src/commands/game-preview.ts",
      "packages/protocol/src/game.ts",
      "packages/protocol/src/game3d.ts",
      "packages/protocol/src/game-design.ts",
      "packages/protocol/src/game-graph.ts",
      "packages/protocol/src/game-flow-prompt.ts",
      "packages/protocol/src/game-screens.ts",
      "packages/protocol/src/game2d/index.ts",
      "packages/protocol/src/game3d/index.ts",
      "packages/protocol/src/native-game-templates.ts",
      "packages/protocol/src/style-presets.ts",
      "packages/game-nodes/",
      "packages/game-runtime/",
      "packages/game-renderer/",
      "packages/base-nodes/tests/game-graph-chips.test.ts",
      "packages/websocket/src/trpc/routers/games.ts",
      "packages/websocket/src/trpc/routers/gameDraftHistory.ts",
      "packages/websocket/src/lib/style-presets.ts",
      "web/src/components/game/",
      "web/src/components/setup/game/",
      "web/src/hooks/game/",
      "web/src/stores/game/",
      "web/tests/journeys/native-game3d-editor.spec.ts",
      "web/src/components/workspace/GameSurface.tsx",
      "web/src/components/projects/NewProjectSurface.tsx",
      "packages/protocol/src/game-script-params.ts"
    ]
  },
  {
    id: "app-runs",
    title: "App instances and durable operation runs",
    harnesses: ["app-runs"],
    paths: [
      "packages/models/src/app-instance.ts",
      "packages/models/src/migrations/versions.ts",
      "packages/protocol/src/api-schemas/app-runs.ts",
      "packages/execution/src/service/app-operation.ts",
      "packages/execution/src/app-run-generation.ts",
      "packages/websocket/src/lib/app-instances-service.ts",
      "packages/websocket/src/routes/app-runs.ts",
      "packages/websocket/src/trpc/routers/app-instances.ts",
      "packages/websocket/src/trpc/routers/app-runs.ts",
      "web/src/components/appbuilder/runtime/"
    ]
  },
  {
    id: "run-traces",
    title: "Server run trace persistence and privacy",
    harnesses: ["run-traces"],
    paths: [
      "packages/protocol/src/run-trace.ts",
      "packages/models/src/run-trace.ts",
      "packages/models/src/migrations/run-traces.ts",
      "packages/models/src/schema/run-traces.ts",
      "packages/models/src/schema-pg/run-traces.ts",
      "packages/runtime/src/run-trace-",
      "packages/runtime/src/telemetry.ts",
      "packages/runtime/src/trace-exporters.ts",
      "packages/runtime/src/providers/loop-tracing.ts",
      "packages/execution/src/run-trace-store.ts",
      "packages/execution/src/service/run-trace-lifecycle.ts",
      "packages/websocket/src/lib/http-tracing.ts",
      "packages/websocket/src/storage-retention.ts"
    ]
  },
  {
    id: "run-readers",
    title: "Common run inspection for agents and CLI",
    harnesses: ["run-readers"],
    paths: [
      "packages/protocol/src/run-readers.ts",
      "packages/protocol/src/api-schemas/runs.ts",
      "packages/models/src/run-readers.ts",
      "packages/execution/src/runs.ts",
      "packages/execution/src/app-debug/run-recording.ts",
      "packages/execution/src/service/app-debug-service.ts",
      "packages/agents/src/capabilities/runs",
      "packages/agents/src/capabilities/jobs.ts",
      "packages/agents/src/evals/codeact-api-runs.ts",
      "packages/cli-workflow/src/commands/runs.ts",
      "packages/cli-apps/src/app-debug/harness.ts",
      "packages/websocket/src/trpc/routers/runs.ts",
      "packages/websocket/src/lib/app-debug-service.ts"
    ]
  },
  {
    id: "run-inspection",
    title: "Browser run ingestion and durable UI inspection",
    harnesses: ["browser-run-spans", "run-inspection-ui", "run-inspection-browser"],
    paths: [
      "packages/protocol/src/browser-run-traces.ts",
      "packages/execution/src/browser-app-run.ts",
      "packages/execution/src/browser-run-spans.ts",
      "packages/execution/src/browser-trace-policy.ts",
      "packages/websocket/src/routes/run-spans.ts",
      "packages/websocket/src/lib/test-ui-run-routes.ts",
      "web/src/lib/browserRunTrace.ts",
      "web/src/lib/workflow/browserWorkflowRunner.ts",
      "web/src/components/panels/TracePanel.tsx",
      "web/src/components/appbuilder/runtime/",
      "web/src/components/appbuilder/AppRuntimeView.tsx",
      "web/src/components/appbuilder/puck/useWidgetRuntime.ts",
      "web/src/components/appbuilder/puck/conditionalWidget.tsx",
      "web/src/components/workspace/ChatSurface.tsx",
      "web/src/stores/ChatDraftStore.ts",
      "web/src/components/appbuilder/puck/AgentActivityWidget.tsx",
      "web/src/components/runs/",
      "web/src/serverState/useRuns.ts",
      "web/src/serverState/runTraceCache.ts",
      "web/src/serverState/appRunActivity.ts",
      "web/src/hooks/useAppOperationRun.ts",
      "web/src/hooks/useRunInspection.ts",
      "web/src/stores/TraceStore.ts",
      "web/tests/journeys/run-observability.spec.ts"
    ]
  },
  {
    id: "app-instance-history",
    title: "App instance management and historical results",
    harnesses: ["app-instance-history", "app-instance-history-ui", "app-instance-history-browser"],
    paths: [
      "packages/models/src/app-instance",
      "packages/models/src/run-readers.ts",
      "packages/execution/src/runs.ts",
      "packages/protocol/src/api-schemas/app-runs.ts",
      "packages/websocket/src/lib/app-instances-service.ts",
      "packages/websocket/src/routes/app-runs.ts",
      "packages/websocket/src/trpc/routers/app-instances.ts",
      "web/src/components/appbuilder/",
      "web/src/components/workspace/ApplicationSurface.tsx",
      "web/src/components/workspace/TabContent.tsx",
      "web/src/stores/WorkspaceTabsStore.ts",
      "web/src/serverState/useAppInstances.ts",
      "web/src/serverState/useRuns.ts",
      "web/tests/journeys/app-instances.spec.ts"
    ]
  },
  {
    id: "mini-apps",
    title: "Mini apps (documents, bindings, operations)",
    harnesses: ["app-debug", "app-build", "eval", "mini-app-browser"],
    paths: [
      "packages/app-runtime/",
      "packages/app-export/",
      "packages/agents/src/app-build/",
      "packages/execution/src/app-debug/",
      "packages/base-nodes/nodetool/examples/apps/",
      // The directed-campaign kit's five stage graphs. They are excluded from
      // the auto-discovered e2e suite (each consumes the stage before it, so
      // none runs alone on its defaults), so name them here instead: a diff
      // touching one still selects the harnesses that cover the app.
      "packages/base-nodes/nodetool/examples/nodetool-base/Propose Three Campaign Directions.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Render a Directed Campaign Hero.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Compose Directed Campaign Formats.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Revise an Accepted Campaign Hero.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Reopen a Directed Campaign.json"
    ]
  },
  {
    id: "timeline",
    title: "Timeline sequences (ui_timeline_* tools, version history)",
    harnesses: [
      "timeline-validate",
      "timeline-debug",
      "timeline-render",
      "timeline-preflight",
      "timeline-preview",
      "timeline-score",
      "timeline-versions",
      "eval"
    ],
    paths: [
      "demo/benchmarks/serein/",
      "packages/timeline/",
      "packages/timeline-core/",
      "packages/execution/src/timeline-debug/",
      "packages/cli-timeline/src/timeline-debug/",
      "packages/cli-timeline/src/commands/timeline-versions.ts",
      "packages/cli-timeline/src/commands/timeline-render.ts",
      "packages/cli-timeline/src/commands/timeline-preflight.ts",
      "packages/cli-timeline/src/commands/timeline-preview.ts",
      "packages/cli-timeline/src/preview/",
      "packages/cli-timeline/src/commands/timeline-score.ts",
      "packages/video-nodes/src/nodes/timeline/compositeRender.ts",
      "packages/agents/src/capabilities/timelines.ts",
      "packages/agents/src/capabilities/timelines.specs.ts",
      "packages/models/src/timeline-sequence-version.ts",
      "packages/websocket/src/trpc/routers/timeline.ts",
      "scripts/motion-craft-eval.mjs"
    ]
  },
  {
    id: "serein-timeline-repro",
    title: "Serein timeline frame reproduction",
    harnesses: ["serein-timeline-repro"],
    paths: [
      "demo/benchmarks/serein/",
      "packages/agents/tests/timeline-serein-gaps-frames.test.ts"
    ]
  },
  {
    id: "timeline-model3d",
    title: "3D clips on the timeline (render session, camera channels, bake)",
    harnesses: ["timeline-model3d", "capability-suites"],
    // Overlaps the surfaces that claim these trees wholesale — `domain-nodes`
    // (packages/video-nodes/), `workflow-authoring` (packages/agents/) and
    // `web-editor` (web/) — so a diff here runs their checks as well.
    paths: [
      "packages/video-nodes/src/nodes/model3d/",
      "packages/agents/src/timeline-preview/",
      "packages/timeline/src/model3d.ts",
      "packages/timeline/src/model3dCameraMoves.ts",
      "packages/timeline/src/model3dCameraKeys.ts",
      "packages/timeline-editor/src/components/preview/Model3DLayerSource.ts",
      "packages/timeline-editor/src/components/preview/bakeDecoding.ts",
      "packages/timeline-editor/src/components/Tracks/model3dClipFrames.ts"
    ]
  },
  {
    id: "timeline-native-media-editing",
    title: "Native media editing (generative candidates and explicit apply)",
    harnesses: ["timeline-native-media-editing"],
    paths: [
      "packages/timeline/src/generative.ts",
      "packages/agents/src/capabilities/timelines.ts",
      "packages/agents/src/capabilities/timeline-media-edit.ts",
      "packages/agents/src/capabilities/timeline-clip-frames.ts",
      "packages/agents/tests/timeline-headless-media-parity.test.ts",
      "packages/runtime/src/trim-video-window.ts",
      "packages/generation-services/src/recovery-adapters.ts",
      "packages/websocket/tests/generation-clip-edit-recovery.test.ts",
      "packages/websocket/src/lib/media.ts",
      "packages/websocket/tests/generation-recovery-media.test.ts",
      "packages/timeline/src/extension.ts",
      "packages/timeline/src/extensionRequest.ts",
      "packages/timeline/src/takes.ts",
      "packages/protocol/src/api-schemas/timeline-tool-contracts.ts",
      "packages/protocol/src/api-schemas/timeline-tool-params.ts",
      "packages/agents/src/evals/surfaces/timeline.ts",
      "web/src/editor_host/timeline/timelineAgentBridge.ts",
      "web/src/editor_host/timeline/useTimelineAgentBridge.ts",
      "web/src/editor_host/timeline/useTimelineDirectGenJob.ts",
      "web/src/editor_host/timeline/hooks/directGenPending.ts",
      "web/src/editor_host/timeline/useTimelineExtension.ts",
      "web/src/lib/timelineExtension.ts",
      "web/src/editor_host/timeline/components/Inspector/ExtendClipPanel.tsx",
      "web/src/hooks/timeline/__tests__/nativeMediaEditingAcceptance.test.tsx",
      "web/src/editor_host/timeline/components/Inspector/TimelineInspector.tsx",
      "packages/timeline-editor/tests/preview/nativeMediaEditingPreview.test.tsx",
      "web/src/lib/tools/builtin/timeline.ts"
    ]
  },
  {
    id: "timeline-audio-drive",
    title:
      "Audio-driven timeline motion (bake_audio_animation, audio analysis)",
    harnesses: ["timeline-audio-drive", "capability-suites"],
    // Overlaps the wholesale claims on `packages/timeline/` (surface
    // `timeline`) and `packages/agents/` (surface `workflow-authoring`), so a
    // diff here runs their checks too.
    paths: [
      "packages/timeline/src/animation/",
      "packages/timeline-core/src/animation/",
      "packages/agents/src/capabilities/timeline-audio-bake.ts",
      "packages/agents/src/capabilities/analysis.ts"
    ]
  },
  {
    id: "timeline-generated-matte",
    title: "Generated mattes (isolate_subject, set_generated_matte)",
    harnesses: ["timeline-generated-matte", "capability-suites"],
    // Overlaps the wholesale claims on `packages/timeline/` (surface
    // `timeline`) and `packages/agents/` (surface `workflow-authoring`), so a
    // diff here runs their checks too.
    paths: [
      "packages/timeline/src/generatedMatte.ts",
      "packages/agents/src/capabilities/timeline-isolate-subject.ts",
      "packages/websocket/src/routes/timeline-isolate-subject.ts"
    ]
  },
  {
    id: "sketch",
    title: "Sketches (image documents, ui_sketch_* tools, version history)",
    harnesses: [
      "sketch-validate",
      "sketch-debug",
      "sketch-render",
      "sketch-versions",
      "eval"
    ],
    paths: [
      // The paint core behind sketches: types, dependency hashing, seeded
      // layer templates, host-neutral raster ops.
      "packages/image-editor/",
      "packages/execution/src/sketch-debug/",
      "packages/cli-sketch/src/sketch-debug/",
      "packages/cli-sketch/src/commands/sketch-versions.ts",
      "packages/cli-sketch/src/commands/sketch-render.ts",
      "packages/cli-sketch/src/commands/sketch.ts",
      "packages/agents/src/sketch-render/",
      "packages/agents/src/capabilities/sketches.ts",
      "packages/agents/src/capabilities/sketches.specs.ts",
      "packages/models/src/image-document-version.ts",
      "packages/websocket/src/trpc/routers/sketch.ts"
    ]
  },
  {
    id: "jsscript",
    title: "JS scripts (documents, ui_jsscript_* tools, version history)",
    harnesses: [
      "jsscript-validate",
      "jsscript-run",
      "jsscript-test",
      "jsscript-debug",
      "jsscript-versions",
      "eval"
    ],
    paths: [
      "packages/execution/src/js-script-debug/",
      "packages/cli-script/src/js-script-debug/",
      "packages/cli-script/src/commands/js-script.ts",
      "packages/cli-script/src/commands/js-script-versions.ts",
      "packages/cli-script/src/commands/js-script-validation-output.ts",
      "packages/agents/src/capabilities/js-scripts.ts",
      "packages/agents/src/capabilities/js-scripts.specs.ts",
      "packages/agents/src/evals/surfaces/js-script.ts",
      "packages/models/src/js-script.ts",
      "packages/models/src/js-script-version.ts",
      "packages/protocol/src/api-schemas/js-scripts.ts",
      "packages/websocket/src/trpc/routers/js-scripts.ts",
      "packages/websocket/src/routes/js-scripts.ts"
    ]
  },
  {
    id: "storyboard",
    title:
      "Storyboards (shots, keyframes, clips, ui_storyboard_* tools, script link)",
    // `validate` covers the shipped example boards: its selfcheck,
    // `npm run validate:examples`, checks each one's shot text and media.
    harnesses: [
      "script-storyboard-link",
      "timeline-validate",
      "validate",
      "eval",
      "storyboard-browser"
    ],
    paths: [
      "packages/protocol/src/script-link.ts",
      "packages/protocol/src/api-schemas/storyboards.ts",
      // The guided creation flow's pure modules (PRD § 7.7): one prompt
      // composition for both surfaces, the derived scene order, and the
      // staleness comparison the board's marks come from.
      "packages/protocol/src/shot-prompt.ts",
      "packages/protocol/src/render-record.ts",
      "packages/protocol/src/screenplay-authoring.ts",
      "web/src/lib/storyboard/",
      "web/src/components/setup/",
      "packages/timeline/src/storyboard.ts",
      "packages/timeline-core/src/storyboard.ts",
      "packages/timeline/src/script-link.ts",
      "packages/timeline/src/linked.ts",
      "packages/agents/src/capabilities/storyboards.ts",
      "packages/agents/src/capabilities/storyboards.specs.ts",
      "packages/agents/src/evals/surfaces/storyboard.ts",
      "packages/agents/src/evals/surfaces/creative-pipeline.ts",
      "packages/models/src/schema/storyboards.ts",
      "packages/websocket/src/trpc/routers/storyboards.ts",
      "packages/websocket/src/lib/example-storyboards.ts",
      // The shipped boards and the generator behind them. `validate:examples`
      // checks each one's shot text and that its stills and clips are on disk.
      "packages/base-nodes/nodetool/examples/storyboards/",
      "scripts/build-example-storyboards.mjs",
      "scripts/example-storyboards/",
      "web/src/components/storyboard/",
      "web/src/lib/tools/builtin/storyboard.ts",
      "web/src/studio/",
      "web/tests/journeys/storyboard-design.spec.ts",
      "web/tests/journeys/storyboard-mobile.spec.ts",
      "web/tests/journeys/storyboard-scene-clip.spec.ts"
    ]
  },
  {
    id: "script",
    title: "Scripts (lines, cast, voicing, ui_script_* tools, storyboard link)",
    harnesses: ["script-storyboard-link", "timeline-validate", "eval"],
    paths: [
      "packages/protocol/src/script-link.ts",
      "packages/protocol/src/api-schemas/scripts.ts",
      "packages/timeline/src/script.ts",
      "packages/timeline/src/script-link.ts",
      "packages/timeline/src/linked.ts",
      "packages/agents/src/capabilities/scripts.ts",
      "packages/agents/src/capabilities/scripts.specs.ts",
      "packages/agents/src/evals/surfaces/script.ts",
      "packages/agents/src/evals/surfaces/creative-pipeline.ts",
      "packages/models/src/schema/scripts.ts",
      "packages/websocket/src/trpc/routers/scripts.ts",
      "web/src/components/script/",
      "web/src/lib/tools/builtin/script.ts",
      "web/src/studio/"
    ]
  },
  {
    id: "model3d",
    title: "3D models (glTF scenes, ui_3d_* tools, model3d capabilities)",
    harnesses: ["capability-suites", "eval"],
    paths: [
      "packages/model3d/",
      "packages/agents/src/capabilities/model3d.ts",
      "packages/agents/src/capabilities/model3d.specs.ts",
      "packages/agents/src/evals/surfaces/model3d.ts",
      "web/src/editor_host/model3d/",
      "packages/model3d-editor/",
      "web/src/components/workspace/Model3DSurface.tsx",
      "web/src/lib/tools/builtin/model3d.ts"
    ]
  },
  {
    id: "svg-editor",
    title: "SVG editor (markup draft, ui_svg_* tools, assistant panel)",
    harnesses: ["asset-editor-tools", "eval"],
    paths: [
      "packages/protocol/src/api-schemas/asset-editor-tool-contracts.ts",
      "packages/agents/src/evals/surfaces/svg.ts",
      "web/src/components/workspace/SvgSurface.tsx",
      "web/src/components/workspace/SvgPreview.tsx",
      "web/src/components/workspace/svgAgentBridge.ts",
      "web/src/components/workspace/AssetAgentPanel.tsx",
      "web/src/lib/tools/builtin/svg.ts"
    ],
    gap:
      "Only an open SvgSurface can edit an SVG asset: the ui_svg_* tools route to its live handler. " +
      "The headless bridge in packages/agents/src/evals/surfaces/svg.ts holds a draft string for the tool-loop eval " +
      "and is not reachable from the CLI, MCP or a chat with no editor open. A headless driver would load the asset, " +
      "apply the same SVG_TOOL_CONTRACTS edits and save it back as a capability."
  },
  {
    id: "audio-editor",
    title: "Audio sample editor (PCM edits, effects, ui_audio_* tools, assistant panel)",
    harnesses: ["asset-editor-tools", "eval"],
    paths: [
      "packages/protocol/src/api-schemas/asset-editor-tool-contracts.ts",
      "packages/agents/src/evals/surfaces/audio.ts",
      "packages/audio-editor/",
      "web/src/components/workspace/AudioSurface.tsx",
      "web/src/components/workspace/AssetAgentPanel.tsx",
      "web/src/lib/tools/builtin/audio.ts"
    ],
    gap:
      "Only an open AudioSurface can apply ui_audio_* edits (trim, fade, normalize, effects) to an audio asset. " +
      "The headless bridge in packages/agents/src/evals/surfaces/audio.ts serves the tool-loop eval only. " +
      "media_edit covers trim, fade and normalize as new workspace files, not as edits of the asset in place, and " +
      "none of the editor's effects. A headless driver would decode the asset, run the shared effect catalog and save it back."
  },
  {
    id: "native-game",
    title: "Native game assets, nodes, renderer, and agent capabilities",
    harnesses: ["capability-suites"],
    paths: [
      "packages/protocol/src/game-assets.ts",
      "packages/protocol/fixtures/game-assets/",
      "packages/game-runtime/",
      "packages/game-renderer/",
      "packages/image-nodes/src/nodes/game.ts",
      "packages/audio-nodes/src/nodes/game.ts",
      "packages/game-nodes/src/nodes/game.ts",
      "packages/agents/src/capabilities/game.ts",
      "packages/agents/src/capabilities/game.specs.ts",
      "packages/agents/src/capabilities/game3d.ts",
      "packages/agents/src/capabilities/game-asset-source.ts"
    ]
  },
  {
    id: "blender",
    title: "Blender headless render (op scripts, runner, blender nodes)",
    harnesses: ["blender"],
    paths: ["packages/blender-nodes/"]
  },
  {
    id: "compute-workers",
    title: "Rented GPU workers (profiles, RunPod/Vast/Verda providers, reaper)",
    harnesses: ["compute-provider-lifecycle"],
    paths: ["packages/compute/"]
  },
  {
    id: "self-hosted-deploy",
    title: "Self-hosted Docker deployments (`nodetool deploy`)",
    harnesses: ["deploy-rollout"],
    paths: ["packages/deploy/"]
  },
  {
    id: "entities",
    title: "Entity library (ingredients, prompt injection, ui_entity_* tools)",
    harnesses: ["capability-suites"],
    paths: [
      "packages/agents/src/capabilities/entities.ts",
      "packages/agents/src/capabilities/entities.specs.ts",
      "web/src/components/entities/",
      "web/src/serverState/useEntities.ts",
      "web/src/lib/tools/builtin/entities.ts"
    ]
  },
  {
    id: "graph-resources",
    title:
      "Graph resources (storyboard/entity/script/timeline/game-template nodes and the derivations under them)",
    // The documents a director approves, as graph values. The derivations are
    // pure and live in their own packages; the nodes are the only callers that
    // can get the write contract or the spend gates wrong, and the shipped
    // examples are the only place all of it is wired together.
    harnesses: ["graph-resources", "validate"],
    paths: [
      "packages/storyboard/",
      "packages/game-nodes/",
      "packages/timeline/src/retarget.ts",
      "packages/timeline/src/fill-text.ts",
      "packages/timeline/src/clone.ts",
      "packages/protocol/src/script-fill.ts",
      "packages/protocol/src/game-slot-prompt.ts",
      "packages/core-nodes/src/nodes/entity.ts",
      "packages/video-nodes/src/nodes/storyboard.ts",
      "packages/base-nodes/nodetool/examples/nodetool-base/Per-SKU Ad Factory.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Localized Explainer.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Top-down Native Asset Pack.json",
      "packages/base-nodes/nodetool/examples/nodetool-base/Three Ratios.json",
      "packages/cli-workflow/fixtures/graph-resources/",
      "scripts/graph-resources-fixtures.mjs"
    ]
  },
  {
    id: "sandbox-packages",
    title:
      "Sandbox packages (guest modules, host modules, npm compilation, catalog)",
    harnesses: ["packs-compile", "validate"],
    paths: [
      "packages/sandbox-compiler/",
      "packages/sandbox-packs/",
      "packages/agents/src/host-modules/",
      "packages/protocol/src/sandbox-host.ts",
      "packages/node-sdk/src/sandbox-bridge-packs.ts",
      "packages/node-sdk/src/sandbox-pack-discovery.ts",
      "packages/node-sdk/src/sandbox-module-catalog.ts",
      "packages/node-sdk/src/sandbox-catalog-host.ts",
      "packages/node-sdk/src/sandbox-npm-artifacts.ts",
      "packages/protocol/src/sandbox-package.ts",
      "packages/websocket/src/sandbox-catalog.ts",
      "electron/src/nodePackManager.ts"
    ]
  },
  {
    id: "chat-agent",
    title: "Chat agent loop (unified tool-calling loop)",
    harnesses: ["chat-terminal", "chat-stdin", "eval"],
    paths: ["packages/chat/", "packages/cli-chat/"]
  },
  {
    id: "web-editor",
    title: "Web editor (graph canvas, run rendering)",
    harnesses: ["debug", "docker-smoke", "web-editor-browser"],
    paths: ["web/"]
  },
  // The web feature areas outside the canvas. Each overlaps `web-editor`
  // (web/), so a diff here runs the area's Jest suites as well as the canvas
  // checks. The browser journeys need a server and Playwright, so they are
  // manual like `run-inspection-browser`.
  {
    id: "web-chat",
    title: "Web chat (thread view, composer, chat stores)",
    harnesses: ["web-chat-ui", "web-chat-browser"],
    paths: [
      "web/src/components/chat/",
      "web/src/__tests__/components/chat/",
      "web/src/core/chat/",
      "web/src/hooks/chat/",
      "web/src/lib/chat/",
      "web/src/stores/GlobalChatStore.ts",
      "web/src/stores/CanvasChatDockStore.ts",
      "web/src/stores/ChatDraftStore.ts",
      "web/src/serverState/useThreadVersions.ts",
      "web/tests/journeys/chat.spec.ts",
      "web/tests/journeys/mobile-chat.spec.ts"
    ]
  },
  {
    id: "web-library",
    title: "Web library (asset browser, collections, workflow list)",
    harnesses: ["web-library-ui", "web-library-browser"],
    paths: [
      "web/src/components/assets/",
      "web/src/components/asset_viewer/",
      "web/src/components/collections/",
      "web/src/components/workflows/",
      "web/src/stores/AssetStore.ts",
      "web/src/stores/AssetGridStore.ts",
      "web/src/stores/AssetRevisionStore.ts",
      "web/src/stores/CollectionStore.ts",
      "web/src/stores/RecentAssetsStore.ts",
      "web/src/stores/WorkflowAssetStore.ts",
      "web/src/stores/FavoriteWorkflowsStore.ts",
      "web/src/serverState/useAsset.ts",
      "web/src/serverState/useAssetById.ts",
      "web/src/serverState/useAssetDeletion.ts",
      "web/src/serverState/useAssetFavorite.ts",
      "web/src/serverState/useAssetSearch.ts",
      "web/src/serverState/useAssetUpdate.ts",
      "web/src/serverState/useAssetUpload.ts",
      "web/src/serverState/useAssets.ts",
      "web/tests/journeys/library.spec.ts"
    ]
  },
  {
    id: "web-models",
    title: "Web model menu, Hugging Face downloads and provider onboarding",
    harnesses: ["web-models-ui"],
    paths: [
      "web/src/components/hugging_face/",
      "web/src/components/model_menu/",
      "web/src/components/provider_onboarding/",
      "web/src/stores/ModelCalloutStore.ts",
      "web/src/stores/ModelDownloadStore.ts",
      "web/src/stores/ModelFiltersStore.ts",
      "web/src/stores/ModelManagerStore.ts",
      "web/src/stores/ModelMenuStore.ts",
      "web/src/stores/ModelPreferencesStore.ts",
      "web/src/stores/HfCacheStatusStore.ts",
      "web/src/stores/ProviderOnboardingStore.ts",
      "web/src/stores/ProviderSignInStore.ts",
      "web/src/stores/ProviderCallFailureStore.ts",
      "web/src/stores/UnavailableModelStore.ts",
      "web/src/hooks/useProviders.ts",
      "web/src/hooks/useModelsByProvider.ts",
      "web/src/serverState/useProviderCredits.ts"
    ]
  },
  {
    id: "web-settings",
    title: "Web settings (secrets, API keys, costs, workers, node packs, sharing)",
    harnesses: ["web-settings-ui"],
    paths: [
      "web/src/components/settings/",
      "web/src/components/menus/",
      "web/src/components/costs/",
      "web/src/components/workers/",
      "web/src/components/packages/",
      "web/src/components/sharing/",
      "web/src/stores/SecretsStore.ts",
      "web/src/stores/SettingsStore.ts",
      "web/src/stores/SettingsPageStore.ts",
      "web/src/stores/RemoteSettingStore.ts",
      "web/src/stores/PacksStore.ts",
      "web/src/stores/NodePacksStore.ts",
      "web/src/stores/OptionalNodePacksStore.ts",
      "web/src/stores/RuntimePackagesStore.ts",
      "web/src/stores/RuntimePackagePromptStore.ts",
      "web/src/stores/WorkflowShareDialogStore.ts",
      "web/src/hooks/useSecrets.ts",
      "web/src/hooks/useApiKeyValidation.ts"
    ]
  },
  {
    id: "web-project-files",
    title: "Web projects, workspace file tree and text editor",
    harnesses: ["web-project-files-ui", "web-project-files-browser"],
    paths: [
      "web/src/components/projects/",
      "web/src/components/workspaces/",
      "web/src/components/textEditor/",
      "web/src/stores/DocumentDraftStore.ts",
      "web/src/stores/SidebarDocumentActionsStore.ts",
      "web/src/serverState/useProjectDocumentFile.ts",
      "web/tests/journeys/project-files.spec.ts",
      "web/tests/journeys/project-generate.spec.ts",
      "web/tests/journeys/text-file.spec.ts",
      "web/tests/journeys/home-creation.spec.ts"
    ]
  },
  {
    id: "creative-canvas",
    title: "Creative Canvas and the native Pi Roam plugin",
    harnesses: ["creative-canvas", "creative-canvas-browser"],
    paths: [
      "packages/canvas-core/", "packages/canvas-stage/", "web/src/components/creative_canvas/",
      "web/tests/journeys/creative-canvas-parity.spec.ts", "plugins/pi-roam-canvas/",
      "scripts/setup-pi-roam-canvas.mjs", "scripts/setup-pi-roam.mjs", "scripts/__tests__/pi-roam-canvas.test.mjs",
      "scripts/__tests__/setup-pi-roam-canvas.test.mjs"
    ]
  },
  {
    id: "pi-roam-editors",
    title: "Native Pi Roam Connect, Timeline and Sketch editors",
    harnesses: ["pi-roam-editors"],
    paths: [
      "plugins/pi-roam-connect/", "plugins/pi-roam-timeline/", "plugins/pi-roam-sketch/", "plugins/pi-roam-shared/",
      "packages/timeline-core/", "packages/image-editor/",
      "scripts/setup-pi-roam.mjs", "scripts/__tests__/pi-roam-editors.test.mjs", "scripts/__tests__/pi-roam-history.test.mjs"
    ]
  },
  {
    id: "editor-packages",
    title: "Portable React editors, UI, document client and hosts",
    harnesses: ["editor-packages", "packed-editor-browser"],
    paths: [
      "packages/timeline-core/", "packages/document-client/", "packages/ui/", "packages/editor-kit/",
      "packages/editor-host-memory/", "packages/editor-host-server/",
      "packages/jsscript-editor/", "packages/script-editor/", "packages/storyboard-editor/",
      "packages/document-editor/", "packages/model3d-editor/", "packages/audio-editor/",
      "packages/sketch-editor/", "packages/timeline-editor/",
      "web/src/editor_host/", "web/editor-boundary-baseline.json",
      "scripts/check-editor-boundaries.mjs", "scripts/editor-packed-consumer.mjs",
      "scripts/lib/editor-packages.mjs", "scripts/fixtures/", "examples/jsscript-editor/",
      "scripts/__tests__/editor-wasm-assets.test.mjs", "eslint.design.editors.config.mjs"
    ]
  },
  {
    id: "web-documents",
    title: "Web document editor (Markdown, embeds, outline, versions, proposals)",
    harnesses: ["web-documents-ui"],
    paths: [
      "web/src/editor_host/document/",
      "packages/document-editor/",
      "web/src/components/workspace/TextDocumentEditor.tsx",
      "web/src/stores/DocumentProposalStore.ts",
      "web/src/stores/GoogleDocImportStore.ts",
      "web/src/serverState/useTextDocumentVersions.ts",
      "web/src/serverState/useTextDocumentTransfer.ts"
    ]
  },
  {
    id: "web-cloud-window",
    title: "Desktop cloud window (local drafts, send pacing, workspace file receive)",
    harnesses: ["web-cloud-window-ui"],
    paths: [
      "web/src/lib/cloud/",
      "web/src/components/cloud/",
      "web/src/hooks/useCloudWindowDrafts.ts",
      "web/src/hooks/useCloudWindowApplicationDrafts.ts",
      "web/src/hooks/useCloudWindowWorkflowDrafts.ts",
      "web/src/editor_host/jsScript/useCloudWindowJsScriptDrafts.ts",
      "web/src/editor_host/script/useCloudWindowScriptDrafts.ts",
      "web/src/editor_host/sketch/hooks/useCloudWindowSketchDrafts.ts",
      "web/src/editor_host/storyboard/useCloudWindowStoryboardDrafts.ts",
      "web/src/editor_host/timeline/hooks/useCloudWindowTimelineDrafts.ts",
      "web/src/stores/CloudSyncStatusStore.ts",
      "electron/src/cloudWindow.ts"
    ]
  },
  {
    id: "web-timeline-blockout",
    title: "Timeline 3D blockout UI (inspector, free camera, reference renders)",
    harnesses: ["web-timeline-blockout-ui", "timeline-model3d"],
    paths: [
      "web/src/editor_host/timeline/components/Inspector/BlockoutReferenceSection.tsx",
      "packages/timeline-editor/src/components/Inspector/Model3DCameraMoveMenu.tsx",
      "packages/timeline-editor/src/components/Inspector/model3dFreeCamera.ts",
      "web/src/editor_host/timeline/components/model3dSet.ts",
      "packages/timeline-editor/src/components/preview/model3dFreeCameraGesture.ts",
      "packages/timeline-editor/src/components/render/renderBlockoutReference.ts",
      "web/src/editor_host/timeline/components/shot/ShotBlockoutSection.tsx",
      "web/src/editor_host/timeline/hooks/useBlockoutLink.ts",
      "web/src/editor_host/timeline/hooks/useBlockoutReference.ts",
      "web/src/editor_host/timeline/hooks/useShotBlockout.ts",
      "web/src/editor_host/timeline/stores/BlockoutReferenceStore.ts",
      "web/src/lib/storyboard/blockoutRequest.ts"
    ]
  },
  {
    id: "web-shell",
    title: "Web shell journeys (first run on a phone, Help, Create view, agent task list)",
    harnesses: ["web-shell-browser"],
    paths: [
      "web/tests/journeys/first-run-phone.spec.ts",
      "web/tests/journeys/help-dialog.spec.ts",
      "web/tests/journeys/create-view.spec.ts",
      "web/tests/journeys/agent-task-list.spec.ts"
    ]
  },
  {
    id: "triggers",
    title: "Workflow triggers (scheduler, cron rules, polling, trigger nodes, CLI)",
    harnesses: ["triggers"],
    paths: [
      "packages/websocket/src/triggers/",
      "packages/websocket/src/trpc/routers/triggers.ts",
      "packages/protocol/src/api-schemas/triggers.ts",
      "packages/cli-workflow/src/commands/triggers.ts",
      "packages/nodes-utils/src/cron-schedule.ts",
      "packages/automation-nodes/src/nodes/triggers.ts"
    ]
  },
  {
    id: "tutorial-rendering",
    title: "Tutorial rendering and inspection",
    harnesses: ["tutorial-rendering"],
    paths: [
      "demo/src/",
      "demo/scripts/render-tutorials.ts",
      "demo/scripts/render-marketing.ts",
      "demo/scripts/encode-hero.mjs",
      "demo/scripts/vibe-track.ts",
      "demo/scripts/build-pattern-cast-media.mjs",
      "demo/scripts/record-comfy-challenge.mjs",
      "demo/scripts/record-new-design-showcase.mjs",
      "demo/scripts/record-beat-sheet-demo.mjs",
      "demo/scripts/record-step2-3-guided.mjs",
      "demo/webpack-stubs/"
    ]
  },
  {
    id: "desktop-backend",
    title: "Packaged Electron backend (bundled server.mjs)",
    harnesses: ["backend-smoke"],
    paths: [
      "packages/server/",
      "scripts/bundle-backend.mjs",
      "scripts/backend-server-build-options.mjs",
      "scripts/verify-backend-bundle.mjs",
      "packages/config/src/package-asset-registry.ts"
    ]
  },
  {
    id: "packed-core-cli",
    title: "Isolated core CLI package installation",
    harnesses: ["packed-core-cli"],
    paths: [
      "scripts/smoke-packed-cli.mjs",
      "scripts/fixtures/codec-identity.mp4",
      ".github/workflows/packed-core-cli.yml"
    ]
  },
  {
    id: "release-pins",
    title: "Release tarball catalog pins",
    harnesses: ["release-pins"],
    paths: [
      "scripts/release/",
      "scripts/publish-packages.mjs",
      "scripts/prepare-publish.mjs",
      "scripts/__tests__/pin-catalog.test.mjs",
      "scripts/__tests__/publish-packages.test.mjs",
      "scripts/__tests__/install-pins.test.mjs",
      "scripts/__tests__/staging-release.test.mjs",
      "scripts/__tests__/publish-tarballs.test.mjs",
      "scripts/__tests__/daemon-packages.test.mjs",
      "scripts/__tests__/daemon-notices.test.mjs",
      "scripts/__tests__/native-services.test.mjs",
      "scripts/__tests__/native-service-notices.test.mjs",
      "scripts/__tests__/guest-notices.test.mjs",
      ".github/workflows/daemon-packages.yml",
      ".github/workflows/native-service-packages.yml"
    ]
  },
  {
    id: "node-catalog",
    title: "Exact node pack ownership and catalog metadata",
    harnesses: ["node-catalog"],
    paths: [
      "packages/node-catalog/",
      "packages/node-sdk/src/",
      "scripts/node-catalog/",
      "tools/oxlint/pack-boundaries/",
      "tools/oxlint/host-boundary/",
      "scripts/generate-node-catalog.mjs",
      "scripts/__tests__/node-catalog.test.mjs",
      "scripts/bump-version.mjs",
      "scripts/__tests__/bump-version.test.mjs",
      "packages/atlascloud-nodes/",
      "packages/audio-nodes/",
      "packages/automation-nodes/",
      "packages/blender-nodes/",
      "packages/code-nodes/",
      "packages/core-nodes/",
      "packages/data-nodes/",
      "packages/document-nodes/",
      "packages/elevenlabs-nodes/",
      "packages/fal-nodes/",
      "packages/game-nodes/",
      "packages/higgsfield-nodes/",
      "packages/huggingface-nodes/",
      "packages/image-nodes/",
      "packages/integration-nodes/",
      "packages/kie-nodes/",
      "packages/llm-nodes/",
      "packages/minimax-nodes/",
      "packages/replicate-nodes/",
      "packages/reve-nodes/",
      "packages/text-nodes/",
      "packages/together-nodes/",
      "packages/topaz-nodes/",
      "packages/transformers-js-nodes/",
      "packages/video-nodes/",
      "packages/whisper-cpp/"
    ]
  },
  {
    id: "comfy-templates",
    title: "Bundled ComfyUI API templates and editable examples",
    harnesses: ["comfy-templates"],
    paths: [
      "scripts/comfy-templates/",
      "packages/runtime/src/providers/comfy-template-",
      "packages/runtime/src/providers/comfy-gpu-",
      "packages/runtime/src/providers/comfy-ui-prompt.ts",
      "packages/runtime/tests/fixtures/comfy-templates/",
      "packages/base-nodes/nodetool/examples/nodetool-base/Comfy "
    ]
  },
  {
    id: "provider-codegen",
    title:
      "Generated FAL, KIE, and Replicate provider metadata (node manifests, node source)",
    harnesses: ["provider-codegen"],
    paths: [
      "packages/fal-codegen/",
      "packages/kie-codegen/",
      // Replicate's generator has no fixture-mode drift check of its own yet
      // (unlike fal/kie) — a diff here still runs the fal/kie selfcheck,
      // which is the closest real coverage until one is written.
      "packages/replicate-codegen/",
      "packages/fal-nodes/src/fal-manifest.json",
      "packages/kie-nodes/src/kie-manifest.json",
      "scripts/provider-codegen-check.mjs"
    ]
  },
  {
    id: "mutation-testing",
    title: "Mutation testing tool and its score report",
    harnesses: ["mutator"],
    paths: ["packages/mutator/", "scripts/mutation-score.mjs"]
  },
  {
    id: "deploy-image",
    title: "Deployed GHCR image (Fly.io / self-hosted)",
    harnesses: ["docker-smoke"],
    paths: [
      "Dockerfile",
      "docker-compose.yml",
      "scripts/docker-smoke.mjs"
    ]
  },
  {
    id: "guest-access",
    title: "Guest sign-in to shared documents",
    harnesses: ["guest-access-walk"],
    paths: [
      "packages/auth/src/providers/guest-session-token-provider.ts",
      "packages/websocket/src/lib/guest-access.ts",
      "packages/websocket/src/lib/guest-links.ts",
      "packages/websocket/src/lib/guest-session-service.ts",
      "packages/websocket/src/routes/guest-access.ts"
    ]
  },
  {
    id: "public-app-deployments",
    title: "Deployed mini apps (hidden URL, no login)",
    harnesses: ["app-session-route-walk", "public-app-browser"],
    paths: [
      "packages/websocket/src/lib/app-deployment-service.ts",
      "packages/websocket/src/lib/app-session-scope.ts",
      "packages/websocket/src/routes/public-apps.ts",
      "packages/auth/src/providers/app-session-token-provider.ts",
      "packages/models/src/application-deployment.ts",
      "web/src/components/applications/PublicAppPage.tsx",
      "web/tests/public-app/",
      "web/playwright.public-app.config.ts"
    ],
  },
  {
    id: "mobile",
    title: "Mobile app (documents via chat agent ui_* tools)",
    harnesses: ["mobile-document-tools"],
    // The harness covers the document tool path only. Screens, mini-app
    // widgets, chat transport and the game player have Jest tests in
    // mobile/ and no headless harness.
    paths: ["mobile/"]
  },
  {
    id: "electron-shell",
    title: "Electron shell (windows, IPC, menus, auto-update)",
    harnesses: ["electron-ipc-surface"],
    // The harness checks the IPC contract from source. Nothing boots the
    // packaged shell yet: that needs Playwright's Electron driver against a
    // built app, with backend-smoke for the server half.
    paths: ["electron/"]
  },
  {
    id: "api-server",
    title: "API server (Fastify HTTP + WebSocket routes)",
    harnesses: ["api-routes", "api-access-control"],
    paths: [
      "packages/websocket/", "packages/asset-services/", "packages/document-services/",
      "packages/document-cores/", "packages/document-cores-wasm/",
      "packages/error-trace-services/", "packages/pack-host/", "packages/project-services/",
      "packages/workflow-services/"
    ]
  },
  {
    id: "data-models",
    title: "Data models (SQLite/Postgres persistence, Drizzle ORM)",
    harnesses: ["data-models"],
    paths: ["packages/models/"]
  },
  {
    id: "analytics",
    title: "Product analytics (shared schema and client core)",
    harnesses: ["analytics"],
    paths: ["packages/analytics/"]
  },
  {
    id: "project-folders",
    title: "Project folders (folder index, asset files, workflow and timeline files)",
    harnesses: ["project-folders"],
    paths: [
      "packages/project-services/",
      "packages/asset-services/src/project-",
      "packages/runtime-core/src/workspace.ts",
      "packages/runtime-core/src/storage-workspace.ts",
      "packages/execution/src/service/project-folder.ts"
    ]
  },
  {
    id: "storage-and-security",
    title: "Storage, secrets, auth middleware, and config loading",
    harnesses: ["storage-and-security"],
    paths: [
      "packages/storage/",
      "packages/security/",
      "packages/auth/",
      "packages/config/"
    ]
  },
  {
    id: "domain-nodes",
    title: "Domain node packages (provider and media node factories)",
    harnesses: ["node-run", "validate", "node-pack-parity"],
    paths: [
      "packages/atlascloud-nodes/",
      "packages/audio-nodes/",
      "packages/automation-nodes/",
      "packages/code-nodes/",
      "packages/core-nodes/",
      "packages/data-nodes/",
      "packages/document-nodes/",
      "packages/elevenlabs-nodes/",
      "packages/fal-nodes/",
      // Shared by the node packages, not a node package itself: the blend-mode
      // catalog/WGSL functions (gpu), HuggingFace cache/discovery
      // (huggingface, paired with huggingface-nodes) and the C++ kernel
      // library as WebAssembly (kernels, used by audio-nodes and image-nodes).
      // CI groups gpu and huggingface with the `*-nodes` filter in
      // quality-checks.yml's test-packages-nodes leg.
      "packages/gpu/",
      "packages/huggingface/",
      "packages/kernels/",
      "packages/huggingface-nodes/",
      "packages/higgsfield-nodes/",
      "packages/image-nodes/",
      "packages/integration-nodes/",
      "packages/kie-nodes/",
      "packages/llm-nodes/",
      "packages/minimax-nodes/",
      "packages/nodes-utils/",
      "packages/replicate-nodes/",
      "packages/reve-nodes/",
      "packages/text-nodes/",
      "packages/together-nodes/",
      "packages/topaz-nodes/",
      "packages/transformers-js-nodes/",
      "packages/whisper-cpp/",
      "packages/video-nodes/",
      // Portable runner (graph + registry → a Request/Response handler); CI
      // groups it with the node packages for the same reason.
      "packages/workflow-runner/"
    ]
  },
  {
    id: "lipsync-studio",
    title: "Lipsync studio",
    harnesses: ["lipsync-studio"],
    paths: ["web/src/components/lipsync/", "web/src/stores/LipsyncStudioStore.ts", "web/tests/journeys/lipsync-studio.spec.ts"],
    gap:
      "The studio is a browser flow: LipsyncStudioStore chains two generate_media calls (speech, then audio_to_video " +
      "with person_consent) and its harness is a Playwright journey plus store tests. No CLI command or agent " +
      "capability runs that chain. An agent has generate_speech, and lip_sync only for a timeline clip with an " +
      "accepted voice-replacement candidate. A headless form would be one capability that takes text, voice, source " +
      "image and consent and runs the same two requests."
  },
  {
    id: "effects-gallery",
    title: "Effects gallery (effect presets applied to one picture)",
    // The journey drives the gallery against the hermetic server. effectsRun.ts
    // still builds the generate_media request in the browser, so its choices
    // have no headless check beyond the Jest suites.
    harnesses: ["effects-gallery-browser"],
    paths: [
      "web/src/components/effects/",
      "web/src/stores/EffectsGalleryStore.ts",
      "web/tests/journeys/effects-gallery.spec.ts"
    ]
  },
  {
    id: "chain-editor",
    title: "Chain editor (linear workflow editor)",
    harnesses: [],
    paths: ["web/src/components/chain_editor/", "web/src/components/workspace/WorkflowChainSurface.tsx"],
    gap:
      "UI-only editor. The chain-to-graph conversion (chainTypes.ts: autoMapInputs, buildConnections, chainToGraph) " +
      "lives in the web bundle and only Jest suites cover it. The saved result is an ordinary workflow, so " +
      "create_workflow, update_workflow and nodetool validate cover the output, not the chain model. A headless " +
      "driver would move chainTypes into protocol and expose chain edits as workflow operations."
  },
  {
    id: "presets",
    title: "Generation presets",
    harnesses: ["shared-services", "preset-ejection", "preset-compilation"],
    // The Effects Gallery template is regenerated from the effect presets, and
    // the presets suite fails when it drifts.
    paths: ["packages/presets/", "packages/base-nodes/nodetool/examples/nodetool-base/Effects Gallery.json", "scripts/presets/sync-effects-template.mjs"]
  },
  {
    id: "shared-services",
    title: "Shared service libraries (vector store, model pricing)",
    harnesses: ["shared-services"],
    paths: ["packages/vectorstore/", "packages/model-pricing/"]
  },
  {
    id: "repo-scripts",
    title: "Repo tooling scripts (scripts/)",
    harnesses: ["repo-scripts"],
    // Overlaps with the surfaces that claim individual scripts (bundle
    // staging, codegen drift, docker smoke); a diff there runs both.
    paths: ["scripts/"]
  },
  {
    id: "workflow-contracts",
    title: "GitHub workflow scripts and contract tests (.github/)",
    harnesses: ["workflow-contracts"],
    paths: [".github/scripts/", ".github/tests/"]
  },
  {
    id: "recipes",
    title: "Recipes (ordered chains of shipped examples)",
    harnesses: ["recipes"],
    // The manifests, the resolver behind the app's Examples listing, and the
    // site pages built from the same files. Overlaps the surfaces that claim
    // the packages and the site; a diff here runs both.
    paths: [
      "packages/base-nodes/nodetool/examples/recipes/",
      "packages/protocol/src/api-schemas/recipes.ts",
      "packages/websocket/src/lib/example-recipes.ts",
      "marketing/scripts/generate-recipes.mjs",
      "marketing/scripts/recipes.mjs",
      "marketing/src/app/recipes/",
      "marketing/src/data/recipes.ts"
    ]
  },
  {
    id: "marketing-site",
    title: "Marketing site (nodetool.ai)",
    harnesses: [],
    paths: ["marketing/"],
    gap:
      "A separate npm project with its own lockfile, so the root gate cannot " +
      "install it: marketing-ci.yml runs its typecheck, lint, Next build, " +
      "generated-data --check steps, a Playwright smoke suite and a route " +
      "loader against its own tree. The one part the root gate does reach is " +
      "the recipe pages, whose data comes from the shipped manifests — that " +
      "is the `recipes` harness above. A fuller harness would drive the built " +
      "site the way the debug harness drives the graph canvas."
  },
  {
    id: "harness-registry",
    title: "Harness registry (this file, its tests, capability sync)",
    harnesses: ["harness-audit"],
    paths: [
      "packages/cli-harness/src/harness/",
      "packages/cli-harness/src/commands/harness.ts",
      "packages/cli-harness/tests/harness-gate-cli.test.ts",
      "packages/cli-harness/tests/harness-registry.test.ts",
      "packages/cli-harness/tests/capability-coverage.test.ts",
      "scripts/sync-capability-coverage.mjs"
    ]
  },
  {
    id: "native-game-cpp",
    title: "Native C++ game document authoring and worker",
    harnesses: ["native-game-cpp"],
    paths: [
      "native/game/",
      "scripts/check-native-game.mjs",
      "packages/protocol/src/native-game.ts",
      "packages/protocol/scripts/generate-native-game-schema.ts",
      "packages/protocol/tests/fixtures/native-game/",
      "packages/websocket/src/lib/native-game-worker.ts",
      "packages/models/src/native-game.ts",
      "packages/websocket/src/trpc/routers/nativeGames.ts",
      "packages/websocket/tests/native-game"
    ]
  },
  {
    id: "native-game-player",
    title: "Native game player and prepared media",
    harnesses: ["native-game-player"],
    paths: [
      "native/game/src/render/", "native/game/src/player/", "native/game/src/assets/", "native/game/src/audio/",
      "native/game/CMakeLists.txt", "native/game/cmake/Player.cmake", "native/game/tests/RenderTest.cpp",
      "native/game/tests/player_test.py", "native/game/tests/player2d_test.py", "native/game/tests/player2d_",
      "native/game/tests/PostFXTest.cpp", "native/game/assets/",
      "native/game/tests/Sky3DTest.cpp", "native/game/tests/Decals3DTest.cpp", "native/game/tests/Hud3DTest.cpp",
      "native/game/tests/Effects3DTest.cpp", "native/game/tests/RenderProbe.cpp", "native/game/tests/MaterialRenderTest.cpp", "native/game/tests/PlayerInputTest.cpp", "native/game/tests/render_probe_test.py",
      "native/game/tests/ParticleMeshLifetimeTest.cpp",
      "native/game/tests/player3d_", "native/game/tests/player_camera",
      "packages/game-renderer/tests/fixtures/native-bsdf-reference/", "packages/game-renderer/tests/fixtures/native-normal-reference/",
      "packages/game-renderer/tests/fixtures/nativeBsdfReference.mjs", "packages/game-renderer/tests/fixtures/nativeNormalReference.mjs",
      "scripts/check-native-game-player.mjs"
    ]
  },
  {
    id: "native-game-service",
    title: "Native game service, CLI, and agent capabilities",
    harnesses: ["native-game-service"],
    paths: [
      "packages/game-runtime/src/native", "packages/game-runtime/tests/native-cpp.test.ts", "packages/game-runtime/tests/native-editor-client.test.ts", "packages/game-runtime/tests/native-frame-commands.test.ts",
      "packages/cli-game/src/commands/game-native-cpp.ts", "packages/cli-game/tests/game-native-cpp.test.ts",
      "packages/agents/src/capabilities/native-cpp-game", "packages/agents/tests/capabilities-native-cpp-game.test.ts",
      "scripts/check-native-game-service.mjs"
    ]
  },
  {
    id: "native-game-editor",
    title: "Native game Qt editor",
    harnesses: ["native-game-editor"],
    paths: [
      "native/game/CMakeLists.txt", "native/game/src/editor/", "native/game/src/render/", "native/game/qml/", "native/game/cmake/Editor.cmake",
      "native/game/tests/Editor", "native/game/tests/editor_ui_test.py", "scripts/check-native-game-editor.mjs",
      "packages/game-runtime/src/native-editor-client.ts", "packages/game-runtime/tests/native-editor-client.test.ts"
    ]
  },
  {
    id: "native-game-delivery",
    title: "Native game runtime distribution and export",
    harnesses: ["native-game-delivery"],
    paths: [
      "native/game/CMakeLists.txt", "native/game/cmake/Delivery.cmake", "native/game/scripts/check-delivery.mjs",
      "packages/game-runtime/scripts/native-game-export.mjs", "packages/game-runtime/scripts/stage-native-runtime.mjs",
      "scripts/lib/stage-package-assets.mjs", "scripts/__tests__/native-game-delivery.test.mjs", "scripts/check-native-game-delivery.mjs"
    ]
  },
  {
    id: "native-game-bench",
    title: "Native game simulation performance measurement",
    harnesses: ["native-game-bench"],
    paths: [
      "native/game/CMakeLists.txt", "native/game/src/core/", "native/game/src/physics/", "native/game/src/bench/", "native/game/benchmarks/", "native/game/scripts/benchmark", "scripts/check-native-game-bench.mjs"
    ]
  },
  {
    id: "native-game-cpp-browser",
    title: "Native browser simulation, presentation, and installed export",
    harnesses: ["native-game-cpp-browser"],
    paths: [
      "native/game/browser/", "native/game/src/browser/", "native/game/src/service/",
      "native/game/tests/native-wasm-parity.mjs",
      "packages/game-runtime/src/native-browser/", "packages/game-runtime/scripts/native-game-web-export.mjs",
      "packages/game-runtime/src/native.ts", "packages/cli-game/src/commands/game-native-cpp.ts", "packages/agents/src/capabilities/native-cpp-game",
      "packages/game-renderer/src/native-cpp/", "packages/game-renderer/src/standalone-native-player.ts",
      "packages/game-renderer/scripts/bundle-native-browser.mjs", "packages/game-renderer/tests/native-browser",
      "packages/game-renderer/scripts/check-native-browser-host.mjs", "packages/game-renderer/tests/native-frame-commands.test.ts",
      "packages/game-renderer/scripts/generate-native-postfx.mjs", "packages/game-renderer/tests/native-post3d.test.ts",
      "packages/game-renderer/tests/fixtures/native-bsdf-reference/", "packages/game-renderer/tests/fixtures/native-normal-reference/",
      "packages/game-renderer/tests/fixtures/nativeBsdfReference.mjs", "packages/game-renderer/tests/fixtures/nativeNormalReference.mjs",
      "native/game/assets/",
      "scripts/check-native-game-browser.mjs"
    ]
  },
  {
    id: "realtime-browser-comparison",
    title: "Realtime browser executor comparison and wasm32 preparation",
    harnesses: ["realtime-browser-comparison"],
    paths: ["native/realtime/spike/browser/"],
    gap: "Build the native offline executable and the pinned Emscripten/Emdawn candidate first. " +
      "The documented verification and benchmark commands need an installed Chrome or Chromium browser. " +
      "The native realtime workflow runs these checks; the default gate lists them as manual work."
  },
  {
    id: "realtime-audio-worklet-spike",
    title: "Realtime native and AudioWorklet offline parity spike",
    harnesses: ["realtime-audio-worklet-spike"],
    paths: ["native/realtime/spike/audio-worklet/"],
    gap:
      "The offline parity check needs clang with wasm-ld (or Zig) and an installed Chrome channel. " +
      "Run its documented build and verification commands separately from the root gate. " +
      "Live-device deadlines and the macOS M0 measurements remain separate qualification work."
  },
  {
    id: "realtime-portable-spikes",
    title: "Realtime buffered audio and recording analysis preparation",
    harnesses: ["realtime-portable-spikes"],
    paths: ["native/realtime/CMakeLists.txt", "native/realtime/.gitignore",
      "native/realtime/spike/buffered-audio/", "native/realtime/spike/qt-wgpu-surface/",
      "native/realtime/spike/sync/"],
    gap: "Configure native/realtime/build and build the runtime media package before running CTest. " +
      "The null audio backend and synthetic recording cannot qualify macOS scheduling, GPU contention or physical A/V sync."
  },
  {
    id: "realtime-offline",
    title: "Realtime offline plan execution and exports",
    harnesses: ["realtime-offline", "realtime-live-bench"],
    paths: ["native/realtime/src/", "native/realtime/include/", "native/realtime/schema/",
      "native/realtime/tests/", "native/realtime/scripts/", "native/realtime/budgets/",
      "native/realtime/cmake/", "native/realtime/CMakeLists.txt", "native/realtime/CMakePresets.json",
      "native/graph-runner/src/main.cpp", "native/graph-runner/CMakeLists.txt",
      "native/graph-runner/guest/host/gpu-catalog.mjs", ".github/workflows/native-realtime.yml"]
  },
  {
    id: "realtime-compiler",
    title: "Realtime graph-to-IR compiler",
    harnesses: ["realtime-compiler"],
    paths: ["packages/realtime-compiler/", "native/realtime/schema/"]
  },
  {
    id: "realtime-browser-audio",
    title: "Realtime wasm32 AudioWorklet executor and per-kernel browser parity",
    harnesses: ["realtime-browser-audio", "realtime-compiler"],
    paths: ["native/realtime/wasm/"]
  },
  {
    id: "native-graph-runner",
    title: "Native graph execution and editor local-run dependency",
    harnesses: ["native-graph-runner"],
    paths: [
      "native/graph-runner/",
      // The kernel library the runner links for its kernels capability.
      "native/kernels/",
      "scripts/check-native-graph-runner.mjs",
      "native/node-editor/CMakeLists.txt",
      "native/node-editor/src/server/WorkflowSession.cpp",
      "native/node-editor/src/server/WorkflowSession.h",
      "native/node-editor/tests/server/LocalRunTests.cpp"
    ],
    gap:
      "The check needs CMake, clang and libvips 8.18.7, libwebp 1.6.0 and Tesseract 5.5.3 built from " +
      "pinned sources. The dedicated native-graph-runner workflow provides them, while the root gate " +
      "lists the check as manual work."
  },
  {
    id: "native-runtime",
    title: "Native services, native runtime package wrapper, graph-runner client, and document-service runtime",
    harnesses: ["native-runtime"],
    paths: ["packages/native-services/", "packages/native-runtime/", "packages/service-runtime/"]
  },
  {
    id: "native-guest-contract",
    title: "Native graph runner guest bundle and module contract",
    harnesses: ["native-guest-contract"],
    // The packages whose sources the default guest bundle contains, read from
    // its esbuild metafile. A new import of a host package in any of them
    // must be classified in guest/module-contract.mjs, and the native
    // workflow does not run for most of them. packages/compute is bundled
    // too and is claimed by the compute-workers surface.
    paths: [
      "native/graph-runner/guest/",
      "packages/agents/src/", "packages/app-runtime/src/", "packages/asset-services/src/",
      "packages/audio-nodes/src/", "packages/automation-nodes/src/", "packages/browser/src/",
      "packages/code-nodes/src/", "packages/core-nodes/src/", "packages/daemon-store/src/",
      "packages/data-nodes/src/", "packages/database-sqlite/src/", "packages/document-nodes/src/",
      "packages/document-processing/src/", "packages/execution/src/",
      "packages/execution-core/src/", "packages/game-nodes/src/", "packages/game-runtime/src/",
      "packages/gpu/src/", "packages/image-editor/src/", "packages/image-nodes/src/",
      "packages/kernels/src/", "packages/llm-nodes/src/", "packages/model-pricing/src/",
      "packages/model3d/src/", "packages/models/src/", "packages/models-core/src/",
      "packages/node-catalog/src/", "packages/node-sdk/src/", "packages/nodes-utils/src/",
      "packages/pack-core/src/", "packages/presets/src/", "packages/protocol/src/",
      "packages/runtime/src/", "packages/runtime-core/src/", "packages/sandbox-runtime/src/",
      "packages/security/src/", "packages/security-core/src/", "packages/storage/src/",
      "packages/storyboard/src/", "packages/text-nodes/src/", "packages/timeline/src/", "packages/timeline-core/src/",
      "packages/vectorstore/src/", "packages/video-nodes/src/"
    ]
  },
  {
    id: "native-node-editor",
    title: "Native workflow graph editor (Widgets and Qt Quick)",
    harnesses: ["native-node-editor"],
    // native/media is the asset gallery module that only the editor builds.
    paths: ["native/node-editor/", "native/media/"],
    gap:
      "Run the native check with CMake, Ninja, a C++20 compiler and Qt 6.12 development libraries. " +
      "Graph runner dependencies may require network access on first configure. The root gate lists this check as manual work. " +
      "Platform input, accessibility and installed-app rendering require separate acceptance."
  },
  {
    id: "native-chat",
    title: "Native chat component (C++/Qt Quick)",
    harnesses: ["native-chat"],
    paths: ["native/chat/"],
    gap:
      "The native check requires Qt development libraries and CMake. Dedicated native CI supplies them. " +
      "The root gate lists it as manual work. Installed-artifact, accessibility " +
      "and IME checks remain platform-specific."
  },
  {
    id: "native-host",
    title: "Flat native Host domain modules (C++20 and Qt bridge)",
    harnesses: ["native-host"],
    paths: [
      "native/core/",
      "native/datastore/",
      "native/net/",
      "native/qt-bridge/",
      "native/media-store/",
      "native/documents/",
      "native/rows/",
      "native/providers/",
      "native/secrets/",
      "native/settings/",
      "packages/service-module/"
    ],
    gap:
      "Run the affected native domain module checks with CMake, Ninja, a C++20 compiler and Qt 6.12 development libraries " +
      "(for qt-bridge). The dedicated native-graph-runner workflow builds and tests each affected module under Release, " +
      "ASan+UBSan and TSan, while the root gate lists this check as manual work."
  },
  {
    id: "native-ui-primitives",
    title: "Native Qt presentation library and migrated feature chrome",
    harnesses: ["native-ui-design", "native-ui-interactions"],
    paths: [
      "native/ui_primitives/",
      "native/chat/qml/",
      "native/node-editor/qml/",
      "native/node-editor/src/ui/",
      "native/model-picker/qml/",
      "native/media/",
      "native/entities/",
      "native/storyboard/",
      "native/timeline/qml/",
      "native/timeline/src/"
    ],
    gap:
      "The standalone native-ui-primitives workflow builds and tests with Qt on each supported OS. " +
      "The root gate runs the Python design checks and lists Qt interaction tests as manual work. " +
      "Screen-reader, IME and physical mixed-DPI screen checks require platform review."
  },
  {
    id: "native-timeline",
    title: "Native timeline prototype (C++/Qt/FFmpeg, native/timeline/)",
    harnesses: [
      "native-timeline-plan",
      "native-timeline-bench",
      "native-timeline-media",
      "native-timeline-videotoolbox",
      "native-timeline-scrub",
      "native-timeline-golden",
      "native-timeline-server",
      "native-timeline-audio",
      "native-timeline-package"
    ],
    paths: ["native/timeline/"],
    gap:
      "These checks need a Qt and media build of native/timeline/. The dedicated native-timeline " +
      "workflow provides platform builds, while the root gate lists them as manual work. " +
      "Hardware decode, physical window behavior and frame budgets still require a reference machine."
  },
  {
    id: "mcp-connections",
    title: "External MCP OAuth connections (CLI, OAuth flow, generation profiles, spend policy, durable recovery)",
    harnesses: ["mcp-connections-cli"],
    paths: [
      "packages/cli-mcp/src/commands/connections.ts",
      "packages/runtime/src/providers/mcp-service-profile.ts",
      "packages/runtime/src/providers/mcp-generation-provider.ts",
      "packages/runtime/src/providers/mcp-profiles/"
    ]
  }
];

/**
 * Package/app directories with no `SurfaceEntry.paths` prefix pointing into
 * them, and why: what a diff there cannot verify headlessly today, and what
 * closing the gap would need. This is the layer below `SurfaceEntry.gap` — a
 * surface can be uncovered by a *harness* and still claim its paths (mobile,
 * electron-shell do exactly that); an entry here has no *surface* touching it
 * at all, so a diff under it selects nothing in `nodetool harness gate` and
 * `auditPathClaims` would report it silently otherwise.
 *
 * Every directory under `packages/`, plus `web/`, `electron/`, `mobile/`,
 * must appear in some `SurfaceEntry.paths` or here —
 * `tests/harness-registry.test.ts` walks the real repo and fails the build on
 * one that is in neither.
 */
export const UNCLAIMED_PATHS: Record<string, string> = {
  ".design-sync/":
    "Preview stubs and config for syncing ui_primitives into the external " +
    "design tool; nothing in the repo builds or runs them. The primitives " +
    "they render are covered by the web surface.",
  "examples/nextjs-vercel/":
    "Deployment example app. CI typechecks it (`npm run typecheck:examples`); " +
    "its `next build` costs minutes and belongs to deploys, not the PR gate. " +
    "No harness drives it headlessly.",
  "examples/nextjs-cloudflare/":
    "Deployment example app, same standing as examples/nextjs-vercel/: " +
    "typechecked in CI, built only on deploy, no headless harness.",
  "experiments/quickjs-providers/":
    "Standalone experiment that runs the provider classes in a native " +
    "QuickJS-ng host. Its scripts need a CMake build of host/ and run by " +
    "hand (see its README.md). Nothing in the product imports it, so no " +
    "surface owns it.",
  "native/parity/":
    "The native vs web parity harness is a manual tool for choosing native " +
    "editor work, kept out of the gate on purpose. Its runner needs a Qt " +
    "build and Chromium. `npm run test:affected` runs its census check and " +
    "unit tests for a diff here (PATH_CHECKS in scripts/test-affected.mjs).",
  "packages/daemon-client/":
    "The Node client of the nodetool-daemon wire protocol. No harness " +
    "drives it: `npm run test:affected` runs its unit tests, and its " +
    "`test:loopback` suite needs a built daemon. The native daemon suites " +
    "check the same wire fixtures (tst_daemon_wire).",
  "packages/sdk/":
    "Generated TypeScript client re-exporting the tRPC/WebSocket surface; " +
    "has no test script of its own (build + lint only) — exercised " +
    "indirectly through the `api-routes` suite it wraps.",
  "packages/system-skills/":
    "Not an npm workspace, just SKILL.md files staged into the packaged " +
    "backend by scripts/bundle-backend.mjs; verify-backend-bundle.mjs " +
    "checks every directory ships, shipped-skill-names.test.ts checks the " +
    "calls each one names against the registry, and check-agents-docs.mjs " +
    "checks the frontmatter name, the one-document rule and the " +
    ".claude/skills symlinks.",
  "wrong-stack-explainer/":
    "Static HTML explainer for the wrong.systems integration plan, opened " +
    "by hand in a browser. Nothing builds, imports or ships it, and no " +
    "harness drives it."
};

/**
 * Whether a repo-relative file sits under a directory {@link UNCLAIMED_PATHS}
 * already documents as having no harness. `nodetool harness gate` uses this so
 * a diff touching such a directory is not reported as an unmapped code file —
 * the judgement, and its reason, are already recorded above.
 */
export function isUnclaimedPath(file: string): boolean {
  const path = normalizeGatePath(file);
  return Object.keys(UNCLAIMED_PATHS).some((prefix) => path.startsWith(prefix));
}

/**
 * Repo-relative, forward-slashed, with no leading `./`. Surface paths are
 * written that way; a file passed on the command line (`gate ./packages/…`,
 * or a Windows `packages\…`) otherwise matched no prefix and failed the gate
 * as an unmapped code file.
 */
function normalizeGatePath(file: string): string {
  return file.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

interface HarnessAuditResult {
  surfaces: Array<{
    id: string;
    title: string;
    harnesses: string[];
    covered: boolean;
    gap?: string;
  }>;
  coveredCount: number;
  gapCount: number;
  /** Surface entries with no harness and no gap note — always a defect. */
  undocumentedGaps: string[];
  /** Harness ids referenced by a surface but missing from HARNESSES. */
  unknownHarnessRefs: string[];
  /** Harness ids no surface references. */
  orphanHarnesses: string[];
}

export function auditHarnessCoverage(
  harnesses: HarnessEntry[] = HARNESSES,
  surfaces: SurfaceEntry[] = SURFACES
): HarnessAuditResult {
  const known = new Set(harnesses.map((h) => h.id));
  const referenced = new Set<string>();
  const unknownHarnessRefs: string[] = [];
  const undocumentedGaps: string[] = [];

  const rows = surfaces.map((s) => {
    for (const id of s.harnesses) {
      referenced.add(id);
      if (!known.has(id)) unknownHarnessRefs.push(`${s.id} → ${id}`);
    }
    const covered = s.harnesses.length > 0;
    if (!covered && !s.gap) undocumentedGaps.push(s.id);
    return {
      id: s.id,
      title: s.title,
      harnesses: s.harnesses,
      covered,
      ...(s.gap && { gap: s.gap })
    };
  });

  return {
    surfaces: rows,
    coveredCount: rows.filter((r) => r.covered).length,
    gapCount: rows.filter((r) => !r.covered).length,
    undocumentedGaps,
    unknownHarnessRefs,
    orphanHarnesses: harnesses
      .map((h) => h.id)
      .filter((id) => !referenced.has(id) && id !== "affected")
  };
}

/**
 * Directories under `packages/` (plus `web/`, `electron/`, `mobile/`) that no
 * `SurfaceEntry.paths` prefix and no `UNCLAIMED_PATHS` entry references. A
 * non-empty result means a diff under one of them selects nothing in
 * `nodetool harness gate` — silently, since no surface even names the path.
 *
 * `rootDirs` are repo-relative directory paths (e.g. `"packages/models"`, a
 * trailing slash is added if missing). A directory is claimed when some
 * surface path or `UNCLAIMED_PATHS` key falls inside it, equals it, or is one
 * of its ancestors — the same "prefix either way" relationship `planGate`
 * uses to route a changed file to a surface.
 */
export function auditPathClaims(
  rootDirs: string[],
  surfaces: SurfaceEntry[] = SURFACES,
  unclaimed: Record<string, string> = UNCLAIMED_PATHS
): string[] {
  const claims = [
    ...surfaces.flatMap((s) => s.paths),
    ...Object.keys(unclaimed)
  ];
  return rootDirs.filter((dir) => {
    const prefix = dir.endsWith("/") ? dir : `${dir}/`;
    return !claims.some((p) => p.startsWith(prefix) || prefix.startsWith(p));
  });
}

// ---------------------------------------------------------------------------
// The gate: diff → touched surfaces → selfchecks to run.
// ---------------------------------------------------------------------------

export interface GateCheck {
  harnessId: string;
  command: string;
  cost: "cheap" | "expensive";
  /** The selfcheck's `suiteOnly`: `test:affected` already runs these suites. */
  suiteOnly: boolean;
  /** Touched surfaces this check verifies. */
  surfaces: string[];
}

export interface GatePlan {
  changedFiles: string[];
  /**
   * Touched surfaces with the files that touched them. `viaDependency` marks
   * a surface touched only because a workspace holding one of its paths is
   * downstream of a changed workspace (`files` may then be empty).
   */
  surfaces: Array<{ id: string; files: string[]; viaDependency?: boolean }>;
  /** Deduped selfchecks for every harness covering a touched surface. */
  checks: GateCheck[];
  /**
   * Harnesses covering touched surfaces that have no selfcheck — they need a
   * target, key, or model, so the gate can only name them, not run them.
   */
  manual: Array<{ harnessId: string; command: string; surfaces: string[] }>;
  /** Touched surfaces with no harness at all (documented gaps). */
  uncoveredSurfaces: string[];
  /** Changed files no surface claims and no global rule absorbs. */
  unmappedFiles: string[];
  /**
   * Changed files that force the whole selfcheck set (`isGlobalGateFile`).
   * When non-empty, `checks` holds every selfcheck.
   */
  globalFiles: string[];
}

/**
 * Select checks for a diff. Without `packages`, a surface is touched only by a
 * changed path under one of its prefixes. With them, a surface is also touched
 * when one of its paths lies inside a workspace downstream of a changed one,
 * since its code then runs against changed code (`viaDependency`).
 */
export function planGate(
  files: string[],
  harnesses: HarnessEntry[] = HARNESSES,
  surfaces: SurfaceEntry[] = SURFACES,
  packages?: PackageInfo[]
): GatePlan {
  const changedFiles = [...new Set(files.map(normalizeGatePath))];
  const byId = new Map(harnesses.map((h) => [h.id, h]));
  const touched = new Map<string, string[]>();
  const viaDependency = new Set<string>();
  const unmappedFiles: string[] = [];
  const globalFiles = changedFiles.filter(isGlobalGateFile);

  for (const file of changedFiles) {
    if (isGlobalGateFile(file)) continue;
    let matched = false;
    for (const s of surfaces) {
      if (s.paths.some((p) => file === p || file.startsWith(p))) {
        matched = true;
        const files = touched.get(s.id) ?? [];
        files.push(file);
        touched.set(s.id, files);
      }
    }
    if (!matched) unmappedFiles.push(file);
  }

  if (packages) {
    const dirs = computeAffected(changedFiles, packages)
      .affected.map((name) => packages.find((p) => p.name === name)?.dir)
      .filter((d): d is string => d !== undefined)
      .map((d) => d.replace(/^\.\//, "").replace(/\/+$/, ""));
    for (const s of surfaces) {
      if (touched.has(s.id)) continue;
      const inside = s.paths.some((p) =>
        dirs.some((d) => p === d || p.startsWith(`${d}/`))
      );
      if (inside) {
        touched.set(s.id, []);
        viaDependency.add(s.id);
      }
    }
  }

  const checkByHarness = new Map<string, GateCheck>();
  const manualByHarness = new Map<
    string,
    { harnessId: string; command: string; surfaces: string[] }
  >();
  const uncoveredSurfaces: string[] = [];

  for (const s of surfaces) {
    if (!touched.has(s.id)) continue;
    if (s.harnesses.length === 0) {
      uncoveredSurfaces.push(s.id);
      continue;
    }
    for (const id of s.harnesses) {
      const h = byId.get(id);
      if (!h) continue;
      if (h.selfcheck) {
        const existing = checkByHarness.get(id);
        if (existing) {
          existing.surfaces.push(s.id);
        } else {
          checkByHarness.set(id, {
            harnessId: id,
            command: h.selfcheck.command,
            cost: h.selfcheck.cost,
            suiteOnly: h.selfcheck.suiteOnly ?? false,
            surfaces: [s.id]
          });
        }
      } else {
        const existing = manualByHarness.get(id);
        if (existing) {
          existing.surfaces.push(s.id);
        } else {
          manualByHarness.set(id, {
            harnessId: id,
            command: h.command,
            surfaces: [s.id]
          });
        }
      }
    }
  }

  // A global file selects every selfcheck, as `--all` does; surfaces it
  // would not otherwise name stay with an empty list.
  if (globalFiles.length > 0) {
    for (const h of harnesses) {
      if (!h.selfcheck || checkByHarness.has(h.id)) continue;
      checkByHarness.set(h.id, {
        harnessId: h.id,
        command: h.selfcheck.command,
        cost: h.selfcheck.cost,
        suiteOnly: h.selfcheck.suiteOnly ?? false,
        surfaces: []
      });
    }
  }

  return {
    changedFiles,
    surfaces: [...touched.entries()].map(([id, files]) => ({
      id,
      files,
      ...(viaDependency.has(id) && { viaDependency: true })
    })),
    checks: [...checkByHarness.values()],
    manual: [...manualByHarness.values()],
    uncoveredSurfaces,
    unmappedFiles,
    globalFiles
  };
}

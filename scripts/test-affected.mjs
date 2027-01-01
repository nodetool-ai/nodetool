#!/usr/bin/env node
/**
 * `npm run test:affected` — run only the suites that depend on changed code.
 *
 * The full pass (`npm run test:packages && npm run test`) is minutes of wall
 * clock, and an agent about to commit a two-file change pays it in full. This
 * maps the diff onto workspaces with the same `computeAffected` behind
 * `nodetool affected` — the owning workspace plus its downstream closure — and
 * then runs, per target:
 *
 *   - backend packages: `turbo run test` filtered to the affected packages, so
 *     their dependencies still build (`test` dependsOn `^build`);
 *   - web/electron/mobile: `jest --findRelatedTests <changed files>` when only
 *     that app's own files changed, and the app's whole suite when a package it
 *     depends on changed — jest's dependency graph stops at the workspace root,
 *     so a change inside `node_modules/@nodetool-ai/*` is invisible to it;
 *   - the checks `PATH_CHECKS` names for a file outside every workspace that
 *     has known coverage (the example generators, the backend bundle scripts);
 *   - everything, when any other changed file belongs to no workspace and is
 *     not documentation (root configs, other `scripts/`, the lockfile).
 *
 * Flags: `--base <ref>` (default: merge-base with origin/main, plus the working
 * tree), `--all` (skip selection), `--dry-run` (print the plan), `--gate`
 * (also print `nodetool harness gate`'s plan for the same changed files —
 * see AGENTS.md § Mandatory Post-Change Verification), or explicit file paths
 * to ask what a given change would select.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Apps whose tests are Jest suites rooted at their own directory, keyed by
 * repo-relative dir. Their package names are not their dirs (web is `nodetool`,
 * electron is `nodetool-electron`), so the names are read from disk.
 */
export const APPS = {
  web: ["npm", "test", "--workspace=web", "--"],
  electron: ["npm", "test", "--workspace=electron", "--"],
  mobile: ["npm", "--prefix", "mobile", "test", "--"]
};

/**
 * Mobile is deliberately not a root workspace (see the pitfalls in AGENTS.md),
 * so its dependency on NodeTool packages is absent from its package.json:
 * metro, tsconfig and jest compile `@nodetool-ai/app-runtime` from source, and
 * protocol is built before its typecheck.
 */
export const MOBILE_DEPS = ["@nodetool-ai/protocol", "@nodetool-ai/app-runtime"];

/**
 * Changed files that cannot change the outcome of a test run. A shipped
 * skill's SKILL.md is product content that the agents suites read, not prose.
 */
export const DOC_ONLY =
  /^(?!packages\/system-skills\/)(?:(?:.*\/)?[^/]+\.mdx?$|docs\/|\.github\/|\.claude\/|\.vscode\/|LICENSE$|\.gitignore$|glama\.json$)/;

const VALIDATE_EXAMPLES = {
  label: "validate-examples",
  command: "node",
  args: ["scripts/validate-examples.mjs"]
};

/**
 * The CMake projects under native/ whose ctest tests
 * `scripts/test-affected-native.mjs` selects from each build's dependency
 * model. One run covers every project, so a change that spans several still
 * runs one step.
 */
export const NATIVE_CTEST = {
  label: "native ctest: affected tests",
  command: "node",
  args: ["scripts/test-affected-native.mjs"]
};

function websocketTest(name) {
  return {
    label: `websocket: tests/${name}.test.ts`,
    command: "npm",
    args: ["run", "test", "--workspace=packages/websocket", "--", `tests/${name}.test.ts`]
  };
}

/**
 * Files outside every workspace whose coverage is known, and the checks that
 * cover them. A changed file collects the steps of every entry it matches.
 * The example generators write bundles into `packages/base-nodes`, so a change
 * to a generator alone is checked by what reads those bundles. The marketing
 * site is a separate npm project that `marketing-ci.yml` tests, and no root
 * suite reads its files.
 */
const NATIVE_GAME_CHECK = { label: "native game: build and CTest", command: "node", args: ["scripts/check-native-game.mjs"] };
/**
 * The worker binary alone, for TypeScript suites that spawn it when no native
 * game source changed. The full check adds the test executables and ctest.
 */
export const NATIVE_GAME_WORKER = { label: "native game: build worker", command: "node", args: ["scripts/check-native-game.mjs", "--worker"] };
const NATIVE_GAME_SOURCES = /^(?:packages\/protocol\/(?:src\/native-game\.ts|scripts\/generate-native-game-schema\.ts|tests\/fixtures\/native-game\/)|native\/game\/|scripts\/check-native-game\.mjs$)/;
const NATIVE_GAME_STAGING_CHECK = { label: "native game delivery: staging regressions", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/native-game-delivery.test.mjs"] };
const EDITOR_WASM_CHECK = {
  label: "editor document core assets",
  command: "node",
  args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/editor-wasm-assets.test.mjs"]
};
const TIMELINE_SAMPLE_CHECK = {
  label: "Timeline sample and benchmark browser bundles",
  command: "node",
  args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/timeline-sample-bundle.test.mjs"]
};
// The Pi SDK and the plugin's own tests use its separate Node toolchain.
// The root graph still checks its source boundary and offline staging.
const PI_CANVAS_CHECK = {
  label: "Pi Roam Canvas",
  command: "node",
  args: [
    "scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts",
    "scripts/__tests__/pi-roam-canvas.test.mjs", "scripts/__tests__/setup-pi-roam-canvas.test.mjs"
  ]
};
const PI_EDITORS_CHECK = {
  label: "Pi Roam editors",
  command: "node",
  args: [
    "scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts",
    "scripts/__tests__/pi-roam-editors.test.mjs", "scripts/__tests__/pi-roam-history.test.mjs"
  ]
};

export const PATH_CHECKS = [
  {
    path: /^(?:plugins\/pi-roam-canvas\/|scripts\/(?:setup-pi-roam(?:-canvas)?\.mjs|__tests__\/(?:setup-)?pi-roam-canvas\.test\.mjs)$)/,
    steps: [PI_CANVAS_CHECK]
  },
  {
    path: /^(?:plugins\/pi-roam-(?:connect|timeline|sketch|shared)\/|scripts\/(?:setup-pi-roam\.mjs|__tests__\/pi-roam-(?:editors|history)\.test\.mjs)$)/,
    steps: [PI_EDITORS_CHECK]
  },
  { path: /^scripts\/__tests__\/editor-wasm-assets\.test\.mjs$/, steps: [EDITOR_WASM_CHECK] },
  { path: /^scripts\/(?:lib\/timeline-browser-bundle|__tests__\/timeline-sample-bundle\.test)\.mjs$/, steps: [TIMELINE_SAMPLE_CHECK] },
  {
    path: /^(?:examples\/jsscript-editor\/|scripts\/(?:(?:lib\/editor-packages|check-editor-boundaries|editor-packed-consumer)\.mjs|__tests__\/(?:check-editor-boundaries|editor-packed-consumer)\.test\.mjs|fixtures\/(?:ui(?:-fonts)?|canvas-stage|document-client|editor-host-[\w-]+|[\w-]+-editor)\.tsx?)$)/,
    steps: [
      { label: "editor dependencies", command: "node", args: [
        "scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts",
        "scripts/__tests__/check-editor-boundaries.test.mjs",
        "scripts/__tests__/editor-packed-consumer.test.mjs"
      ] },
      { label: "editor import inventory", command: "node", args: ["scripts/check-editor-boundaries.mjs"] }
    ]
  },
  {
    path: /^(?:scripts\/check-native-game-browser\.mjs|native\/game\/(?:tests\/native-wasm-parity\.mjs|assets\/[^/]+))$/,
    steps: [{ label: "native game browser: installed static export", command: "node", args: ["scripts/check-native-game-browser.mjs"] }]
  },
  {
    path: /^scripts\/__tests__\/native-game-wrapper\.test\.mjs$/,
    steps: [{ label: "native game GUI isolation", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/native-game-wrapper.test.mjs"] }]
  },
  {
    path: /^(?:native\/game\/(?:src\/editor\/|qml\/|cmake\/Editor\.cmake$|tests\/(?:Editor[^/]*\.cpp|editor_ui_test\.py)$)|scripts\/check-native-game-editor\.mjs$)/,
    steps: [{ label: "native game editor: transactions and UI", command: "node", args: ["scripts/check-native-game-editor.mjs"] }]
  },
  {
    path: /^(?:native\/game\/(?:cmake\/Delivery\.cmake$|scripts\/check-delivery\.mjs$)|scripts\/check-native-game-delivery\.mjs$)/,
    steps: [{ label: "native game delivery: standalone install", command: "node", args: ["scripts/check-native-game-delivery.mjs"] }]
  },
  {
    path: /^(?:native\/game\/(?:src\/bench\/|benchmarks\/|scripts\/benchmark)|scripts\/check-native-game-bench\.mjs$)/,
    steps: [{ label: "native game bench: workload measurements", command: "node", args: ["scripts/check-native-game-bench.mjs"] }]
  },
  {
    path: /^scripts\/check-native-game-service\.mjs$/,
    steps: [{ label: "native game service: authoring loop", command: "node", args: ["scripts/check-native-game-service.mjs"] }]
  },
  {
    path: /^scripts\/(?:lib\/stage-package-assets\.mjs|__tests__\/native-game-delivery\.test\.mjs)$/,
    steps: [NATIVE_GAME_STAGING_CHECK]
  },
  {
    path: /^(?:native\/game\/(?:src\/(?:render|player|assets|audio)\/|assets\/|cmake\/Player\.cmake$|tests\/(?:(?:RenderTest|RenderProbe|MaterialRenderTest|PlayerInputTest|PostFXTest|Sky3DTest|Decals3DTest|Hud3DTest|Effects3DTest|ParticleMeshLifetimeTest)\.cpp|(?:player(?:2d|3d|_)[^/]*|render_probe_test)\.py)$)|scripts\/check-native-game-player\.mjs$)/,
    steps: [{ label: "native game player: build and capture", command: "node", args: ["scripts/check-native-game-player.mjs"] }]
  },
  {
    path: /^(?:native\/game\/|scripts\/check-native-game\.mjs$)/,
    steps: [NATIVE_GAME_CHECK]
  },
  {
    path: /^native\/(?:ui_primitives|files|media-player|document-editor)\//,
    steps: [
      { label: "native UI: design contracts", command: "python3", args: ["native/ui_primitives/tools/check_design.py", "--strict"] },
      { label: "native UI: dependency boundaries", command: "python3", args: ["native/ui_primitives/tools/check_dependencies.py"] },
      { label: "native UI: performance ratchet", command: "python3", args: ["native/ui_primitives/tools/check_performance.py"] }
    ]
  },
  {
    path: /^native\/[^/]+\/(?:qml|src)\//,
    steps: [
      { label: "native UI: performance ratchet", command: "python3", args: ["native/ui_primitives/tools/check_performance.py"] }
    ]
  },
  { path: /^native\/(?:audio-io|code-editor|core|datastore|document-editor|documents|files|gpu-preview|graph-runner|jobs|kernels|legacy-server-client|media-player|media-store|model-picker|net|node-editor|protocol|providers|qt-bridge|realtime|rows|secrets|server-session|settings|storyboard|timeline|timeline-player)\//, steps: [NATIVE_CTEST] },
  {
    path: /^native\/parity\//,
    steps: [
      { label: "native parity: census", command: "node", args: ["native/parity/census.mjs", "--check"] },
      { label: "native parity: unit tests", command: "node", args: ["--test", "native/parity/tests/census.test.mjs", "native/parity/tests/run.test.mjs"] }
    ]
  },
  {
    path: /^native\/chat\//,
    steps: [{ label: "native chat: build and conformance", command: "node", args: ["native/chat/scripts/check.mjs"] }]
  },
  {
    path: /^scripts\/(?:provider-model-gaps\.mjs|provider-gaps\/|__tests__\/provider-model-gaps\.test\.mjs)/,
    steps: [{ label: "provider model gap and drift helpers", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/provider-model-gaps.test.mjs"] }]
  },
  {
    path: /^scripts\/(?:code-health\.mjs|code-health\/dashboard\.html|__tests__\/code-health\.test\.mjs)/,
    steps: [{ label: "code-health dashboard", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/code-health.test.mjs"] }]
  },
  {
    path: /^scripts\/(?:code-health-native\.mjs|native-complexity\.mjs|code-health\.mjs|crap-score\.mjs|test-affected-native\.mjs|code-health\/native-dashboard\.html|__tests__\/(?:code-health-native|native-complexity)\.test\.mjs)$/,
    steps: [
      {
        label: "native code-health dashboard",
        command: "node",
        args: [
          "scripts/run-vitest.mjs",
          "run",
          "--config",
          "vitest.config.ts",
          "scripts/__tests__/native-complexity.test.mjs",
          "scripts/__tests__/code-health-native.test.mjs"
        ]
      }
    ]
  },
  {
    path: /^scripts\/(?:ci-plan\.mjs|__tests__\/ci-plan\.test\.mjs)$/,
    steps: [{ label: "CI planning regressions", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/ci-plan.test.mjs"] }]
  },
  {
    path: /^scripts\/(?:test-affected\.mjs|smoke-backend-bundle\.mjs|check-linux-isa-baseline\.mjs|__tests__\/(?:test-affected|smoke-backend-bundle|desktop-release-recovery|check-linux-isa-baseline)\.test\.mjs)$/,
    steps: [{ label: "script regressions", command: "npm", args: ["run", "test:scripts"] }]
  },
  {
    path: /^scripts\/(?:(?:test-affected-native|native-ci-test-selection)\.mjs$|__tests__\/(?:(?:test-affected-native|native-ci-test-selection)\.test\.mjs$|fixtures\/test-affected-native\/))/,
    steps: [{ label: "native test selection", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/test-affected-native.test.mjs", "scripts/__tests__/native-ci-test-selection.test.mjs"] }]
  },
  {
    // native/.clang-tidy feeds only this lint, which the native CI jobs run.
    path: /^(?:native\/\.clang-tidy$|scripts\/(?:native-(?:lint|server-ratchet)\.mjs|__tests__\/native-(?:lint|server-ratchet)\.test\.mjs)$)/,
    steps: [{ label: "native lint helpers", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/native-lint.test.mjs", "scripts/__tests__/native-server-ratchet.test.mjs"] }]
  },
  {
    path: /^scripts\/(?:bump-version\.mjs|__tests__\/bump-version\.test\.mjs)$/,
    steps: [{ label: "catalog version bump", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/bump-version.test.mjs"] }]
  },

  {
    path: /^scripts\/(?:node-catalog\/|generate-node-catalog\.mjs$|__tests__\/node-catalog\.test\.mjs$)/,
    steps: [
      { label: "node catalog generator", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/node-catalog.test.mjs"] },
      { label: "node catalog drift", command: "npm", args: ["run", "check:node-catalog"] }
    ]
  },
  {
    path: /^(?:scripts\/__tests__\/browser-tracing-stub\.test\.mjs|web\/vite-node-stubs\/tracing-stub\.js)$/,
    steps: [{ label: "browser tracing shim", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/browser-tracing-stub.test.mjs"] }]
  },
  {
    path: /^scripts\/(example-timelines\/|render-example-timeline\.mjs$)/,
    steps: [VALIDATE_EXAMPLES, websocketTest("example-timelines")]
  },
  {
    path: /^scripts\/(example-storyboards\/|build-example-storyboards\.mjs$)/,
    steps: [
      {
        label: "build-example-storyboards --check",
        command: "node",
        args: ["scripts/build-example-storyboards.mjs", "--check"]
      },
      VALIDATE_EXAMPLES,
      websocketTest("example-storyboards")
    ]
  },
  { path: /^scripts\/validate-examples\.mjs$/, steps: [VALIDATE_EXAMPLES] },
  {
    // The `desktop-backend` surface in the harness registry runs the same smoke.
    path: /^scripts\/(bundle-backend|backend-server-build-options|verify-backend-bundle|smoke-backend-bundle)\.mjs$/,
    steps: [{ label: "backend:smoke", command: "npm", args: ["run", "backend:smoke"] }]
  },
  {
    path: /^scripts\/(?:bundle-backend\.mjs|backend-server-build-options\.mjs|__tests__\/backend-server-build-options\.test\.mjs)$/,
    steps: [{ label: "backend bundle class names", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/backend-server-build-options.test.mjs"] }]
  },
  {
    path: /^scripts\/verify-backend-bundle\.mjs$/,
    steps: [
      {
        label: "electron: verifyBackendBundle.test.ts",
        command: "npm",
        args: [...APPS.electron.slice(1), "src/__tests__/verifyBackendBundle.test.ts"]
      }
    ]
  },
  { path: /^marketing\//, steps: [] },
  // Engineering skills and their helper scripts. No suite reads them, and
  // `npm run check:agents-docs` (part of `npm run lint`) checks the tree.
  { path: /^\.agents\//, steps: [] },
  // The backlog lint configs. Only `npm run lint` and the anti-slop
  // scripts read them.
  { path: /^\.oxlintrc\.anti-slop(?:-enforced)?\.json$/, steps: [] },
  // Python training scripts run by hand on a rented GPU. No suite runs them.
  { path: /^scripts\/finetune\//, steps: [] },
  {
    path: /^scripts\/(?:crap-score\.mjs|__tests__\/crap-score\.test\.mjs)$/,
    steps: [{ label: "CRAP scoring", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/crap-score.test.mjs"] }]
  },
  {
    // Release and CI helpers that no package.json, turbo.json, composite
    // action or other script loads. Each has its own suite, and nothing else
    // can observe a change to them.
    path: /^scripts\/(merge-mac-update-manifests|mutation-ci|packed-verification|release-notes|smoke-release-updater-assets|test-npm-matrix|update-windows-app-update-publisher|validate-release-assets)\.mjs$/,
    stepsFor: (file) => {
      const name = file.slice("scripts/".length, -".mjs".length);
      return [{ label: `script: ${name}`, command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", `scripts/__tests__/${name}.test.mjs`] }];
    }
  },
  // Any other script suite. It tests a script, not a workspace. `fallback`:
  // used only when no entry above names the file.
  { path: /^scripts\/__tests__\//, fallback: true, steps: [{ label: "script regressions", command: "npm", args: ["run", "test:scripts"] }] },
  {
    // The JUCE helper builds with CMake. The VST host workflow runs the same
    // build on macOS and Windows.
    path: /^native\/vst-host\//,
    steps: [{ label: "vst-host: build and vst_host_test", command: "node", args: ["electron/scripts/build-vst-host.mjs", "--test"] }]
  },
  {
    // The account library and the desktop app's helper build with CMake. The
    // account helper workflow runs the same build on macOS and Windows.
    path: /^native\/(?:account|account-helper)\//,
    steps: [{ label: "account helper: build and tests", command: "node", args: ["electron/scripts/build-account-helper.mjs", "--test"] }]
  },
  {
    // The rankings sync, its matcher and the naming helper the GenSpend sync
    // shares. The matcher is covered in model-pricing, and the route listing
    // against the real providers in runtime.
    path: /^scripts\/(sync-model-rankings\.mjs$|rankings\/|genspend\/)/,
    steps: [
      {
        label: "model-pricing: tests",
        command: "npm",
        args: ["run", "test", "--workspace=packages/model-pricing"]
      },
      {
        label: "runtime: tests/providers/rankings-route-universe.test.ts",
        command: "npm",
        args: [
          "run",
          "test",
          "--workspace=packages/runtime",
          "--",
          "tests/providers/rankings-route-universe.test.ts"
        ]
      }
    ]
  },
  {
    // Drives `nodetool agent run` + `timeline score` against a real model —
    // too expensive to run here. Only its event-parsing unit is covered.
    path: /^scripts\/motion-craft-eval\.mjs$/,
    steps: [
      {
        label: "motion-craft-eval: parseTimelineRunEvents",
        command: "node",
        args: [
          "scripts/run-vitest.mjs",
          "run",
          "--config",
          "vitest.config.ts",
          "scripts/__tests__/motion-craft-eval.test.mjs"
        ]
      }
    ]
  }
];

function abbreviate(names, limit) {
  const head = names.slice(0, limit).join(", ");
  return names.length > limit ? `${head} +${names.length - limit} more` : head;
}

/** Every internal package a workspace depends on, transitively. */
function depClosure(name, byName) {
  const seen = new Set();
  const queue = [...(byName.get(name)?.internalDeps ?? [])];
  while (queue.length > 0) {
    const dep = queue.shift();
    if (seen.has(dep)) continue;
    seen.add(dep);
    queue.push(...(byName.get(dep)?.internalDeps ?? []));
  }
  return seen;
}

/** The full pass, as the steps a plan is made of. */
export function fullPlan() {
  return [
    NATIVE_GAME_CHECK,
    { label: "packages", command: "npm", args: ["run", "test:packages"] },
    ...Object.entries(APPS).map(([dir, cmd]) => ({
      label: dir,
      command: cmd[0],
      args: cmd.slice(1, -1)
    }))
  ];
}

const PACK_CORE_SHARED_INPUTS = new Set([
  "packages/node-catalog/data/index.json",
  "packages/node-catalog/data/nodes.ndjson"
]);

// video-nodes bundles these browser sources without installing the editor.
// Match the extra inputs of @nodetool-ai/video-nodes#build in turbo.json.
const TIMELINE_PACKAGE_INPUT = /^packages\/(?:timeline-editor|editor-kit)\/(?:src\/|package\.json$)/;
const TIMELINE_RENDER_INPUT = /^web\/(?:vite-node-stubs\/|src\/(?:components\/timeline|editor_host\/timeline\/components)\/render\/headless\/)/;
const TIMELINE_SAMPLE_INPUT = /^(?:packages\/game-runtime\/samples\/sunrush-kart\/tools\/music(?:-page)?|web\/tests\/benchmarks\/s6-(?:browser-export|webcodecs)-(?:entry|probe))\.mjs$/;
const EDITOR_WASM_INPUT = /^packages\/(?:document-cores-wasm|script-editor|storyboard-editor|timeline-editor|editor-host-memory|editor-kit)\//;

/**
 * Decide what to run for a set of changed files. Pure: `computeAffected` is
 * passed in so this can be unit-tested against a synthetic package graph.
 */
export function buildPlan(files, packages, computeAffected) {
  const paths = files.map((file) => file.replace(/^\.\//, "").replace(/\\/g, "/"));
  // pack-core copies these canonical inputs without depending on node-catalog,
  // which already depends on pack-core through node-sdk.
  const sharedCatalogChanged = paths.some((file) => PACK_CORE_SHARED_INPUTS.has(file));
  const packCore = sharedCatalogChanged ? packages.find((pkg) => pkg.name === "@nodetool-ai/pack-core") : undefined;
  const result = computeAffected(packCore ? [...files, packCore.dir] : files, packages);
  const pathSteps = new Map();
  const globalFiles = [];
  if (paths.some((file) => !DOC_ONLY.test(file) && /^packages\/canvas-(?:core|stage)\//.test(file))) {
    pathSteps.set(PI_CANVAS_CHECK.label, PI_CANVAS_CHECK);
  }
  if (paths.some((file) => !DOC_ONLY.test(file) && /^packages\/(?:canvas-core|canvas-stage|timeline-core|image-editor)\//.test(file))) {
    pathSteps.set(PI_EDITORS_CHECK.label, PI_EDITORS_CHECK);
  }
  if (paths.some((file) => !DOC_ONLY.test(file) && EDITOR_WASM_INPUT.test(file))) {
    pathSteps.set(EDITOR_WASM_CHECK.label, EDITOR_WASM_CHECK);
  }
  if (!result.affected.includes("@nodetool-ai/timeline") &&
      paths.includes("web/src/editor_host/timeline/useTimelineAgentBridge.ts")) {
    const label = "Timeline host engine";
    pathSteps.set(label, {
      label,
      command: "npm",
      args: ["run", "test", "--workspace=packages/timeline", "--", "tests/host-engine-audit.test.ts"]
    });
  }
  const timelinePackageChanged = paths.some((file) => !DOC_ONLY.test(file) && TIMELINE_PACKAGE_INPUT.test(file));
  if (timelinePackageChanged || paths.some((file) => TIMELINE_SAMPLE_INPUT.test(file))) {
    pathSteps.set(TIMELINE_SAMPLE_CHECK.label, TIMELINE_SAMPLE_CHECK);
  }
  if (!result.affected.includes("@nodetool-ai/video-nodes") &&
      (timelinePackageChanged || paths.some((file) => TIMELINE_RENDER_INPUT.test(file)))) {
    const label = "video-nodes: headless Timeline export";
    pathSteps.set(label, {
      label,
      command: "npm",
      args: ["run", "test", "--workspace=packages/video-nodes", "--", "tests/timeline-render-page.test.ts"]
    });
  }
  // Export scripts are workspace-owned, but their artifact admission tests live at the root.
  if (files.some((file) => /^packages\/game-runtime\/scripts\/(?:native-game-export|native-game-web-export|stage-native-runtime)\.mjs$/.test(file))) {
    pathSteps.set(NATIVE_GAME_STAGING_CHECK.label, NATIVE_GAME_STAGING_CHECK);
  }
  if (files.some((file) => /^(?:packages\/game-runtime\/(?:src\/native-browser\/|src\/native\.ts$|scripts\/native-game-web-export\.mjs$)|packages\/game-renderer\/(?:src\/native-cpp\/|src\/standalone-native-player\.ts$|scripts\/(?:bundle-native-browser|check-native-browser-host|generate-native-postfx)\.mjs$)|native\/game\/(?:browser\/|src\/browser\/))/.test(file))) {
    pathSteps.set("native game browser: installed static export", { label: "native game browser: installed static export", command: "node", args: ["scripts/check-native-game-browser.mjs"] });
  }
  if (files.some((file) => /^packages\/game-renderer\/tests\/fixtures\/(?:native-(?:bsdf|normal)-reference\/|native(?:Bsdf|Normal)Reference\.mjs$)/.test(file))) {
    pathSteps.set("native game player: build and capture", { label: "native game player: build and capture", command: "node", args: ["scripts/check-native-game-player.mjs"] });
    pathSteps.set("native game browser: installed static export", { label: "native game browser: installed static export", command: "node", args: ["scripts/check-native-game-browser.mjs"] });
  }
  for (const file of result.unmatched) {
    if (DOC_ONLY.test(file)) continue;
    const matching = PATH_CHECKS.filter((c) => c.path.test(file));
    const specific = matching.filter((c) => !c.fallback);
    const checks = specific.length > 0 ? specific : matching;
    if (checks.length === 0) globalFiles.push(file);
    for (const step of checks.flatMap((c) => c.stepsFor?.(file) ?? c.steps)) pathSteps.set(step.label, step);
  }
  if (globalFiles.length > 0) return { steps: fullPlan(), globalFiles };

  const byName = new Map(packages.map((p) => [p.name, p]));
  const byDir = new Map(packages.map((p) => [p.dir, p]));
  /** App dir → package name, e.g. "web" → "nodetool". */
  const appPkg = new Map(
    Object.keys(APPS).map((dir) => [dir, byDir.get(dir)?.name ?? dir])
  );
  const appNames = new Set(appPkg.values());

  const steps = [];
  const backend = result.affected.filter((n) => !appNames.has(n));
  if (files.some((file) => NATIVE_GAME_SOURCES.test(file))) {
    steps.push(NATIVE_GAME_CHECK);
    pathSteps.delete(NATIVE_GAME_CHECK.label);
  } else if (backend.some((name) => ["@nodetool-ai/websocket", "@nodetool-ai/game-runtime", "@nodetool-ai/cli-game", "@nodetool-ai/agents"].includes(name))) {
    steps.push(NATIVE_GAME_WORKER);
  }
  if (backend.length > 0) {
    steps.push({
      label: `packages (${backend.length}): ${abbreviate(backend, 6)}`,
      command: "node",
      args: ["scripts/run-turbo.mjs", "run", "test", ...backend.map((n) => `--filter=${n}`)]
    });
  }

  for (const [dir, name] of appPkg) {
    if (!result.affected.includes(name)) continue;
    const upstream = [...depClosure(name, byName)].filter((d) =>
      result.affected.includes(d)
    );
    const own = files.filter((f) => f === dir || f.startsWith(`${dir}/`));
    if (upstream.length > 0 || own.length === 0) {
      const why =
        upstream.length > 0
          ? `depends on ${abbreviate(upstream, 3)}`
          : "no own files changed";
      steps.push({
        label: `${dir}: full suite (${why})`,
        command: APPS[dir][0],
        args: APPS[dir].slice(1, -1)
      });
    } else {
      steps.push({
        label: `${dir}: tests related to ${own.length} changed file(s)`,
        command: APPS[dir][0],
        args: [
          ...APPS[dir].slice(1),
          "--findRelatedTests",
          ...own.map((f) => join(repoRoot, f)),
          "--passWithNoTests"
        ]
      });
    }
  }
  steps.push(...pathSteps.values());
  return { steps, globalFiles: [] };
}

function git(args) {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
  } catch {
    // Not a repo, or the ref does not exist — callers fall back.
    return null;
  }
}

function gitLines(args) {
  const out = git(args);
  return out === null ? [] : out.split("\n").filter(Boolean);
}

function resolveBase(baseArg) {
  for (const ref of baseArg ? [baseArg] : ["origin/main", "main"]) {
    if (git(["rev-parse", "--verify", "--quiet", ref]) === null) continue;
    const mergeBase = git(["merge-base", "HEAD", ref]);
    if (mergeBase) return mergeBase.trim();
  }
  return null;
}

export function changedFiles(baseArg) {
  const files = new Set([
    ...gitLines(["diff", "--name-only", "HEAD"]),
    ...gitLines(["ls-files", "--others", "--exclude-standard"])
  ]);
  const base = resolveBase(baseArg);
  if (base) {
    for (const f of gitLines(["diff", "--name-only", `${base}..HEAD`])) {
      files.add(f);
    }
  } else if (baseArg) {
    console.error(`Cannot resolve --base ${baseArg}; using the working tree.`);
  }
  return { files: [...files].sort(), base };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function readPackages(extraWorkspacePaths) {
  // Workspaces come from the root package.json, not a scan of packages/ —
  // reliability/harness is a workspace too.
  const rootPkg = readJson(join(repoRoot, "package.json"));
  const packages = [];
  for (const dir of rootPkg.workspaces ?? []) {
    const manifest = join(repoRoot, dir, "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = readJson(manifest);
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    packages.push({
      name: pkg.name,
      dir,
      internalDeps: Object.keys(deps).filter((d) =>
        d.startsWith("@nodetool-ai/")
      ),
      ownedPaths: extraWorkspacePaths[pkg.name]
    });
  }
  packages.push({ name: "mobile", dir: "mobile", internalDeps: MOBILE_DEPS });
  return packages;
}

/**
 * The argv for `npm run dev:nodetool -- harness gate --dry-run <files...>`,
 * asking the harness registry what it would run over the same changed files
 * `test:affected` just selected suites for. Pure so the shape is unit-testable
 * without shelling out.
 */
export function buildGateArgv(files) {
  return ["run", "dev:nodetool", "--", "harness", "gate", "--dry-run", ...files];
}

export function run(command, args, cwd = repoRoot) {
  let bin = command;
  let commandArgs = args;
  if (process.platform === "win32" && (command === "npm" || command === "npx")) {
    const npmCli = process.env.npm_execpath || join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    const cli = command === "npm" ? npmCli : join(dirname(npmCli), "npx-cli.js");
    bin = process.execPath;
    commandArgs = [cli, ...args];
  }
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(bin, commandArgs, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, NODETOOL_NATIVE_GAME_WORKER: process.env.NODETOOL_NATIVE_GAME_WORKER ?? join(repoRoot, "native/game/build", process.platform === "win32" ? "game-worker.exe" : "game-worker") }
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

async function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      "Usage: npm run test:affected -- [files...] [--base <ref>] [--all] [--dry-run] [--gate]"
    );
    return 0;
  }
  const dryRun = argv.includes("--dry-run");
  const gate = argv.includes("--gate");
  const baseIndex = argv.indexOf("--base");
  const baseArg = baseIndex >= 0 ? argv[baseIndex + 1] : undefined;
  const explicit = argv.filter(
    (a, i) => !a.startsWith("-") && (baseIndex < 0 || i !== baseIndex + 1)
  );

  // The mapping module is pure and imports nothing; Node strips its types, so
  // this reuses the harness logic instead of copying it.
  const { computeAffected, EXTRA_WORKSPACE_PATHS } = await import(
    pathToFileURL(join(repoRoot, "packages/cli-harness/src/affected/affected.ts")).href
  );

  let steps;
  let reason;
  let gateFiles = [];
  if (argv.includes("--all")) {
    steps = fullPlan();
    reason = "--all";
  } else {
    const { files, base } = explicit.length
      ? { files: [...explicit].sort(), base: null }
      : changedFiles(baseArg);
    if (files.length === 0) {
      console.log("No changed files — nothing to test.");
      return 0;
    }
    gateFiles = files;
    reason = explicit.length
      ? `${files.length} file(s) given on the command line`
      : base
        ? `${files.length} changed file(s) vs ${base.slice(0, 12)} + working tree`
        : `${files.length} changed file(s) in the working tree`;

    const plan = buildPlan(files, readPackages(EXTRA_WORKSPACE_PATHS), computeAffected);
    if (plan.globalFiles.length > 0) {
      console.log(
        `Changed files outside every workspace — running everything:\n  ${plan.globalFiles.join("\n  ")}`
      );
    }
    steps = plan.steps;
  }

  console.log(`\nAffected test plan (${reason}):`);
  if (steps.length === 0) {
    console.log("  nothing — no workspace owns the changed files.");
  } else {
    for (const step of steps) console.log(`  - ${step.label}`);
  }

  // `--gate` is a separate, opt-in report: what `nodetool harness gate` would
  // run over the same changed files. It shells out (`--dry-run`, so nothing
  // actually runs) rather than duplicating the registry's selection logic.
  if (gate && gateFiles.length > 0) {
    console.log("\nHarness gate plan for the same diff:");
    run("npm", buildGateArgv(gateFiles));
  }

  if (steps.length === 0 || dryRun) return 0;

  for (const step of steps) {
    const status = run(step.command, step.args);
    if (status !== 0) {
      console.error(`\nFailed: ${step.label}`);
      return status;
    }
  }
  console.log("\nAll affected suites passed.");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}

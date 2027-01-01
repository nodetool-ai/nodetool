/**
 * Selection rules for `npm run test:affected`. A mis-selection here is silent —
 * the run goes green without ever loading the changed code — so each rule is
 * pinned against a synthetic package graph, plus the real app names.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { computeAffected } from "../../packages/cli-harness/src/affected/affected.ts";
import { buildGateArgv, buildPlan, DOC_ONLY, MOBILE_DEPS, NATIVE_CTEST, PATH_CHECKS } from "../test-affected.mjs";

/** web and electron are named after the product, not their directories. */
const PACKAGES = [
  { name: "@nodetool-ai/protocol", dir: "packages/protocol", internalDeps: [] },
  {
    name: "@nodetool-ai/kernel",
    dir: "packages/kernel",
    internalDeps: ["@nodetool-ai/protocol"]
  },
  { name: "@nodetool-ai/deploy", dir: "packages/deploy", internalDeps: [] },
  { name: "nodetool", dir: "web", internalDeps: ["@nodetool-ai/kernel"] },
  {
    name: "nodetool-electron",
    dir: "electron",
    internalDeps: ["@nodetool-ai/protocol"]
  },
  { name: "mobile", dir: "mobile", internalDeps: MOBILE_DEPS }
];

const PERFORMANCE_CHECK = {
  label: "native UI: performance ratchet",
  command: "python3",
  args: ["native/ui_primitives/tools/check_performance.py"]
};

const plan = (files) => buildPlan(files, PACKAGES, computeAffected);
const labels = (files) => plan(files).steps.map((s) => s.label);

describe("buildPlan", () => {
  describe("Pi Roam editors", () => {
    it.each([
      "plugins/pi-roam-timeline/view/Timeline.tsx",
      "plugins/pi-roam-sketch/test/server.browser.test.ts", "plugins/pi-roam-shared/history.ts",
      "scripts/__tests__/pi-roam-editors.test.mjs", "scripts/__tests__/pi-roam-history.test.mjs"
    ])("runs only the editor checks for %s", (file) => {
      expect(plan([file])).toEqual({
        steps: [{
          label: "Pi Roam editors", command: "node",
          args: [
            "scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts",
            "scripts/__tests__/pi-roam-editors.test.mjs", "scripts/__tests__/pi-roam-history.test.mjs"
          ]
        }],
        globalFiles: []
      });
    });

    it("checks all consumers of the shared installer", () => {
      expect(labels(["scripts/setup-pi-roam.mjs"])).toEqual(["Pi Roam Canvas", "Pi Roam editors"]);
    });

    it.each(["canvas-core", "canvas-stage", "timeline-core", "image-editor"])("checks %s once", (pkg) => {
      const graph = [...PACKAGES, { name: "@nodetool-ai/" + pkg, dir: "packages/" + pkg, internalDeps: [] }];
      const file = "packages/" + pkg + "/src/index.ts";
      for (const files of [[file], [file, "plugins/pi-roam-sketch/web.tsx"]]) {
        const { steps } = buildPlan(files, graph, computeAffected);
        expect(steps.filter((step) => step.label === "Pi Roam editors")).toHaveLength(1);
      }
    });
  });

  describe("Pi Roam Canvas", () => {
    const audit = "scripts/__tests__/pi-roam-canvas.test.mjs";
    const staging = "scripts/__tests__/setup-pi-roam-canvas.test.mjs";
    it.each([
      "plugins/pi-roam-canvas/plugin.json", "plugins/pi-roam-canvas/view/Board.tsx",
      "plugins/pi-roam-canvas/test/server.browser.test.ts", "scripts/setup-pi-roam-canvas.mjs",
      audit, staging
    ])("runs the root plugin checks for %s", (file) => {
      expect(plan([file])).toEqual({
        steps: [{
          label: "Pi Roam Canvas", command: "node",
          args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", audit, staging]
        }],
        globalFiles: []
      });
    });
    it("checks canvas-core and canvas-stage changes once even when the plugin changes too", () => {
      const graph = [
        ...PACKAGES,
        { name: "@nodetool-ai/canvas-core", dir: "packages/canvas-core", internalDeps: [] },
        { name: "@nodetool-ai/canvas-stage", dir: "packages/canvas-stage", internalDeps: ["@nodetool-ai/canvas-core"] }
      ];
      const core = "packages/canvas-core/package.json";
      const stage = "packages/canvas-stage/src/CanvasStage.tsx";
      for (const files of [
        [core],
        [stage],
        [core, stage, "plugins/pi-roam-canvas/board/geometry.ts"]
      ]) {
        const { steps, globalFiles } = buildPlan(files, graph, computeAffected);
        expect(globalFiles).toEqual([]);
        expect(steps.filter((step) => step.args.includes(audit))).toHaveLength(1);
      }
      expect(buildPlan([core], graph, computeAffected).steps[0].args).toContain("--filter=@nodetool-ai/canvas-core");
      expect(buildPlan([stage], graph, computeAffected).steps[0].args).toContain("--filter=@nodetool-ai/canvas-stage");
      expect(
        buildPlan(["packages/canvas-stage/README.md"], graph, computeAffected).steps
          .filter((step) => step.args.includes(audit))
      ).toEqual([]);
    });
  });
  it.each([
    "scripts/check-editor-boundaries.mjs",
    "scripts/lib/editor-packages.mjs",
    "scripts/editor-packed-consumer.mjs",
    "scripts/fixtures/document-client.ts",
    "scripts/fixtures/canvas-stage.tsx",
    "scripts/fixtures/storyboard-editor.tsx",
    "scripts/fixtures/ui-fonts.ts",
    "examples/jsscript-editor/main.tsx",
    "examples/jsscript-editor/index.html",
    "scripts/__tests__/editor-packed-consumer.test.mjs"
  ])("selects the editor dependency checks for %s", (file) => {
    expect(labels([file])).toEqual(["editor dependencies", "editor import inventory"]);
    expect(plan([file]).globalFiles).toEqual([]);
  });
  it("runs only the owning package for a changed test file", () => {
    expect(labels(["packages/protocol/tests/schema.test.ts"])).toEqual([
      "packages (1): @nodetool-ai/protocol"
    ]);
  });
  it("keeps the downstream closure for a changed test helper", () => {
    expect(labels(["packages/protocol/tests/helpers.ts"])[0]).toMatch(/^packages \(2\): @nodetool-ai\/kernel, @nodetool-ai\/protocol/);
    expect(labels(["packages/protocol/tests/helpers.ts"])).toContain("web: full suite (depends on @nodetool-ai/kernel, @nodetool-ai/protocol)");
  });
  it("keeps the downstream closure when a source file changes with a test file", () => {
    expect(labels(["packages/protocol/src/a.ts", "packages/protocol/tests/a.test.ts"])[0]).toMatch(/^packages \(2\)/);
  });
  it("selects the native GUI isolation check without requiring a Qt build", () => {
    const result = plan(["scripts/__tests__/native-game-wrapper.test.mjs"]);
    expect(result.globalFiles).toEqual([]);
    expect(result.steps.map((step) => step.label)).toEqual(["native game GUI isolation"]);
  });
  it("selects root export admission tests for the workspace-owned native exporter", () => {
    const packages = [...PACKAGES, { name: "@nodetool-ai/game-runtime", dir: "packages/game-runtime", internalDeps: [] }];
    const result = buildPlan(["packages/game-runtime/scripts/native-game-export.mjs"], packages, computeAffected);
    expect(result.globalFiles).toEqual([]);
    expect(result.steps.map((step) => step.label)).toContain("native game delivery: staging regressions");
  });
  describe("headless Timeline export", () => {
    const graph = [
      ...PACKAGES,
      ...["timeline", "timeline-editor", "editor-kit", "video-nodes", "game-runtime"].map((dir) => ({
        name: "@nodetool-ai/" + dir, dir: "packages/" + dir, internalDeps: []
      }))
    ];
    const renderChecks = (files) => buildPlan(files, graph, computeAffected).steps
      .filter((step) => step.args.includes("tests/timeline-render-page.test.ts"));
    it("checks the production host against the shared engine without duplicating package tests", () => {
      const source = "web/src/editor_host/timeline/useTimelineAgentBridge.ts";
      const audits = (files) => buildPlan(files, graph, computeAffected).steps
        .filter((step) => step.args.includes("tests/host-engine-audit.test.ts"));
      expect(audits([source])).toEqual([expect.objectContaining({
        command: "npm",
        args: ["run", "test", "--workspace=packages/timeline", "--", "tests/host-engine-audit.test.ts"]
      })]);
      expect(audits([source, "packages/timeline/src/index.ts"])).toEqual([]);
      expect(audits(["web/src/hooks/timeline/useTimelineAgentBridge.ts"])).toEqual([]);
    });
    const sampleSuite = "scripts/__tests__/timeline-sample-bundle.test.mjs";
    it.each([
      sampleSuite,
      "packages/game-runtime/samples/sunrush-kart/tools/music-page.mjs",
      "packages/game-runtime/samples/sunrush-kart/tools/music.mjs",
      "scripts/lib/timeline-browser-bundle.mjs",
      "web/tests/benchmarks/s6-browser-export-entry.mjs",
      "web/tests/benchmarks/s6-browser-export-probe.mjs",
      "web/tests/benchmarks/s6-webcodecs-entry.mjs",
      "web/tests/benchmarks/s6-webcodecs-probe.mjs",
      "packages/timeline-editor/src/components/daw/devices/fableWorkletUrls.ts",
      "packages/timeline-editor/package.json",
      "packages/editor-kit/src/audioSample.ts"
    ])("bundles the sample browser entry for %s", (file) => {
      const checks = buildPlan([file], graph, computeAffected).steps
        .filter((step) => step.args.includes(sampleSuite));
      expect(checks).toEqual([expect.objectContaining({ command: "node" })]);
    });
    it("bundles the sample once for shared changes and skips unrelated edits", () => {
      const checks = (files) => buildPlan(files, graph, computeAffected).steps
        .filter((step) => step.args.includes(sampleSuite));
      expect(checks([sampleSuite, "packages/editor-kit/src/audioSample.ts"])).toHaveLength(1);
      expect(checks(["web/src/editor_host/timeline/components/render/headless/renderPage.ts"])).toEqual([]);
      expect(checks(["packages/game-runtime/src/index.ts", "packages/timeline-editor/README.md"])).toEqual([]);
    });
    it.each([
      "web/src/components/timeline/render/headless/renderPage.ts",
      "web/src/editor_host/timeline/components/render/headless/renderPage.ts",
      "web/vite-node-stubs/empty.js",
      "packages/timeline-editor/src/components/daw/devices/fableWorkletUrls.ts",
      "packages/timeline-editor/package.json",
      "packages/editor-kit/src/audioSample.ts"
    ])("bundles the server's renderer when %s changes", (file) => {
      expect(renderChecks([file])).toEqual([expect.objectContaining({
        command: "npm",
        args: ["run", "test", "--workspace=packages/video-nodes", "--", "tests/timeline-render-page.test.ts"]
      })]);
    });
    it("avoids a second run with video-nodes or unrelated browser tests", () => {
      expect(renderChecks([
        "packages/video-nodes/src/nodes/timeline/renderPage.ts",
        "packages/timeline-editor/src/components/render/renderAudio.ts"
      ])).toEqual([]);
      expect(renderChecks([
        "packages/timeline-editor/tests/daw/limiterWorklet.test.ts",
        "web/src/editor_host/timeline/WebTimelineBindings.tsx"
      ])).toEqual([]);
    });
  });
  describe("document core browser assets", () => {
    const suite = "scripts/__tests__/editor-wasm-assets.test.mjs";
    const consumers = [
      "document-cores-wasm", "script-editor", "storyboard-editor",
      "timeline-editor", "editor-host-memory", "editor-kit"
    ];
    const graph = [...PACKAGES, ...consumers.map((dir) => ({
      name: "@nodetool-ai/" + dir, dir: "packages/" + dir, internalDeps: []
    }))];
    const checks = (files) => buildPlan(files, graph, computeAffected).steps
      .filter((step) => step.args.includes(suite));
    it.each([
      suite, "packages/document-cores-wasm/wasm/workflow.wasm", "packages/script-editor/package.json",
      ...consumers.map((dir) => "packages/" + dir + "/src/index.ts")
    ])("checks emitted assets for %s", (file) => {
      expect(checks([file])).toEqual([expect.objectContaining({ command: "node" })]);
    });
    it("runs once for shared changes and skips unrelated edits", () => {
      expect(checks([suite, "packages/timeline-editor/src/live.ts", "packages/editor-kit/src/extras.ts"])).toHaveLength(1);
      expect(checks(["packages/protocol/tests/schema.test.ts", "packages/editor-kit/README.md"])).toEqual([]);
    });
  });
  it("selects browser static export checks for native presentation changes", () => {
    const packages = [...PACKAGES, { name: "@nodetool-ai/game-renderer", dir: "packages/game-renderer", internalDeps: [] }];
    const result = buildPlan(["packages/game-renderer/src/native-cpp/player.ts"], packages, computeAffected);
    expect(result.globalFiles).toEqual([]);
    expect(result.steps.map((step) => step.label)).toContain("native game browser: installed static export");
  });
  it("selects browser semantic export checks for the installed exporter", () => {
    const packages = [...PACKAGES, { name: "@nodetool-ai/game-runtime", dir: "packages/game-runtime", internalDeps: [] }];
    const result = buildPlan(["packages/game-runtime/scripts/native-game-web-export.mjs"], packages, computeAffected);
    expect(result.globalFiles).toEqual([]);
    expect(result.steps.map((step) => step.label)).toContain("native game browser: installed static export");
  });
  it.each([
    ["native/game/src/editor/EditorController.cpp", "native game editor: transactions and UI"],
    ["scripts/check-native-game-editor.mjs", "native game editor: transactions and UI"],
    ["native/game/cmake/Delivery.cmake", "native game delivery: standalone install"],
    ["scripts/check-native-game-delivery.mjs", "native game delivery: standalone install"],
    ["native/game/src/bench/Main.cpp", "native game bench: workload measurements"],
    ["scripts/check-native-game-bench.mjs", "native game bench: workload measurements"],
    ["scripts/check-native-game-service.mjs", "native game service: authoring loop"],
    ["scripts/check-native-game-browser.mjs", "native game browser: installed static export"],
    ["native/game/tests/player2d_live_input_test.py", "native game player: build and capture"],
    ["native/game/tests/PostFXTest.cpp", "native game player: build and capture"],
    ["native/game/tests/Sky3DTest.cpp", "native game player: build and capture"],
    ["native/game/tests/Decals3DTest.cpp", "native game player: build and capture"],
    ["native/game/tests/Hud3DTest.cpp", "native game player: build and capture"],
    ["native/game/tests/Effects3DTest.cpp", "native game player: build and capture"],
    ["native/game/tests/ParticleMeshLifetimeTest.cpp", "native game player: build and capture"],
    ["native/game/tests/RenderProbe.cpp", "native game player: build and capture"],
    ["native/game/tests/MaterialRenderTest.cpp", "native game player: build and capture"],
    ["native/game/tests/PlayerInputTest.cpp", "native game player: build and capture"],
    ["native/game/tests/player3d_material_test.py", "native game player: build and capture"],
    ["native/game/tests/player_camera_test.py", "native game player: build and capture"],
    ["native/game/tests/player_camera_input_test.py", "native game player: build and capture"],
    ["native/game/tests/render_probe_test.py", "native game player: build and capture"],
    ["native/game/assets/native-smaa-area.png", "native game browser: installed static export"],
    ["scripts/lib/stage-package-assets.mjs", "native game delivery: staging regressions"]
  ])("maps %s to its native verification", (file, label) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(labels([file])).toContain(label);
  });
  it.each(["native-bsdf-reference/ambient.json", "native-normal-reference/front-y.glb", "nativeBsdfReference.mjs", "nativeNormalReference.mjs"])("selects player checks for renderer reference fixture %s", (fixture) => {
    const packages = [...PACKAGES, {name:"@nodetool-ai/game-renderer",dir:"packages/game-renderer",internalDeps:[]}];
    const result=buildPlan([`packages/game-renderer/tests/fixtures/${fixture}`],packages,computeAffected);
    expect(result.steps.map(step=>step.label)).toContain("native game player: build and capture");
  });
  it.each(["@nodetool-ai/game-runtime", "@nodetool-ai/agents", "@nodetool-ai/cli-game"])("builds the native worker before %s integration tests", (name) => {
    const dir = `packages/${name.split("/")[1]}`;
    const packages = [...PACKAGES, { name, dir, internalDeps: [] }];
    const result = buildPlan([`${dir}/src/probe.ts`], packages, computeAffected);
    expect(result.steps[0]).toEqual({ label: "native game: build worker", command: "node", args: ["scripts/check-native-game.mjs", "--worker"] });
    expect(result.steps.map((step) => step.label)).not.toContain("native game: build and CTest");
  });
  it.each(["native/game/src/render/Viewport.cpp", "native/game/src/assets/Manifest.cpp", "scripts/check-native-game-player.mjs"])("verifies the native player for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(labels([file])).toContain("native game player: build and capture");
  });
  it("builds the worker before websocket integration tests", () => {
    const packages = [...PACKAGES, { name: "@nodetool-ai/websocket", dir: "packages/websocket", internalDeps: ["@nodetool-ai/protocol"] }];
    const result = buildPlan(["packages/websocket/src/lib/native-game-worker.ts"], packages, computeAffected);
    expect(result.steps[0].label).toBe("native game: build worker");
    expect(result.steps[1].args).toContain("--filter=@nodetool-ai/websocket");
  });
  it("runs the full native check when native sources change alongside a worker-spawning package", () => {
    const packages = [...PACKAGES, { name: "@nodetool-ai/websocket", dir: "packages/websocket", internalDeps: ["@nodetool-ai/protocol"] }];
    const labelsFor = buildPlan(["native/game/src/host/Worker.cpp", "packages/websocket/src/lib/native-game-worker.ts"], packages, computeAffected).steps.map((step) => step.label);
    expect(labelsFor).toContain("native game: build and CTest");
    expect(labelsFor).not.toContain("native game: build worker");
  });
  it("builds the native contract before protocol package tests", () => {
    expect(plan(["packages/protocol/src/native-game.ts"]).steps[0].label).toBe("native game: build and CTest");
  });

  it.each(["native/game/src/document/Document.cpp", "native/game/CMakeLists.txt", "scripts/check-native-game.mjs"])("builds and tests the native game for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toContainEqual(
      { label: "native game: build and CTest", command: "node", args: ["scripts/check-native-game.mjs"] }
    );
  });

  describe("shared pack catalog inputs", () => {
    const graph = [
      { name: "@nodetool-ai/pack-core", dir: "packages/pack-core", internalDeps: [] },
      { name: "@nodetool-ai/node-sdk", dir: "packages/node-sdk", internalDeps: ["@nodetool-ai/pack-core"] },
      { name: "@nodetool-ai/pack-manager", dir: "packages/pack-manager", internalDeps: ["@nodetool-ai/pack-core"] },
      { name: "@nodetool-ai/cli", dir: "packages/cli", internalDeps: ["@nodetool-ai/pack-manager"] },
      { name: "@nodetool-ai/node-catalog", dir: "packages/node-catalog", internalDeps: ["@nodetool-ai/node-sdk"] },
      { name: "@nodetool-ai/unrelated", dir: "packages/unrelated", internalDeps: [] }
    ];
    const filters = (file) => buildPlan([file], graph, computeAffected).steps.flatMap((step) => step.args.filter((arg) => arg.startsWith("--filter=")));

    it.each(["index.json", "nodes.ndjson"])("selects pack-core and its consumers for shared %s changes", (name) => {
      const selected = filters(`packages/node-catalog/data/${name}`);
      expect(selected.length).toBeGreaterThan(0);
      expect(selected).toEqual(expect.arrayContaining([
        "--filter=@nodetool-ai/pack-core", "--filter=@nodetool-ai/node-sdk",
        "--filter=@nodetool-ai/pack-manager", "--filter=@nodetool-ai/cli",
        "--filter=@nodetool-ai/node-catalog"
      ]));
      expect(selected).not.toContain("--filter=@nodetool-ai/unrelated");
    });

    it("keeps ordinary catalog source changes scoped to their existing downstream closure", () => {
      expect(filters("packages/node-catalog/src/catalog-data.ts")).toEqual(["--filter=@nodetool-ai/node-catalog"]);
      expect(filters("packages/node-catalog/data/unrelated.json")).toEqual(["--filter=@nodetool-ai/node-catalog"]);
    });

    it("uses the existing visited-set closure when consumers contain a cycle", () => {
      const cyclic = graph.map((pkg) => pkg.name === "@nodetool-ai/pack-manager" ? { ...pkg, internalDeps: [...pkg.internalDeps, "@nodetool-ai/cli"] } : pkg);
      const selected = buildPlan(["packages/node-catalog/data/index.json"], cyclic, computeAffected).steps.flatMap((step) => step.args.filter((arg) => arg.startsWith("--filter=")));
      expect(selected).toHaveLength(5);
      expect(new Set(selected).size).toBe(selected.length);
    });
  });

  it.each([
    "scripts/test-affected.mjs",
    "scripts/__tests__/test-affected.test.mjs",
    "scripts/__tests__/desktop-release-recovery.test.mjs",
    "scripts/__tests__/smoke-backend-bundle.test.mjs",
    "scripts/check-linux-isa-baseline.mjs",
    "scripts/__tests__/check-linux-isa-baseline.test.mjs"
  ])("selects script regressions for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toEqual([
      { label: "script regressions", command: "npm", args: ["run", "test:scripts"] }
    ]);
  });

  it.each(["scripts/ci-plan.mjs", "scripts/__tests__/ci-plan.test.mjs"])("selects CI planning regressions for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toEqual([
      { label: "CI planning regressions", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/ci-plan.test.mjs"] }
    ]);
  });

  it.each(["scripts/code-health/dashboard.html", "scripts/__tests__/code-health.test.mjs"])(
    "selects only the code-health tests for %s",
    (file) => {
      expect(plan([file]).globalFiles).toEqual([]);
      expect(plan([file]).steps).toEqual([
        { label: "code-health dashboard", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/code-health.test.mjs"] }
      ]);
    }
  );

  it("selects both TS and native code-health suites for shared scripts/code-health.mjs (CHN-27)", () => {
    expect(plan(["scripts/code-health.mjs"]).globalFiles).toEqual([]);
    expect(labels(["scripts/code-health.mjs"])).toEqual(["code-health dashboard", "native code-health dashboard"]);
  });

  it("selects both CRAP scoring and native code-health suites for shared scripts/crap-score.mjs (CHN-27)", () => {
    expect(plan(["scripts/crap-score.mjs"]).globalFiles).toEqual([]);
    expect(labels(["scripts/crap-score.mjs"])).toEqual(["native code-health dashboard", "CRAP scoring"]);
  });

  it("checks smoke behavior and the real bundle when the backend smoke changes", () => {
    expect(plan(["scripts/smoke-backend-bundle.mjs"]).globalFiles).toEqual([]);
    expect(labels([
      "scripts/smoke-backend-bundle.mjs",
      "scripts/__tests__/smoke-backend-bundle.test.mjs",
      "scripts/__tests__/desktop-release-recovery.test.mjs"
    ])).toEqual(["script regressions", "backend:smoke"]);
    expect(labels(["scripts/unknown-release-utility.mjs"])).toEqual([
      "native game: build and CTest", "packages", "web", "electron", "mobile"
    ]);
  });

  it.each(["scripts/bump-version.mjs", "scripts/__tests__/bump-version.test.mjs"])("selects the catalog version fixture for %s", (file) => {
    expect(labels([file])).toEqual(["catalog version bump"]);
    expect(plan([file]).globalFiles).toEqual([]);
  });

  it.each([
    "scripts/node-catalog/packs.mjs",
    "scripts/node-catalog/tiers.mjs",
    "scripts/node-catalog/generate.mjs",
    "scripts/generate-node-catalog.mjs",
    "scripts/__tests__/node-catalog.test.mjs"
  ])("selects generator fixtures and catalog drift for %s", (file) => {
    expect(labels([file])).toEqual(["node catalog generator", "node catalog drift"]);
    expect(plan([file]).globalFiles).toEqual([]);
  });

  it("selects the browser tracing shim regression for its standalone test", () => {
    const { steps, globalFiles } = plan(["scripts/__tests__/browser-tracing-stub.test.mjs"]);
    expect(globalFiles).toEqual([]);
    expect(steps).toEqual([{ label: "browser tracing shim", command: "node", args: ["scripts/run-vitest.mjs", "run", "--config", "vitest.config.ts", "scripts/__tests__/browser-tracing-stub.test.mjs"] }]);
  });
  it("runs a changed package and its dependents, and no app it does not reach", () => {
    const { steps } = plan(["packages/kernel/src/runner.ts"]);
    expect(steps).toHaveLength(2);
    // web is an app, so it gets a jest step instead of a turbo filter.
    expect(steps[0].args).toEqual([
      "scripts/run-turbo.mjs",
      "run",
      "test",
      "--filter=@nodetool-ai/kernel"
    ]);
    expect(steps[1].label).toMatch(/^web: full suite \(depends on @nodetool-ai\/kernel\)/);
  });

  it("runs nothing at all for a leaf package no app depends on", () => {
    expect(labels(["packages/deploy/src/index.ts"])).toEqual([
      "packages (1): @nodetool-ai/deploy"
    ]);
  });

  it("runs only the related tests when an app's own files changed", () => {
    const { steps } = plan(["web/src/utils/ColorUtils.ts"]);
    expect(steps).toHaveLength(1);
    expect(steps[0].label).toBe("web: tests related to 1 changed file(s)");
    expect(steps[0].args).toContain("--findRelatedTests");
    expect(steps[0].args).toContain("--passWithNoTests");
    expect(steps[0].args.at(-2).replaceAll("\\", "/")).toMatch(/web\/src\/utils\/ColorUtils\.ts$/);
  });

  it("runs an app's whole suite when a package it depends on changed", () => {
    // --findRelatedTests would miss it: jest cannot see through node_modules.
    const web = labels(["web/src/index.tsx", "packages/kernel/src/runner.ts"]);
    expect(web).toContain("web: full suite (depends on @nodetool-ai/kernel)");
    expect(web.join()).not.toContain("related to");
  });

  it("covers mobile, which declares no NodeTool dependency of its own", () => {
    expect(labels(["packages/protocol/src/index.ts"])).toContain(
      "mobile: full suite (depends on @nodetool-ai/protocol)"
    );
    expect(labels(["mobile/src/App.tsx"])).toEqual([
      "mobile: tests related to 1 changed file(s)"
    ]);
  });

  it("falls back to everything when a changed file belongs to no workspace", () => {
    const { steps, globalFiles } = plan(["package.json"]);
    expect(globalFiles).toEqual(["package.json"]);
    expect(steps.map((s) => s.label)).toEqual([
      "native game: build and CTest",
      "packages",
      "web",
      "electron",
      "mobile"
    ]);
  });

  it("runs the example checks, not everything, for an example timeline script", () => {
    const { steps, globalFiles } = plan(["scripts/example-timelines/voltra.mjs"]);
    expect(globalFiles).toEqual([]);
    expect(steps.map((s) => [s.command, ...s.args])).toEqual([
      ["node", "scripts/validate-examples.mjs"],
      [
        "npm",
        "run",
        "test",
        "--workspace=packages/websocket",
        "--",
        "tests/example-timelines.test.ts"
      ]
    ]);
    expect(labels(["scripts/render-example-timeline.mjs"])).toEqual(
      labels(["scripts/example-timelines/kite.mjs"])
    );
  });

  it("runs the storyboard drift check for the storyboard generator", () => {
    const steps = plan(["scripts/example-storyboards/boards.mjs"]).steps;
    expect(steps.map((s) => s.args.join(" "))).toEqual([
      "scripts/build-example-storyboards.mjs --check",
      "scripts/validate-examples.mjs",
      "run test --workspace=packages/websocket -- tests/example-storyboards.test.ts"
    ]);
    expect(labels(["scripts/build-example-storyboards.mjs"])).toEqual(
      steps.map((s) => s.label)
    );
  });

  it("runs validate-examples alone when only it changed", () => {
    expect(labels(["scripts/validate-examples.mjs"])).toEqual(["validate-examples"]);
  });

  it("runs the backend bundle smoke for the bundle scripts", () => {
    for (const file of ["scripts/bundle-backend.mjs", "scripts/backend-server-build-options.mjs"]) {
      expect(labels([file])).toEqual(["backend:smoke", "backend bundle class names"]);
    }
    expect(labels(["scripts/__tests__/backend-server-build-options.test.mjs"])).toEqual(["backend bundle class names"]);
    const steps = plan(["scripts/verify-backend-bundle.mjs"]).steps;
    expect(steps.map((s) => [s.command, ...s.args])).toEqual([
      ["npm", "run", "backend:smoke"],
      ["npm", "test", "--workspace=electron", "--", "src/__tests__/verifyBackendBundle.test.ts"]
    ]);
  });

  it("builds and tests the VST host when its native source changes", () => {
    const steps = plan(["native/vst-host/source/VstHost.cpp"]).steps;
    expect(steps.map((s) => [s.command, ...s.args])).toEqual([
      ["node", "electron/scripts/build-vst-host.mjs", "--test"]
    ]);
  });

  it.each(["native/account/src/account_session.cpp", "native/account-helper/src/main.cpp"])(
    "builds and tests the account helper when %s changes",
    (file) => {
      const steps = plan([file]).steps;
      expect(steps.map((s) => [s.command, ...s.args])).toEqual([
        ["python3", "native/ui_primitives/tools/check_performance.py"],
        ["node", "electron/scripts/build-account-helper.mjs", "--test"]
      ]);
    }
  );

  it.each([
    "native/parity/census.mjs",
    "native/parity/registry.json",
    "native/parity/host/ParityHost.cpp"
  ])("selects the native parity checks for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps.map((step) => step.label)).toEqual([
      "native parity: census",
      "native parity: unit tests"
    ]);
  });

  it.each([
    "native/chat/src/runtime/ChatSession.cpp",
    "native/chat/qml/ChatPanel.qml",
    "native/chat/fixtures/stream.json",
    "native/chat/scripts/check.mjs"
  ])("selects the native chat check for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toEqual([
      ...(file.includes("/src/") || file.includes("/qml/") ? [PERFORMANCE_CHECK] : []),
      { label: "native chat: build and conformance", command: "node", args: ["native/chat/scripts/check.mjs"] }
    ]);
  });

  it.each([
    "native/kernels/src/audio.cpp",
    "native/kernels/include/nodetool/kernels.h",
    "native/graph-runner/src/kernel/task.cpp",
    "native/graph-runner/CMakeLists.txt",
    "native/graph-runner/guest/host/provider-jobs.mjs",
    "native/jobs/src/job_core.cpp",
    "native/gpu-preview/src/GpuPreviewItem.cpp",
    "native/node-editor/src/main.cpp",
    "native/model-picker/CMakeLists.txt",
    "native/realtime/spike/buffered-audio/driver.cpp",
    "native/realtime/spike/sync/analyze.mjs",
    "native/storyboard/src/StoryboardMarkdown.cpp",
    "native/timeline/src/main.cpp"
  ])("selects the affected native ctest tests for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toEqual([
      ...(file.includes("/src/") ? [PERFORMANCE_CHECK] : []),
      { label: "native ctest: affected tests", command: "node", args: ["scripts/test-affected-native.mjs"] }
    ]);
  });

  it("selects native UI checks and NATIVE_CTEST for native/document-editor changes", () => {
    const result = plan(["native/document-editor/src/host/DocumentEditorHost.cpp"]);
    expect(result.globalFiles).toEqual([]);
    expect(result.steps).toContainEqual(NATIVE_CTEST);
    expect(labels(["native/document-editor/qml/DocumentEditor.qml"])).toEqual([
      "native UI: design contracts",
      "native UI: dependency boundaries",
      "native UI: performance ratchet",
      "native ctest: affected tests"
    ]);
  });

  it("runs the native selection once for changes in several native projects", () => {
    expect(plan(["native/graph-runner/src/main.cpp", "native/timeline/src/main.cpp"]).steps).toEqual([PERFORMANCE_CHECK, NATIVE_CTEST]);
  });

  it.each([
    "native/core/src/lane.cpp",
    "native/datastore/src/datastore.cpp",
    "native/net/src/client.cpp",
    "native/qt-bridge/src/receiver.cpp",
    "native/media-store/src/media.cpp",
    "native/documents/src/local.cpp",
    "native/rows/src/local.cpp",
    "native/protocol/src/refs.cpp",
    "native/providers/src/providers.cpp",
    "native/secrets/src/secrets.cpp",
    "native/server-session/src/session.cpp",
    "native/settings/src/settings.cpp",
    "native/legacy-server-client/src/ServerClient.cpp"
  ])("routes flat native module %s to NATIVE_CTEST", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toContainEqual(NATIVE_CTEST);
  });

  it.each([
    "scripts/__tests__/test-affected-native.test.mjs",
    "scripts/__tests__/fixtures/test-affected-native/ctest.json",
    "scripts/native-ci-test-selection.mjs",
    "scripts/__tests__/native-ci-test-selection.test.mjs"
  ])("tests the native selection rules for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(labels([file])).toEqual(["native test selection"]);
  });

  it("selects both native code-health and native test selection for scripts/test-affected-native.mjs (CHN-27)", () => {
    expect(plan(["scripts/test-affected-native.mjs"]).globalFiles).toEqual([]);
    expect(labels(["scripts/test-affected-native.mjs"])).toEqual([
      "native code-health dashboard",
      "native test selection"
    ]);
  });

  it.each([
    "native/ui_primitives/qml/EditorButton.qml",
    "native/ui_primitives/CMakeLists.txt",
    "native/ui_primitives/tools/check_design.py"
  ])("selects the native UI checks for %s", (file) => {
    expect(plan([file]).globalFiles).toEqual([]);
    expect(plan([file]).steps).toEqual([
      { label: "native UI: design contracts", command: "python3", args: ["native/ui_primitives/tools/check_design.py", "--strict"] },
      { label: "native UI: dependency boundaries", command: "python3", args: ["native/ui_primitives/tools/check_dependencies.py"] },
      { label: "native UI: performance ratchet", command: "python3", args: ["native/ui_primitives/tools/check_performance.py"] }
    ]);
  });

  it.each(["native/files/qml/FilesPanel.qml", "native/files/src/ProjectFiles.cpp"])(
    "selects the native UI checks and the affected ctest tests for %s",
    (file) => {
      expect(plan([file]).globalFiles).toEqual([]);
      expect(labels([file])).toEqual([
        "native UI: design contracts",
        "native UI: dependency boundaries",
        "native UI: performance ratchet",
        "native ctest: affected tests"
      ]);
    }
  );

  it("runs each check once and still runs the owning workspaces", () => {
    expect(
      labels([
        "scripts/example-timelines/kite.mjs",
        "scripts/validate-examples.mjs",
        "packages/deploy/src/index.ts"
      ])
    ).toEqual([
      "packages (1): @nodetool-ai/deploy",
      "validate-examples",
      "websocket: tests/example-timelines.test.ts"
    ]);
  });

  it("still runs everything when an unmapped file rides along", () => {
    const { steps, globalFiles } = plan([
      "scripts/example-timelines/kite.mjs",
      "turbo.json"
    ]);
    expect(globalFiles).toEqual(["turbo.json"]);
    expect(steps.map((s) => s.label)).toEqual(["native game: build and CTest", "packages", "web", "electron", "mobile"]);
  });

  it("runs nothing from the root for the marketing site, which has its own CI", () => {
    const { steps, globalFiles } = plan(["marketing/src/app/page.tsx"]);
    expect(globalFiles).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("runs nothing for documentation", () => {
    const { steps, globalFiles } = plan(["docs/DESIGN.md", "AGENTS.md", ".github/x.yml"]);
    expect(globalFiles).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("runs the sync's own suites for the model-rankings scripts, not every suite", () => {
    const expected = [
      ["npm", "run", "test", "--workspace=packages/model-pricing"],
      [
        "npm",
        "run",
        "test",
        "--workspace=packages/runtime",
        "--",
        "tests/providers/rankings-route-universe.test.ts"
      ]
    ];
    for (const file of [
      "scripts/sync-model-rankings.mjs",
      "scripts/rankings/match.mjs",
      "scripts/rankings/model-keys.mjs",
      "scripts/rankings/routes.mjs",
      "scripts/rankings/aliases.json",
      "scripts/genspend/normalize.mjs"
    ]) {
      const { steps, globalFiles } = plan([file]);
      expect(globalFiles, file).toEqual([]);
      expect(steps.map((s) => [s.command, ...s.args]), file).toEqual(expected);
    }
  });

  it("runs only the event-parsing unit for the motion-craft eval script, not a live model", () => {
    const { steps, globalFiles } = plan(["scripts/motion-craft-eval.mjs"]);
    expect(globalFiles).toEqual([]);
    expect(steps.map((s) => [s.command, ...s.args])).toEqual([
      [
        "node",
        "scripts/run-vitest.mjs",
        "run",
        "--config",
        "vitest.config.ts",
        "scripts/__tests__/motion-craft-eval.test.mjs"
      ]
    ]);
  });
});

describe("buildGateArgv", () => {
  it("asks the harness registry for a dry-run plan over the same files", () => {
    expect(buildGateArgv(["packages/kernel/src/runner.ts", "web/src/index.tsx"])).toEqual([
      "run",
      "dev:nodetool",
      "--",
      "harness",
      "gate",
      "--dry-run",
      "packages/kernel/src/runner.ts",
      "web/src/index.tsx"
    ]);
  });
});

describe("DOC_ONLY", () => {
  it("matches documentation and nothing that can change a run", () => {
    for (const doc of ["AGENTS.md", "docs/a/b.md", ".github/workflows/x.yml", "LICENSE", "glama.json"]) {
      expect(DOC_ONLY.test(doc), doc).toBe(true);
    }
    for (const code of [
      "package.json",
      "scripts/build.mjs",
      "turbo.json",
      "web/src/a.ts",
      "packages/system-skills/api-agents/SKILL.md"
    ]) {
      expect(DOC_ONLY.test(code), code).toBe(false);
    }
  });
});

describe("self-contained script entries", () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const entry = PATH_CHECKS.find((check) => check.stepsFor);
  const names = entry.path.source.match(/\(([^)]+)\)/)[1].split("|");

  it("runs only the changed script's own suite", () => {
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const result = buildPlan([`scripts/${name}.mjs`], PACKAGES, computeAffected);
      expect(result.globalFiles, name).toEqual([]);
      expect(result.steps.map((step) => step.args.at(-1)), name).toEqual([`scripts/__tests__/${name}.test.mjs`]);
      expect(existsSync(resolve(repoRoot, `scripts/__tests__/${name}.test.mjs`)), name).toBe(true);
    }
  });

  it("lists only scripts that no manifest, composite action or other source loads", () => {
    // Workflows run these scripts on their own, and prose only names them.
    const loaders = (file) => {
      const result = spawnSync("git", ["grep", "-l", "-F", file, "--", ".", ":!*.md", ":!docs/", ":!.github/workflows/", ":!scripts/__tests__/"], { cwd: repoRoot, encoding: "utf8" });
      expect([0, 1], result.stderr).toContain(result.status);
      return result.stdout.split("\n").filter((hit) => hit && hit !== `scripts/${file}`);
    };
    expect(loaders("run-vitest.mjs").length).toBeGreaterThan(0);
    for (const name of names) {
      expect(loaders(`${name}.mjs`), name).toEqual([]);
    }
  }, 15_000);
});

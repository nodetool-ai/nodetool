/**
 * Registry invariants for harness-first engineering (docs/HARNESS_FIRST.md).
 *
 * This test is the CI teeth behind `nodetool harness audit`: an undocumented
 * surface gap, a dangling harness reference, or a duplicate id fails the
 * build, not just a CLI run someone has to remember to make.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HARNESSES,
  SURFACES,
  UNCLAIMED_PATHS,
  auditHarnessCoverage,
  auditPathClaims,
  isUnclaimedPath,
  planGate
} from "../src/harness/registry.js";
import {
  auditCapabilityCoverage,
  extractCoverageBlocks,
  planCapabilityMappingGate,
  resolveGateBaseRef,
  readGateCapabilityTable,
  type CapabilityCoverageEntry,
  type DeclaredCapability
} from "../src/harness/capability-coverage.js";

describe("harness registry", () => {
  it.each([
    ["packages/game-runtime/src/native.ts", "native-game-service"],
    ["packages/cli-game/src/commands/game-native-cpp.ts", "native-game-service"],
    ["packages/cli-game/tests/game-native-cpp.test.ts", "native-game-service"],
    ["packages/agents/src/capabilities/native-cpp-game.ts", "native-game-service"],
    ["native/game/src/editor/EditorController.cpp", "native-game-editor"],
    ["native/game/cmake/Editor.cmake", "native-game-editor"],
    ["packages/game-runtime/scripts/native-game-export.mjs", "native-game-delivery"],
    ["scripts/lib/stage-package-assets.mjs", "native-game-delivery"],
    ["native/game/src/bench/Main.cpp", "native-game-bench"]
  ])("registers the executable %s verification surface", (path, harness) => {
    const plan = planGate([path]);
    expect(plan.surfaces.map((surface) => surface.id)).toContain(harness);
    expect(plan.checks.find((check) => check.harnessId === harness)).toBeDefined();
    expect(plan.unmappedFiles).toEqual([]);
  });
  it.each([
    "native/game/src/render/Viewport.cpp", "native/game/src/assets/Manifest.cpp", "scripts/check-native-game-player.mjs",
    "native/game/tests/player2d_test.py", "native/game/tests/player2d_audio_test.py", "native/game/tests/player2d_live_input_test.py",
    "native/game/tests/PostFXTest.cpp", "native/game/assets/native-smaa-area.png",
    "native/game/tests/Sky3DTest.cpp", "native/game/tests/Decals3DTest.cpp", "native/game/tests/Hud3DTest.cpp",
    "native/game/tests/Effects3DTest.cpp", "native/game/tests/RenderProbe.cpp", "native/game/tests/render_probe_test.py",
    "native/game/tests/player3d_material_test.py", "native/game/tests/player_camera_test.py", "native/game/tests/player_camera_input_test.py",
    "packages/game-renderer/tests/fixtures/native-bsdf-reference/ambient.json", "packages/game-renderer/tests/fixtures/native-normal-reference/front-y.glb",
    "packages/game-renderer/tests/fixtures/nativeBsdfReference.mjs", "packages/game-renderer/tests/fixtures/nativeNormalReference.mjs"
  ])("registers explicit graphics verification for %s", (path) => {
    const plan = planGate([path]);
    expect(plan.surfaces.map((surface) => surface.id)).toContain("native-game-player");
    expect(plan.checks.find((check) => check.harnessId === "native-game-player")?.command)
      .toBe("node scripts/check-native-game-player.mjs");
  });
  it.each(["native/game/src/document/Document.cpp", "native/game/CMakeLists.txt", "scripts/check-native-game.mjs"])("executes native game checks for %s", (path) => {
    const plan = planGate([path]);
    expect(plan.surfaces.map((surface) => surface.id)).toContain("native-game-cpp");
    expect(plan.checks.find((check) => check.harnessId === "native-game-cpp")?.command)
      .toBe("node scripts/check-native-game.mjs");
  });

  it.each([
    "database-postgres", "database-sqlite", "document-processing", "execution-core",
    "models-core", "nodes-core", "provider-anthropic",
    "runtime-core", "security-core", "server-core", "server-feature-sandbox",
    "server-features", "server-minimal"
  ])("selects the execution and packed checks for the %s package", (name) => {
    const sourceDirectory = `packages/${name}/src`;
    const files = readdirSync(join(repoRoot, sourceDirectory), { recursive: true })
      .map(String).filter(path => path.endsWith(".ts"))
      .map(path => `${sourceDirectory}/${path.replace(/\\/g, "/")}`);
    expect(files.length).toBeGreaterThan(0);
    const plan = planGate(files);
    expect(plan.unmappedFiles).toEqual([]);
    const focused = plan.checks.find(check => check.harnessId === "lean-server");
    expect(focused?.command).toContain(`--workspace=packages/${name}`);
    expect(focused?.command).toContain("minimal-dependency-guard.test.mjs");
    expect(focused?.command).toContain("generate-minimal-feature-catalog.mjs --check");
    expect(focused?.cost).toBe("cheap");
    expect(focused?.suiteOnly).toBe(false);
    expect(plan.checks.find(check => check.harnessId === "lean-server-packed")).toMatchObject({
      command: "npm run test:minimal:packed", cost: "expensive"
    });
  });

  it.each([
    "scripts/minimal-packed-consumer.mjs", "scripts/minimal-packed-smoke.mjs",
    "scripts/minimal-dependency-guard.mjs", "scripts/generate-minimal-feature-catalog.mjs",
    "scripts/__tests__/minimal-dependency-guard.test.mjs"
  ])("selects lean server checks when %s changes", (path) => {
    const plan = planGate([path]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.checks.some(check => check.harnessId === "lean-server")).toBe(true);
    expect(plan.checks.some(check => check.harnessId === "lean-server-packed")).toBe(true);
  });
  it.each([
    "packages/cli-harness/src/commands/harness.ts",
    "packages/cli-harness/src/harness/changed-files.ts",
    "packages/cli-harness/tests/harness-gate-cli.test.ts",
    "packages/cli-harness/tests/capability-coverage.test.ts"
  ])("runs gate and coverage regressions when %s changes", (path) => {
    const check = planGate([path]).checks.find((entry) => entry.harnessId === "harness-audit");
    expect(check).toBeDefined();
    for (const suite of ["harness-registry.test.ts", "harness-gate-cli.test.ts", "capability-coverage.test.ts"]) {
      expect(check?.command).toContain(suite);
    }
  });

  it("has unique harness and surface ids", () => {
    const hIds = HARNESSES.map((h) => h.id);
    const sIds = SURFACES.map((s) => s.id);
    expect(new Set(hIds).size).toBe(hIds.length);
    expect(new Set(sIds).size).toBe(sIds.length);
  });

  it("every harness has a command and a docs pointer", () => {
    // Emptying the registry would satisfy the loop below by iterating nothing.
    expect(HARNESSES.length).toBeGreaterThan(0);
    for (const h of HARNESSES) {
      expect(h.command, h.id).toBeTruthy();
      expect(h.docs, h.id).toBeTruthy();
    }
  });

  it("every surface reference resolves to a registered harness", () => {
    const result = auditHarnessCoverage();
    expect(result.unknownHarnessRefs).toEqual([]);
  });

  it("every harness is claimed by a surface", () => {
    // An unclaimed harness is never selected by the gate for any changed file.
    expect(HARNESSES.length).toBeGreaterThan(0);
    expect(auditHarnessCoverage().orphanHarnesses).toEqual([]);
  });

  it("every uncovered surface documents its gap", () => {
    const result = auditHarnessCoverage();
    expect(result.undocumentedGaps).toEqual([]);
  });

  it("audit catches an undocumented gap", () => {
    const result = auditHarnessCoverage(HARNESSES, [
      ...SURFACES,
      { id: "new-surface", title: "New surface", harnesses: [] }
    ]);
    expect(result.undocumentedGaps).toEqual(["new-surface"]);
  });

  it("audit catches a dangling harness reference", () => {
    const result = auditHarnessCoverage(HARNESSES, [
      { id: "s", title: "S", harnesses: ["does-not-exist"], paths: [] }
    ]);
    expect(result.unknownHarnessRefs).toEqual(["s → does-not-exist"]);
  });

  it("every surface declares owning paths", () => {
    for (const s of SURFACES) {
      expect(s.paths.length, s.id).toBeGreaterThan(0);
    }
  });

  it("routes tutorial and marketing render changes through the demo test harness", () => {
    const harness = HARNESSES.find((entry) => entry.id === "tutorial-rendering");
    const surface = SURFACES.find((entry) => entry.id === "tutorial-rendering");

    expect(harness?.selfcheck).toEqual({
      command: "npm run test --workspace=demo",
      cost: "cheap",
      suiteOnly: true
    });
    expect(surface?.harnesses).toEqual(["tutorial-rendering"]);
    expect(surface?.paths).toEqual([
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
    ]);

    const plan = planGate([
      "demo/src/components/FocusCamera.tsx",
      "demo/scripts/render-tutorials.ts",
      "demo/scripts/render-marketing.ts",
      "demo/scripts/record-comfy-challenge.mjs",
      "demo/scripts/record-new-design-showcase.mjs"
    ]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.surfaces).toEqual([
      {
        id: "tutorial-rendering",
        files: [
          "demo/src/components/FocusCamera.tsx",
          "demo/scripts/render-tutorials.ts",
          "demo/scripts/render-marketing.ts",
          "demo/scripts/record-comfy-challenge.mjs",
          "demo/scripts/record-new-design-showcase.mjs"
        ]
      }
    ]);
    expect(plan.checks).toContainEqual({
      harnessId: "tutorial-rendering",
      command: "npm run test --workspace=demo",
      cost: "cheap",
      suiteOnly: true,
      surfaces: ["tutorial-rendering"]
    });
  });
});

// ---------------------------------------------------------------------------
// Path claims: every packages/* dir (plus web/, electron/, mobile/) is
// referenced by a surface's paths or documented in UNCLAIMED_PATHS. Without
// this, a diff under an unreferenced package selects nothing in
// `nodetool harness gate` and nobody is told.
// ---------------------------------------------------------------------------

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

/** Repo-relative top-level directories under `packages/`, plus the apps. */
function realRootDirs(): string[] {
  const packagesDir = join(repoRoot, "packages");
  const pkgDirs = readdirSync(packagesDir)
    .filter((d) => {
      const full = join(packagesDir, d);
      if (!statSync(full).isDirectory()) return false;
      return readdirSync(full).some(
        (entry) => entry !== "dist" && entry !== ".turbo" && entry !== "node_modules" && !entry.endsWith(".tsbuildinfo")
      );
    })
    .map((d) => `packages/${d}`);
  return [...pkgDirs, "web", "electron", "mobile"];
}

describe("path claims", () => {
  it("claims every real packages/* directory (plus web/, electron/, mobile/)", () => {
    const unclaimed = auditPathClaims(realRootDirs(), SURFACES, UNCLAIMED_PATHS);
    expect(unclaimed).toEqual([]);
  });

  it("every UNCLAIMED_PATHS entry is a real, still-unclaimed directory", () => {
    // A stale entry — the directory was deleted, or a surface grew a path
    // that now claims it too — should fail so the map does not silently
    // paper over drift.
    for (const key of Object.keys(UNCLAIMED_PATHS)) {
      const dirPath = join(repoRoot, key.replace(/\/$/, ""));
      const exists = statSync(dirPath, { throwIfNoEntry: false })?.isDirectory();
      expect(exists, `${key} no longer exists`).toBe(true);

      const claimedBySurface = SURFACES.some((s) =>
        s.paths.some((p) => p.startsWith(key) || key.startsWith(p))
      );
      expect(
        claimedBySurface,
        `${key} is in UNCLAIMED_PATHS but a surface already claims it`
      ).toBe(false);

      expect(UNCLAIMED_PATHS[key], key).toBeTruthy();
    }
  });

  it("every surface path names something on disk", () => {
    // A path left behind by a move routes nothing: the code it named now
    // lives elsewhere and a diff to it skips this surface's checks. A path
    // may be a name prefix (`schema/generation-`), so one entry of its
    // parent directory starting with it is enough.
    const stale: string[] = [];
    for (const s of SURFACES) {
      for (const p of s.paths) {
        const target = join(repoRoot, p.replace(/\/$/, ""));
        if (statSync(target, { throwIfNoEntry: false })) continue;
        const parent = dirname(target);
        const base = target.slice(parent.length + 1);
        const siblings = statSync(parent, { throwIfNoEntry: false })?.isDirectory()
          ? readdirSync(parent)
          : [];
        if (!p.endsWith("/") && siblings.some((name) => name.startsWith(base))) {
          continue;
        }
        stale.push(`${s.id}: ${p}`);
      }
    }
    expect(stale).toEqual([]);
  });

  it("every web journey spec is run by a harness command", () => {
    // A journey no harness names runs in CI, but `harness gate` cannot select
    // it for a diff and `harness audit` cannot report it.
    const journeyDir = join(repoRoot, "web/tests/journeys");
    const specs = readdirSync(journeyDir).filter((name) => name.endsWith(".spec.ts"));
    expect(specs.length).toBeGreaterThan(0);
    const commands = HARNESSES.map((h) => h.command).join("\n");
    const unrun = specs.filter((spec) => !new RegExp(`\\b${spec.replace(/\./g, "\\.")}\\b`).test(commands));
    expect(unrun).toEqual([]);
  });

  it("audit catches a directory no surface or UNCLAIMED_PATHS entry claims", () => {
    const unclaimed = auditPathClaims(
      ["packages/models", "packages/totally-not-a-real-package"],
      SURFACES,
      UNCLAIMED_PATHS
    );
    expect(unclaimed).toEqual(["packages/totally-not-a-real-package"]);
  });
});

// ---------------------------------------------------------------------------
// gated:pr / gated:nightly: every harness tagged with either must be findable
// in the workflow that is claimed to gate it, by a substring of its own
// selfcheck (or command, when it has no selfcheck).
// ---------------------------------------------------------------------------

describe("gated capability matches a real CI trigger", () => {
  const workflowsDir = join(repoRoot, ".github", "workflows");
  const workflowFiles = readdirSync(workflowsDir).filter(
    (f) => f.endsWith(".yml") || f.endsWith(".yaml")
  );
  const workflowText = workflowFiles
    .map((f) => readFileSync(join(workflowsDir, f), "utf-8"))
    .join("\n");

  /**
   * One hand-verified, distinctive substring per gated harness — chosen by
   * reading .github/workflows/*.yml, not derived from the command string, so
   * a harness that changes its selfcheck wording does not silently pass on a
   * coincidental match. `reliability-ring0` and `app-build` no longer appear
   * as literal, hand-written commands: quality-checks.yml's `harness-gate`
   * leg (docs/HARNESS_FIRST.md § The gate) runs `nodetool harness gate` on
   * every pull request and picks up any harness with a cheap selfcheck whose
   * surface the diff touches, so their evidence is that invocation plus the
   * harness's own selfcheck being cheap enough for the gate to run it.
   */
  const GATED_EVIDENCE: Record<string, string> = {
    "lean-server": "dev:nodetool -- harness gate",
    validate: "npm run validate:examples",
    debug: "npm run examples:smoke",
    "reliability-ring0": "dev:nodetool -- harness gate",
    "app-build": "dev:nodetool -- harness gate",
    "preset-compilation": "dev:nodetool -- harness gate",
    "preset-ejection": "dev:nodetool -- harness gate",
    "backend-smoke": "npm run backend:smoke",
    "packed-core-cli": "node scripts/smoke-packed-cli.mjs --core-only",
    // Its cheap selfcheck runs in the harness gate when a diff touches the
    // release scripts. The packed workflow only listed its tests as a trigger.
    "release-pins": "dev:nodetool -- harness gate",
    "docker-smoke": "docker-smoke.mjs http://localhost:7777",
    "provider-contract": "provider-contract-probes",
    "provider-codegen": "npm run generate:fal:check -- --strict",
    "comfy-templates": "dev:nodetool -- harness gate",
    "node-catalog": "npm run check:node-catalog",
    recipes: "dev:nodetool -- harness gate",
    "node-pack-parity": "parity example-workflows"
  };

  const gated = HARNESSES.filter((h) =>
    h.capabilities.some((c) => c === "gated:pr" || c === "gated:nightly")
  );

  it("found at least one gated harness", () => {
    expect(gated.length).toBeGreaterThan(0);
  });

  it("every gated harness has a hand-verified evidence entry", () => {
    // Catches a harness that picked up `gated:*` without anyone checking —
    // and a stale evidence entry left behind for a harness that dropped it.
    const gatedIds = gated.map((h) => h.id).sort();
    expect(Object.keys(GATED_EVIDENCE).sort()).toEqual(gatedIds);
  });

  for (const h of gated) {
    it(`${h.id} (${h.capabilities.find((c) => c.startsWith("gated"))}) appears in a workflow`, () => {
      const needle = GATED_EVIDENCE[h.id];
      expect(needle, `${h.id} has no GATED_EVIDENCE entry`).toBeTruthy();
      expect(
        workflowText,
        `expected to find "${needle}" for ${h.id}`
      ).toContain(needle);
      if (needle === "dev:nodetool -- harness gate") {
        // The generic gate only reaches a harness through its selfcheck.
        expect(h.selfcheck?.cost, h.id).toBe("cheap");
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Docs pointers: `docs: "<file>"` or `docs: "<file> § <heading prefix>"`.
// Every one must resolve — the file must exist, and a heading fragment must
// be a case-insensitive prefix of some markdown heading line in that file.
// ---------------------------------------------------------------------------

describe("docs pointers resolve", () => {
  function resolveDocsPointer(pointer: string): { file: string; heading?: string } {
    const [file, heading] = pointer.split(" § ").map((s) => s.trim());
    return { file: file!, heading };
  }

  const headingCache = new Map<string, string[]>();
  function headingsOf(file: string): string[] {
    const cached = headingCache.get(file);
    if (cached) return cached;
    const text = readFileSync(join(repoRoot, file), "utf-8");
    const headings = text
      .split("\n")
      .filter((line) => /^#{1,6}\s/.test(line))
      .map((line) => line.replace(/^#{1,6}\s+/, "").trim());
    headingCache.set(file, headings);
    return headings;
  }

  for (const h of HARNESSES) {
    it(`${h.id}: docs pointer "${h.docs}" resolves`, () => {
      const { file, heading } = resolveDocsPointer(h.docs);
      const filePath = join(repoRoot, file);
      expect(
        statSync(filePath, { throwIfNoEntry: false })?.isFile(),
        `${h.id}: ${file} does not exist`
      ).toBe(true);
      if (heading) {
        const headings = headingsOf(file);
        const needle = heading.toLowerCase();
        const hit = headings.some((line) => line.toLowerCase().startsWith(needle));
        expect(
          hit,
          `${h.id}: no heading in ${file} starts with "${heading}"`
        ).toBe(true);
      }
    });
  }
});

describe("harness gate", () => {
  it("runs the performance ratchet with the native design contracts", () => {
    const harness = HARNESSES.find((entry) => entry.id === "native-ui-design");
    expect(harness?.command).toContain("native/ui_primitives/tools/check_performance.py");
    expect(harness?.selfcheck?.command).toContain("native/ui_primitives/tools/check_performance.py");
  });

  it.each([
    "native/ui_primitives/qml/EditorButton.qml",
    "native/chat/qml/ChatComposer.qml",
    "native/node-editor/qml/Inspector.qml",
    "native/node-editor/src/ui/EditorWindow.cpp",
    "native/model-picker/qml/ModelPicker.qml",
    "native/timeline/qml/Tracks/ToolButton.qml",
    "native/timeline/src/ui/Tempo/TempoToolbar.qml",
    "native/timeline/src/edit/clipeffects/EffectFields.qml"
  ])("selects native design contracts and Qt interaction coverage for %s", (file) => {
    const plan = planGate([file]);
    expect(plan.surfaces.map((surface) => surface.id)).toContain("native-ui-primitives");
    expect(plan.checks.map((entry) => entry.harnessId)).toContain("native-ui-design");
    expect(plan.manual.map((entry) => entry.harnessId)).toContain("native-ui-interactions");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it.each([
    "native/graph-runner/src/main.cpp",
    "native/graph-runner/guest/entry.mjs",
    "native/graph-runner/parity/run.mjs",
    "scripts/check-native-graph-runner.mjs",
    "native/node-editor/src/server/WorkflowSession.cpp"
  ])("lists the native graph runner check as manual work for %s", (file) => {
    const plan = planGate([file]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.checks.map((entry) => entry.harnessId)).not.toContain("native-graph-runner");
    expect(plan.manual.find((entry) => entry.harnessId === "native-graph-runner")?.command)
      .toBe("node scripts/check-native-graph-runner.mjs");
  });

  it.each([
    "packages/agents/src/host-binary-guard.ts",
    "packages/runtime/src/index.ts",
    "native/graph-runner/guest/module-contract.mjs"
  ])("checks the guest bundle against its module contract for %s", (file) => {
    const plan = planGate([file]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.checks.find((entry) => entry.harnessId === "native-guest-contract"))
      .toMatchObject({ cost: "cheap" });
  });

  it.each([
    "packages/realtime-compiler/src/compileRealtimeGraph.ts",
    "native/realtime/schema/plan-v1.schema.json"
  ])("selects the compiler schema and snapshot checks for %s", (file) => {
    const plan = planGate([file]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.checks.find((entry) => entry.harnessId === "realtime-compiler"))
      .toMatchObject({ command: "npm run test --workspace=packages/realtime-compiler", cost: "cheap" });
  });

  it("maps every browser comparison source to its manual harness", () => {
    const directory = "native/realtime/spike/browser";
    const files = readdirSync(join(repoRoot, directory))
      .filter((name) => /\.(mjs|py|cpp)$/.test(name))
      .map((name) => `${directory}/${name}`);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const plan = planGate([file]);
      expect(plan.unmappedFiles).toEqual([]);
      expect(plan.manual.map((entry) => entry.harnessId)).toContain("realtime-browser-comparison");
    }
  });

  it.each([
    "native/realtime/src/offline.cpp",
    "native/realtime/scripts/check.mjs",
    "native/realtime/budgets/offline.json",
    "native/graph-runner/src/main.cpp"
  ])("selects the offline realtime check for %s", (file) => {
    const plan = planGate([file]);
    expect(plan.checks.find((entry) => entry.harnessId === "realtime-offline"))
      .toMatchObject({ command: "node native/realtime/scripts/check.mjs", cost: "expensive" });
  });

  it.each([
    "native/node-editor/CMakeLists.txt",
    "native/node-editor/src/graph/WorkflowGraphModel.cpp",
    "native/node-editor/qml/Inspector.qml",
    "native/node-editor/tests/document/WorkflowDocumentTest.cpp",
    "native/node-editor/scripts/check.mjs"
  ])("selects native graph editor verification for %s", (file) => {
    const plan = planGate([file]);
    expect(plan.surfaces.map((surface) => surface.id)).toContain("native-node-editor");
    expect(plan.manual.map((entry) => entry.harnessId)).toContain("native-node-editor");
    expect(plan.checks.map((entry) => entry.harnessId)).not.toContain("native-node-editor");
    expect(plan.unmappedFiles).toEqual([]);
    expect(HARNESSES.find((entry) => entry.id === "native-node-editor")?.command)
      .toBe("node native/node-editor/scripts/check.mjs");
    expect(SURFACES.find((entry) => entry.id === "native-node-editor")?.gap).toContain("Qt 6.12");
  });

  it("reports native chat verification as manual work requiring Qt", () => {
    const plan = planGate(["native/chat/src/runtime/ChatSession.cpp"]);
    expect(plan.surfaces.map((surface) => surface.id)).toEqual(["native-chat"]);
    expect(plan.manual.map((entry) => entry.harnessId)).toEqual(["native-chat"]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.checks).toEqual([]);
    expect(HARNESSES.find((entry) => entry.id === "native-chat")?.command)
      .toBe("node native/chat/scripts/check.mjs");
  });

  it("reports flat native domain module verification as manual work requiring Qt 6.12", () => {
    const plan = planGate(["native/net/src/client.cpp", "native/documents/src/local.cpp"]);
    expect(plan.surfaces.map((surface) => surface.id)).toEqual(["native-host"]);
    expect(plan.manual.map((entry) => entry.harnessId)).toEqual(["native-host"]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.checks).toEqual([]);
    expect(HARNESSES.find((entry) => entry.id === "native-host")?.command)
      .toBe("npm run test:affected:native");
    expect(SURFACES.find((entry) => entry.id === "native-host")?.gap).toContain("Qt 6.12");
  });

  it("maps a kernel change to workflow-execution selfchecks", () => {
    const plan = planGate(["packages/kernel/src/runner.ts"]);
    expect(plan.surfaces.map((s) => s.id)).toEqual(["workflow-execution"]);
    const ids = plan.checks.map((c) => c.harnessId).sort();
    expect(ids).toContain("validate");
    expect(ids).toContain("reliability-ring0");
    expect(ids).toContain("node-run");
    // debug's selfcheck (`examples:smoke`) is expensive, so it lands in
    // checks (as an expensive one) rather than manual — it still runs, just
    // not in the default `harness gate` without `--expensive`.
    expect(ids).toContain("debug");
    const debugCheck = plan.checks.find((c) => c.harnessId === "debug");
    expect(debugCheck?.cost).toBe("expensive");
  });

  it("dedupes a selfcheck shared by several touched surfaces", () => {
    const plan = planGate([
      "packages/kernel/src/runner.ts",
      "packages/agents/src/planner.ts"
    ]);
    const validate = plan.checks.filter((c) => c.harnessId === "validate");
    expect(validate).toHaveLength(1);
    expect(validate[0]!.surfaces.sort()).toEqual([
      "workflow-authoring",
      "workflow-execution"
    ]);
  });

  it("maps a timeline version-history change onto the timeline surface", () => {
    const plan = planGate([
      "packages/models/src/timeline-sequence-version.ts",
      "packages/cli-timeline/src/commands/timeline-versions.ts"
    ]);
    expect(plan.surfaces.map((s) => s.id)).toContain("timeline");
    expect(plan.manual.map((m) => m.harnessId)).toContain("timeline-versions");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("maps a sketch version-history change onto the sketch surface", () => {
    const plan = planGate([
      "packages/models/src/image-document-version.ts",
      "packages/cli-sketch/src/commands/sketch-versions.ts"
    ]);
    expect(plan.surfaces.map((s) => s.id)).toContain("sketch");
    expect(plan.checks.map((c) => c.harnessId)).toContain("sketch-versions");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("runs every sketch harness selfcheck for a paint-core change", () => {
    const plan = planGate(["packages/image-editor/src/render/compose.ts"]);
    expect(plan.unmappedFiles).toEqual([]);
    const checks = plan.checks.filter((c) => c.surfaces.includes("sketch"));
    expect(checks.map((c) => c.harnessId).sort()).toEqual([
      "sketch-debug",
      "sketch-render",
      "sketch-validate",
      "sketch-versions"
    ]);
    for (const check of checks) expect(check.cost).toBe("cheap");
    expect(plan.manual.map((m) => m.harnessId)).not.toContain("sketch-validate");
  });

  it.each([
    "packages/document-client/src/session.ts",
    "packages/ui/src/index.ts",
    "packages/editor-kit/src/ports.ts",
    "packages/editor-host-server/src/index.ts",
    "packages/editor-host-memory/src/index.ts",
    "packages/jsscript-editor/src/sync.ts",
    "packages/timeline-editor/src/index.tsx",
    "web/src/editor_host/jsScript/useJsScriptBindings.ts",
    "scripts/fixtures/sketch-editor.tsx",
    "examples/jsscript-editor/main.tsx",
    "scripts/__tests__/editor-wasm-assets.test.mjs"
  ])("exercises editor package contracts and both hosts for %s", (path) => {
    const plan = planGate([path]);
    const check = plan.checks.find((entry) => entry.harnessId === "editor-packages");
    expect(check?.command).toContain("check:editor-boundaries");
    expect(check?.command).toContain("document-backend-conformance");
    expect(check?.command).toContain("jsScriptTools");
    expect(check?.cost).toBe("cheap");
    expect(plan.checks.map((entry) => entry.harnessId)).toContain("packed-editor-browser");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it.each([
    "plugins/pi-roam-timeline/web.tsx",
    "plugins/pi-roam-sketch/server/store.ts",
    "plugins/pi-roam-shared/history.ts",
    "scripts/setup-pi-roam.mjs",
    "scripts/__tests__/pi-roam-editors.test.mjs",
    "packages/image-editor/src/painting/index.ts",
    "packages/timeline-core/src/defaults.ts"
  ])("exercises the native Pi editor installs for %s", (path) => {
    const plan = planGate([path]);
    const check = plan.checks.find((entry) => entry.harnessId === "pi-roam-editors");
    expect(check?.command).toContain("pi-roam-editors.test.mjs");
    expect(check?.command).toContain("pi-roam-history.test.mjs");
    expect(check?.cost).toBe("cheap");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it.each([
    "packages/canvas-core/src/layout.ts",
    "plugins/pi-roam-canvas/web.tsx",
    "plugins/pi-roam-canvas/server/history.ts",
    "scripts/setup-pi-roam-canvas.mjs",
    "scripts/setup-pi-roam.mjs",
    "scripts/__tests__/pi-roam-canvas.test.mjs",
    "web/src/components/creative_canvas/layout.ts"
  ])("exercises shared canvas geometry and the Pi plugin boundary for %s", (path) => {
    const plan = planGate([path]);
    const entry = plan.checks.find((check) => check.harnessId === "creative-canvas");
    expect(entry?.command).toContain("packages/canvas-core");
    expect(entry?.command).toContain("pi-roam-canvas.test.mjs");
    expect(entry?.command).toContain("creative_canvas");
    expect(entry?.cost).toBe("cheap");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("maps a JS-script change onto the jsscript surface and its cheap selfcheck", () => {
    const plan = planGate([
      "packages/agents/src/capabilities/js-scripts.ts",
      "packages/cli-script/src/commands/js-script.ts"
    ]);
    expect(plan.surfaces.map((s) => s.id)).toContain("jsscript");
    expect(plan.checks.map((c) => c.harnessId)).toContain("jsscript-test");
    // validate/run/debug/versions need a target, so they land in manual.
    expect(plan.manual.map((m) => m.harnessId)).toContain("jsscript-validate");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("maps a web feature-area change onto its Jest selfcheck and journey", () => {
    const plan = planGate([
      "web/src/components/chat/containers/ChatView.tsx",
      "web/src/stores/SecretsStore.ts"
    ]);
    const surfaces = plan.surfaces.map((s) => s.id);
    expect(surfaces).toEqual(expect.arrayContaining(["web-chat", "web-settings", "web-editor"]));
    expect(surfaces).not.toContain("web-library");
    const checks = plan.checks.map((c) => c.harnessId);
    expect(checks).toEqual(expect.arrayContaining(["web-chat-ui", "web-settings-ui"]));
    expect(checks).not.toContain("web-library-ui");
    // The journeys start a server and a browser, so they are manual work.
    expect(plan.manual.map((m) => m.harnessId)).toContain("web-chat-browser");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("maps a script↔storyboard link change onto both surfaces and their selfcheck", () => {
    const plan = planGate([
      "packages/protocol/src/script-link.ts",
      "packages/timeline/src/linked.ts",
      "packages/agents/src/capabilities/storyboards.ts",
      "web/src/lib/tools/builtin/script.ts"
    ]);
    const surfaces = plan.surfaces.map((s) => s.id);
    expect(surfaces).toContain("storyboard");
    expect(surfaces).toContain("script");
    const check = plan.checks.find(
      (c) => c.harnessId === "script-storyboard-link"
    );
    expect(check).toBeDefined();
    expect(check!.surfaces.sort()).toEqual(["script", "storyboard"]);
    // `eval` needs a model, so it stays manual; `timeline-validate` carries a
    // selfcheck (the validator's rule suites) and runs.
    expect(plan.manual.map((m) => m.harnessId)).toContain("eval");
    expect(plan.checks.map((c) => c.harnessId)).toContain("timeline-validate");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("maps a 3D-render change onto the render session and preview-frame suites", () => {
    const plan = planGate([
      "packages/video-nodes/src/nodes/model3d/render3d-core.ts"
    ]);
    expect(plan.surfaces.map((s) => s.id)).toContain("timeline-model3d");
    const check = plan.checks.find((c) => c.harnessId === "timeline-model3d");
    expect(check).toBeDefined();
    expect(check!.command).toContain("packages/video-nodes -- model3d-render");
    expect(check!.command).toContain("packages/agents -- timeline-model3d-frames");
  });

  it("maps a blockout camera change onto the blockout path suite", () => {
    for (const file of [
      "packages/timeline/src/model3dCameraMoves.ts",
      "packages/timeline/src/model3dCameraKeys.ts"
    ]) {
      const plan = planGate([file]);
      expect(plan.surfaces.map((s) => s.id), file).toContain("timeline-model3d");
      const check = plan.checks.find((c) => c.harnessId === "timeline-model3d");
      expect(check, file).toBeDefined();
      expect(check!.command).toContain("packages/timeline -- ops.model3dCamera");
      expect(check!.command).toContain("timeline-blockout-path");
    }
  });

  it("runs the Serein frame reproduction for a fixture-only change", () => {
    const plan = planGate(["demo/benchmarks/serein/timeline-gap-repro.json"]);
    expect(plan.unmappedFiles).toEqual([]);
    expect(plan.surfaces.map((surface) => surface.id)).toContain("serein-timeline-repro");
    expect(plan.checks).toContainEqual({
      harnessId: "serein-timeline-repro",
      command: "npm run test --workspace=packages/agents -- timeline-serein-gaps-frames",
      cost: "cheap",
      suiteOnly: false,
      surfaces: ["serein-timeline-repro"]
    });
  });

  it("leaves the 3D suites out of a diff that does not touch them", () => {
    const plan = planGate(["packages/video-nodes/src/nodes/timeline/outputFormats.ts"]);
    expect(plan.surfaces.map((s) => s.id)).not.toContain("timeline-model3d");
    expect(plan.checks.map((c) => c.harnessId)).not.toContain("timeline-model3d");
  });

  it("claims every packages/timeline file for the timeline surface", () => {
    const plan = planGate([
      "packages/timeline/src/script-link.ts",
      "packages/timeline/src/render/sceneModel.ts"
    ]);
    expect(plan.surfaces.map((s) => s.id)).toContain("timeline");
    expect(plan.unmappedFiles).toEqual([]);
  });

  it("routes the moved timeline and sketch version capabilities to their surfaces", () => {
    expect(
      planGate(["packages/agents/src/capabilities/timelines.ts"]).surfaces.map((s) => s.id)
    ).toContain("timeline");
    expect(
      planGate(["packages/agents/src/capabilities/sketches.specs.ts"]).surfaces.map((s) => s.id)
    ).toContain("sketch");
  });

  it("routes a ./-prefixed or backslashed command-line path like its repo path", () => {
    const expected = planGate(["packages/timeline/src/script.ts"]);
    for (const spelled of [
      "./packages/timeline/src/script.ts",
      "packages\\timeline\\src\\script.ts"
    ]) {
      const plan = planGate([spelled]);
      expect(plan.unmappedFiles, spelled).toEqual([]);
      expect(plan.surfaces.map((s) => s.id), spelled).toEqual(
        expected.surfaces.map((s) => s.id)
      );
      expect(plan.changedFiles).toEqual(["packages/timeline/src/script.ts"]);
    }
    expect(isUnclaimedPath("./packages/sdk/src/index.ts")).toBe(true);
  });

  it("reports files no surface claims", () => {
    const plan = planGate(["README.md"]);
    expect(plan.unmappedFiles).toEqual(["README.md"]);
    expect(plan.checks).toEqual([]);
  });

  it("reports a touched gap surface as uncovered", () => {
    const plan = planGate(["marketing/next.config.mjs"]);
    expect(plan.uncoveredSurfaces).toEqual(["marketing-site"]);
    expect(plan.checks).toEqual([]);
  });

  it.each([
    ["mobile/src/documents/documentStore.ts", "mobile-document-tools"],
    ["electron/src/preload.ts", "electron-ipc-surface"]
  ])("runs the app harness when %s changes", (path, harnessId) => {
    const plan = planGate([path]);
    expect(plan.uncoveredSurfaces).toEqual([]);
    expect(plan.checks.map((check) => check.harnessId)).toContain(harnessId);
  });

  it("selfchecks are keyless commands from the repo root", () => {
    for (const h of HARNESSES) {
      if (!h.selfcheck) continue;
      expect(h.selfcheck.command, h.id).toMatch(/^(npm|node|python3|py -3) /);
    }
  });
});

// ---------------------------------------------------------------------------
// Capability coverage: the rung below surface coverage.
// ---------------------------------------------------------------------------

/** A capability the fixtures can hand the audit, with a stable fingerprint. */
function declare(
  name: string,
  module = "demo",
  contract = "aaaaaaaaaaaa"
): DeclaredCapability {
  return { name, module, contract };
}

function entry(
  over: Partial<CapabilityCoverageEntry> & { name: string }
): CapabilityCoverageEntry {
  return {
    module: "demo",
    impl: "packages/agents/src/capabilities/demo.ts",
    contract: "aaaaaaaaaaaa",
    ...over
  };
}

describe("capability coverage audit", () => {
  it("fails on a new exported capability with no mapping", () => {
    const result = auditCapabilityCoverage(
      [declare("list_demo"), declare("brand_new_capability")],
      [entry({ name: "list_demo", gap: "nothing covers it yet" })],
      HARNESSES
    );
    expect(result.unmapped).toEqual(["brand_new_capability"]);
  });

  it("fails a capability with no selfcheck, no eval case, and no gap note", () => {
    const result = auditCapabilityCoverage(
      [declare("list_demo")],
      [entry({ name: "list_demo" })],
      HARNESSES
    );
    expect(result.undocumentedGaps).toEqual(["list_demo"]);
    expect(result.coveredCount).toBe(0);
  });

  it("passes a capability that names an eval case", () => {
    const result = auditCapabilityCoverage(
      [declare("list_demo")],
      [
        entry({
          name: "list_demo",
          evals: [
            {
              file: "packages/agents/src/evals/codeact-api-core.ts",
              cases: ["api-demo"]
            }
          ]
        })
      ],
      HARNESSES
    );
    expect(result.undocumentedGaps).toEqual([]);
    expect(result.coveredCount).toBe(1);
    expect(result.rows[0]!.evalCases).toBe(1);
  });

  it("rejects a selfcheck no harness offers, and one that names no suite", () => {
    const result = auditCapabilityCoverage(
      [declare("a"), declare("b")],
      [
        entry({ name: "a", selfcheck: "no-such-harness", suites: ["x.test.ts"] }),
        entry({ name: "b", selfcheck: "capability-suites" })
      ],
      HARNESSES
    );
    expect(result.unknownSelfchecks).toEqual(["a → no-such-harness"]);
    expect(result.selfchecksWithoutSuites).toEqual(["b"]);
  });

  it("reports a stale entry, a moved module, and contract drift", () => {
    const result = auditCapabilityCoverage(
      [declare("kept", "demo", "bbbbbbbbbbbb")],
      [
        entry({ name: "kept", module: "elsewhere", gap: "n/a" }),
        entry({ name: "retired", gap: "n/a" })
      ],
      HARNESSES
    );
    expect(result.stale).toEqual(["retired"]);
    expect(result.moduleMismatches).toHaveLength(1);
    expect(result.contractDrift).toHaveLength(1);
  });

  it("catches the same name entered twice", () => {
    const result = auditCapabilityCoverage(
      [declare("twice")],
      [entry({ name: "twice", gap: "n/a" }), entry({ name: "twice", gap: "n/a" })],
      HARNESSES
    );
    expect(result.duplicates).toEqual(["twice"]);
  });
});

describe("capability mapping gate", () => {
  /** Where `harness gate` reads the table from, as git spells it. */
  const TABLE_PATH = "packages/cli-harness/src/harness/capability-table.ts";

  const table = (entries: string[]): string =>
    `export const CAPABILITY_COVERAGE: readonly CapabilityCoverageEntry[] = [\n${entries.join(
      "\n"
    )}\n];\n`;

  const block = (
    name: string,
    contract: string,
    coverage = '    gap: "nothing covers it yet",'
  ): string =>
    [
      "  {",
      `    name: "${name}",`,
      '    module: "demo",',
      '    impl: "packages/agents/src/capabilities/demo.ts",',
      `    contract: "${contract}",`,
      coverage,
      "  },"
    ].join("\n");

  it("reads one block per capability out of the table source", () => {
    const blocks = extractCoverageBlocks(
      table([block("a", "1111"), block("b", "2222")])
    );
    expect([...blocks.keys()]).toEqual(["a", "b"]);
    expect(blocks.get("a")).toContain('contract: "1111"');
  });

  it("keeps reading blocks past a gap note that mentions braces or brackets", () => {
    const blocks = extractCoverageBlocks(
      table([
        block("a", "1111", '    gap: "returns {ok} or ] only", // a } in a comment'),
        block("b", "2222", "    gap: 'needs a fixture with \\'{\\' in it',"),
        block("c", "3333")
      ])
    );
    expect([...blocks.keys()]).toEqual(["a", "b", "c"]);
    expect(blocks.get("b")).toContain('contract: "2222"');
    expect(blocks.get("c")).not.toContain("1111");
  });

  it("fails a contract change that left the mapping untouched", () => {
    const base = table([block("a", "1111")]);
    const head = table([block("a", "2222")]);
    const result = planCapabilityMappingGate(base, head);
    expect(result.contractChanged).toEqual(["a"]);
    expect(result.violations.map((v) => v.name)).toEqual(["a"]);
    expect(result.violations[0]!.detail).toContain("coverage mapping");
  });

  it("passes a contract change that moved its mapping with it", () => {
    const base = table([block("a", "1111")]);
    const head = table([
      block(
        "a",
        "2222",
        '    evals: [{ file: "packages/agents/src/evals/x.ts", cases: ["new-case"] }],'
      )
    ]);
    const result = planCapabilityMappingGate(base, head);
    expect(result.contractChanged).toEqual(["a"]);
    expect(result.violations).toEqual([]);
  });

  /**
   * `suites` are file paths, and they do not move when a case is *added* to a
   * file already listed — which is what covering a new contract usually looks
   * like. Without reading the diff, improving a description demanded a
   * contrived change to a generated field, and writing the test could not
   * satisfy the gate.
   */
  it("passes a contract change whose own covering suite is in the diff", () => {
    const suite = "packages/agents/tests/capabilities-nodes.test.ts";
    const coverage = `    suites: ["${suite}"],`;
    const base = table([block("a", "1111", coverage)]);
    const head = table([block("a", "2222", coverage)]);

    expect(planCapabilityMappingGate(base, head, []).violations).toHaveLength(
      1
    );
    expect(
      planCapabilityMappingGate(base, head, [suite]).violations
    ).toEqual([]);
    // A path spelled the way `git status --porcelain` and Windows spell it.
    expect(
      planCapabilityMappingGate(base, head, [
        "./packages\\agents\\tests\\capabilities-nodes.test.ts"
      ]).violations
    ).toEqual([]);
    // Some other file changing is not an answer.
    expect(
      planCapabilityMappingGate(base, head, ["packages/agents/src/x.ts"])
        .violations
    ).toHaveLength(1);
  });

  it("passes a new capability — its mapping is new by construction", () => {
    const result = planCapabilityMappingGate(
      table([block("a", "1111")]),
      table([block("a", "1111"), block("b", "3333")])
    );
    expect(result.added).toEqual(["b"]);
    expect(result.violations).toEqual([]);
  });

  it("says nothing about an ordinary refactor", () => {
    const same = table([block("a", "1111"), block("b", "2222")]);
    const result = planCapabilityMappingGate(same, same);
    expect(result).toEqual({
      added: [],
      contractChanged: [],
      removed: [],
      violations: []
    });
  });

  it("reports a removed capability without failing the gate", () => {
    const result = planCapabilityMappingGate(
      table([block("a", "1111"), block("b", "2222")]),
      table([block("a", "1111")])
    );
    expect(result.removed).toEqual(["b"]);
    expect(result.violations).toEqual([]);
  });

  it("treats a table absent at the base ref as all-new", () => {
    const result = planCapabilityMappingGate(null, table([block("a", "1111")]));
    expect(result.added).toEqual(["a"]);
    expect(result.violations).toEqual([]);
  });

  it("demands no eval from a non-agent surface", () => {
    // A deploy-image change touches a surface with its own harness and no
    // capability at all: the table is untouched, so the gate is silent.
    const plan = planGate(["Dockerfile", "scripts/docker-smoke.mjs"]);
    // scripts/ is also claimed by repo-scripts; the point is that no
    // agent surface is.
    expect(plan.surfaces.map((s) => s.id)).toContain("deploy-image");
    expect(plan.surfaces.map((s) => s.id)).not.toContain("agent-capabilities");
    const same = table([block("a", "1111")]);
    expect(planCapabilityMappingGate(same, same).violations).toEqual([]);
  });

  it("maps a capability change onto the agent-capabilities surface", () => {
    const plan = planGate([
      "packages/agents/src/capabilities/workflows.ts",
      "packages/cli-harness/src/harness/capability-table.ts"
    ]);
    expect(plan.surfaces.map((s) => s.id)).toContain("agent-capabilities");
    expect(plan.checks.map((c) => c.harnessId)).toContain("capability-suites");
    expect(plan.unmappedFiles).toEqual([]);
  });

  /**
   * The shape that failed a PR touching no capability at all: the branch forks,
   * `main` moves a contract, and reading the table at `main`'s tip charges that
   * move to the branch. Both halves are asserted — the tip flags it, the merge
   * base does not — so the fix cannot pass by comparing nothing.
   */
  it("reads the base table at the merge base, not the base branch tip", () => {
    const repo = mkdtempSync(join(tmpdir(), "gate-base-"));
    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
    const writeTable = (contract: string): void => {
      mkdirSync(join(repo, "packages", "cli-harness", "src", "harness"), {
        recursive: true
      });
      writeFileSync(join(repo, TABLE_PATH), table([block("a", contract)]));
    };
    const commit = (message: string): void => {
      git("add", "-A");
      git("commit", "-m", message);
    };

    try {
      git("init", "-b", "main");
      git("config", "user.email", "gate@test.invalid");
      git("config", "user.name", "gate");
      git("config", "commit.gpgsign", "false");
      // Windows: keep the blob and the working copy byte-identical, or the
      // gate would see a line-ending change as a coverage change.
      git("config", "core.autocrlf", "false");
      writeTable("1111");
      commit("base");
      git("checkout", "-b", "feature");
      writeFileSync(join(repo, "unrelated.ts"), "export const x = 1;\n");
      commit("refactor that touches no capability");
      git("checkout", "main");
      writeTable("2222");
      commit("contract change on main");
      git("checkout", "feature");

      const head = readFileSync(join(repo, TABLE_PATH), "utf8");
      const at = (ref: string): string => git("show", `${ref}:${TABLE_PATH}`);
      const runGit = (args: readonly string[]): string =>
        git(...args);

      expect(
        planCapabilityMappingGate(at("main"), head).violations
      ).toHaveLength(1);

      const base = resolveGateBaseRef("main", runGit);
      expect(base).toBe(git("rev-parse", "main~1").trim());
      expect(planCapabilityMappingGate(at(base), head).violations).toEqual([]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("passes the ref to git as one argument, never through a shell", () => {
    const calls: (readonly string[])[] = [];
    resolveGateBaseRef("main;touch pwned", (args) => {
      calls.push(args);
      return "abc123\n";
    });
    expect(calls).toEqual([["merge-base", "main;touch pwned", "HEAD"]]);
  });

  it("falls back to the ref when there is no merge base", () => {
    expect(
      resolveGateBaseRef("origin/main", () => {
        throw new Error("fatal: no merge base");
      })
    ).toBe("origin/main");
    expect(resolveGateBaseRef("origin/main", () => "\n")).toBe("origin/main");
  });

  it("reports an unregistered capability-adjacent file", () => {
    // A file no surface claims still lands in unmappedFiles — the gate cannot
    // select a check for code it does not know who owns.
    const plan = planGate(["notes/capability-plans.md"]);
    expect(plan.unmappedFiles).toEqual(["notes/capability-plans.md"]);
    expect(plan.checks).toEqual([]);
  });
});


it("reads the legacy coverage path when the merge base predates the CLI package move", () => {
  const inspected: string[][] = [];
  expect(readGateCapabilityTable("base", (args) => {
    inspected.push([...args]);
    if (args[1] === "base:packages/cli/src/harness/capability-table.ts") { return "legacy contracts"; }
    throw new Error("path absent at ref");
  })).toBe("legacy contracts");
  expect(inspected).toHaveLength(3);
  expect(readGateCapabilityTable("new", () => "current contracts")).toBe("current contracts");
  expect(readGateCapabilityTable("absent", () => { throw new Error("absent"); })).toBeNull();
});

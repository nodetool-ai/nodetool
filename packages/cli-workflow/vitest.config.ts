import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { Plugin } from "vite";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * A vite plugin that intercepts imports for unbuilt @nodetool-ai/* workspace
 * packages and replaces them with an empty module. Tests that need specific
 * behaviour from a package must use vi.mock() to provide their own
 * implementation.
 */
function nodetoolStubPlugin(): Plugin {
  const stubPath = resolve(__dirname, "../cli-common/tests/__stubs__/nodetool.ts");
  // Packages that have no compiled dist/ in this repo checkout
  const unbuilt = new Set([
    "@nodetool-ai/runtime",
    "@nodetool-ai/runtime/safe-url",
    "@nodetool-ai/runtime/tracing",
    "@nodetool-ai/runtime/context",
    "@nodetool-ai/runtime/entities",
    "@nodetool-ai/runtime/media-ref-bytes",
    "@nodetool-ai/runtime/prompt-asset-refs",
    "@nodetool-ai/security",
    "@nodetool-ai/models",
    "@nodetool-ai/chat",
    "@nodetool-ai/agents",
    "@nodetool-ai/agents/js-sandbox",
    "@nodetool-ai/kernel",
    "@nodetool-ai/node-sdk",
    "@nodetool-ai/base-nodes",
    "@nodetool-ai/elevenlabs-nodes",
    "@nodetool-ai/minimax-nodes",
    "@nodetool-ai/transformers-js-nodes",
    "@nodetool-ai/fal-nodes",
    "@nodetool-ai/replicate-nodes",
    "@nodetool-ai/dsl",
    "@nodetool-ai/config",
    "@nodetool-ai/deploy",
    "@nodetool-ai/vectorstore",
    // The chat context loads asset persistence from here; the real module pulls
    // sharp and the storage adapters into a unit test that needs neither.
    "@nodetool-ai/websocket/assets",
    // Direct CLI dependencies not installed at the workspace root
    "marked",
    "marked-terminal",
    "js-yaml"
  ]);

  return {
    name: "nodetool-stub",
    enforce: "pre",
    resolveId(id) {
      if (unbuilt.has(id)) {
        return `\0virtual:nodetool-stub:${id}`;
      }
      return null;
    },
    load(id) {
      if (id.startsWith("\0virtual:nodetool-stub:")) {
        // Return the stub module content by re-exporting from the shared stub.
        // The stub path is inlined so each virtual module has a unique ID while
        // sharing the same implementation.
        return `export * from ${JSON.stringify(stubPath)};`;
      }
      return null;
    }
  };
}

// Tests that need real workspace packages run without the stub plugin.
const realPackageTests = [
  "tests/app-build-fake.test.ts",
  "tests/tools-cli.test.ts",
  "tests/js-script-cli.test.ts",
  "tests/packs/npm-matrix.test.ts",
  "tests/packs/command-service.test.ts",
  "tests/packs/pack-management-command.test.ts",
  "tests/packs/reexec.test.ts",
  "tests/packs/node-run-lazy.test.ts",
  "tests/command-errors-runtime.test.ts",
  "tests/runtime-env.test.ts",
  "tests/missing-runtime-cli.test.ts",
  "tests/runs-integration.test.ts",
  "tests/app-debug-harness.test.ts",
  "tests/app-debug-target.test.ts",
  "tests/example-apps-e2e.test.ts",
  "tests/typed-dsl.test.ts",
  "tests/game-command.test.ts",
  "tests/game-command-eval.test.ts",
  "tests/game-command3d.test.ts",
  "tests/game-command-capture-budget.test.ts",
  "tests/game-command-smoke.test.ts",
  "tests/game-command-benchmark.test.ts",
  "tests/game-command-bench-cli.test.ts",
  "tests/game-command-perf.test.ts",
  "tests/gameBenchmarkTiming.test.ts",
  "tests/game-command-golden.test.ts",
  "tests/game-command-sky-golden.test.ts",
  "tests/game-command-post-golden.test.ts",
  "tests/game-command-shadow-golden.test.ts",
  "tests/gameGoldenDiagnostics.test.ts",
  "tests/local-model-interfaces-sketch.test.ts",
  "tests/local-model-interface-parity.test.ts",
  "src/commands/__tests__/timeline-render-audio.test.ts",
  "src/commands/__tests__/timeline-render-completeness.test.ts",
  "src/commands/__tests__/runtime.test.ts",
  "tests/game-command-input-bindings.test.ts",
  "tests/game-command-hud-ui.test.ts",
  "tests/game-command-saves.test.ts",
  "tests/import-bundle.test.ts",
  "tests/node-run-writer-lock.test.ts",
  "tests/generations-short-id.test.ts",
  "tests/workflows-reexec-lock.test.ts",
  "tests/workflows-short-id-and-export.test.ts"
];

export default defineConfig({
  test: {
    fileParallelism: false,
    maxWorkers: 2,
    testTimeout: 30000,
    // CI runners share CPUs, so a game script call that takes a few milliseconds can overrun its 20 ms
    // limit. Spawned CLIs inherit the scale.
    env: { NODETOOL_GAME_SCRIPT_BUDGET_SCALE: "5" },
    projects: [
      {
        extends: true,
        plugins: [nodetoolStubPlugin()],
        resolve: {
          // app-runtime is dependency-free source, so tests exercise the real
          // runtime core rather than a stub.
          alias: [
            {
              find: /^@nodetool-ai\/app-runtime$/,
              replacement: resolve(__dirname, "../app-runtime/src/index.ts")
            },
            // The analytics package is dependency-free source; the telemetry
            // tests exercise the real consent and validation code.
            {
              find: /^@nodetool-ai\/analytics$/,
              replacement: resolve(__dirname, "../analytics/src/index.ts")
            },
            {
              find: /^@nodetool-ai\/analytics\/node$/,
              replacement: resolve(__dirname, "../analytics/src/node/index.ts")
            }
          ]
        },
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts", "src/**/__tests__/**/*.test.ts"],
          exclude: realPackageTests
        }
      },
      {
        extends: true,
        test: {
          name: "real-packages",
          include: realPackageTests
        }
      }
    ]
  }
});

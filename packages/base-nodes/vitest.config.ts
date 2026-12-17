import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@nodetool-ai/execution/app-debug",
        replacement: resolve(__dirname, "../execution/src/app-debug/index.ts")
      },
      {
        find: "@nodetool-ai/execution/debug",
        replacement: resolve(__dirname, "../execution/src/debug/index.ts")
      },
      {
        find: "@nodetool-ai/execution/timeline-debug",
        replacement: resolve(__dirname, "../execution/src/timeline-debug/index.ts")
      },
      {
        find: "@nodetool-ai/execution/sketch-debug",
        replacement: resolve(__dirname, "../execution/src/sketch-debug/index.ts")
      },
      {
        find: "@nodetool-ai/execution/js-script-debug",
        replacement: resolve(__dirname, "../execution/src/js-script-debug/index.ts")
      },
      {
        find: "@nodetool-ai/execution/service",
        replacement: resolve(__dirname, "../execution/src/service/index.ts")
      },
      {
        find: "@nodetool-ai/execution/missing-packs",
        replacement: resolve(__dirname, "../execution/src/missing-packs.ts")
      },
      {
        find: /^@nodetool-ai\/execution$/,
        replacement: resolve(__dirname, "../execution/src/index.ts")
      },
      {
        find: /^@nodetool-ai\/kernel$/,
        replacement: resolve(__dirname, "../kernel/src/index.ts")
      },
      {
        find: "@nodetool-ai/protocol",
        replacement: resolve(__dirname, "../protocol/src")
      },
      {
        find: "@nodetool-ai/node-sdk/cost-estimate",
        replacement: resolve(__dirname, "../node-sdk/src/cost-estimate.ts")
      },
      {
        find: "@nodetool-ai/node-sdk/pricing-params",
        replacement: resolve(__dirname, "../node-sdk/src/pricing-params.ts")
      },
      {
        find: "@nodetool-ai/node-sdk/code-body",
        replacement: resolve(__dirname, "../node-sdk/src/code-body.ts")
      },
      {
        find: "@nodetool-ai/node-sdk/code-analysis",
        replacement: resolve(__dirname, "../node-sdk/src/code-analysis.ts")
      },
      {
        find: /^@nodetool-ai\/node-sdk$/,
        replacement: resolve(__dirname, "../node-sdk/src/index.ts")
      },
      {
        find: "@nodetool-ai/agents/js-sandbox",
        replacement: resolve(__dirname, "../agents/src/js-sandbox.ts")
      },
      {
        find: /^@nodetool-ai\/agents$/,
        replacement: resolve(__dirname, "../agents/src/index.ts")
      },
      {
        find: "@nodetool-ai/runtime/chat",
        replacement: resolve(__dirname, "../runtime/src/chat.ts")
      },
      {
        find: "@nodetool-ai/runtime/providers",
        replacement: resolve(__dirname, "../runtime/src/providers.ts")
      },
      {
        find: "@nodetool-ai/runtime/workspace",
        replacement: resolve(__dirname, "../runtime/src/workspace.ts")
      },
      {
        find: "@nodetool-ai/runtime/media-ref",
        replacement: resolve(__dirname, "../runtime/src/media-ref.ts")
      },
      {
        find: "@nodetool-ai/runtime/safe-url",
        replacement: resolve(__dirname, "../runtime/src/providers/safe-url.ts")
      },
      {
        find: "@nodetool-ai/runtime/tracing",
        replacement: resolve(__dirname, "../runtime/src/tracing-helpers.ts")
      },
      {
        find: "@nodetool-ai/runtime/context",
        replacement: resolve(__dirname, "../runtime/src/context.ts")
      },
      {
        find: "@nodetool-ai/runtime/entities",
        replacement: resolve(__dirname, "../runtime/src/entities.ts")
      },
      {
        find: "@nodetool-ai/runtime/media-ref-bytes",
        replacement: resolve(__dirname, "../runtime/src/media-ref-bytes.ts")
      },
      {
        find: "@nodetool-ai/runtime/prompt-asset-refs",
        replacement: resolve(__dirname, "../runtime/src/prompt-asset-refs.ts")
      },
      {
        find: "@nodetool-ai/runtime/provider-transport",
        replacement: resolve(__dirname, "../runtime/src/providers/provider-transport.ts")
      },
      {
        find: "@nodetool-ai/runtime/together-operations",
        replacement: resolve(__dirname, "../runtime/src/providers/together-operations.ts")
      },
      {
        find: "@nodetool-ai/runtime/media/testing",
        replacement: resolve(__dirname, "../runtime/src/media/testing.ts")
      },
      {
        find: "@nodetool-ai/runtime/media",
        replacement: resolve(__dirname, "../runtime/src/media/index.ts")
      },
      {
        find: /^@nodetool-ai\/runtime$/,
        replacement: resolve(__dirname, "../runtime/src/index.ts")
      },
      // Tests import this package by name. Resolve it to src/ so coverage
      // lands on the source, not dist/.
      {
        find: /^@nodetool-ai\/base-nodes$/,
        replacement: resolve(__dirname, "src/index.ts")
      }
    ],
    // integration-nodes nests its own nodemailer (imapflow/mailparser pin it
    // to v8, integration-nodes needs v9); dedupe so vi.mock("nodemailer")
    // intercepts the same instance the mail node actually imports.
    dedupe: ["nodemailer"]
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/e2e/**/*.test.ts"],
    // The example-workflow suites execute real graphs, and a graph with a Code
    // node spins up the QuickJS worker thread
    // (packages/agents/src/js-sandbox-worker/). Under tsx that spawn
    // recompiles the whole sandbox graph, so the first one in a file is the
    // slowest thing here — and against CI's contended parallel load it does
    // not fit in vitest's 5s default: one run lost six tests across three
    // files, every one of them at exactly 5000ms. `code-nodes` carries the
    // same allowance for the same reason.
    testTimeout: 60000
    // No `passWithNoTests`: this package has 31 suites, and two blocking CI
    // commands select from them by filename substring — the `parity` leg
    // (`npm test -w @nodetool-ai/base-nodes -- parity example-workflows`) and
    // `test:integration` (`-- example-workflows-execute`). With
    // passWithNoTests, renaming a targeted file made those filters match
    // nothing and exit 0, so the gate reported green while running no tests.
  }
});

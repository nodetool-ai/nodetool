/// <reference types="node" />
import os from "node:os";

// Each jsdom worker can use roughly 1.7 GB. Leave headroom for macOS, the
// editor, and other checks instead of scaling local workers with CPU count.
const WORKER_MEMORY_BYTES = 2 * 1024 ** 3;
const configuredWorkers = process.env.NODETOOL_TEST_WORKERS;
if (configuredWorkers && (!/^[1-9]\d*$/.test(configuredWorkers) || !Number.isSafeInteger(Number(configuredWorkers)))) {
  throw new Error("NODETOOL_TEST_WORKERS must be a positive integer.");
}
const maxWorkers = configuredWorkers
  ? Number(configuredWorkers)
  : process.env.CI
    ? Math.max(1, Math.min(os.availableParallelism(), Math.floor(os.totalmem() / WORKER_MEMORY_BYTES)))
    : 2;

export default {
  preset: "ts-jest",
  // jsdom with a resource loader that decodes `data:` URLs and fetches
  // nothing else. `resources: "usable"` fetched real remote images rendered by
  // UI suites, including Supabase preset previews. See jest.environment.cjs.
  testEnvironment: "<rootDir>/jest.environment.cjs",
  testEnvironmentOptions: {
    customExportConditions: ["node", "node-addons"],
    pretendToBeVisual: true
  },
  testTimeout: 10000,
  maxWorkers,
  ...(process.env.NODETOOL_WEB_TEST_RECYCLE_WORKERS === "1"
    ? { workerIdleMemoryLimit: WORKER_MEMORY_BYTES }
    : {}),
  moduleNameMapper: {
    "^@nodetool-ai/gpu/webgpu$": "<rootDir>/../packages/gpu/src/webgpu/index.ts",
    "^@nodetool-ai/gpu/pool$": "<rootDir>/../packages/gpu/src/pool.ts",
    "^@nodetool-ai/gpu$": "<rootDir>/../packages/gpu/src/index.ts",
    // TypeGPU ships ESM-only (Jest does not transform it); mock it like the
    // other ESM deps below. The compositor (`@nodetool-ai/gpu/webgpu`) imports
    // it at module load.
    "^typegpu$": "<rootDir>/src/__mocks__/typegpu.ts",
    "^typegpu/data$": "<rootDir>/src/__mocks__/typegpuData.ts",
    // `yoga-layout` (the timeline flex layout resolver) is ESM-only with a
    // top-level `await` — not just untransformed like the ESM deps above,
    // but impossible to `require()` at all (a module with top-level await
    // cannot be represented in CommonJS; Node's own `require(esm)` support
    // explicitly refuses one). Unlike `typegpu` above, this is NOT a stub —
    // it computes real layouts via the same WASM binary, synchronously
    // instantiated through Emscripten's own `instantiateWasm` hook. See its
    // header comment for the full explanation.
    "^yoga-layout$": "<rootDir>/src/__mocks__/yogaLayoutSync.cjs",
    // ESM-only package entry; the shim loads the real LAME bundle as CommonJS.
    "^@mediabunny/mp3-encoder$": "<rootDir>/src/__mocks__/mediabunnyMp3Encoder.cjs",
    "^@nodetool-ai/analytics$": "<rootDir>/../packages/analytics/src/index.ts",
    "^@nodetool-ai/app-runtime$":
      "<rootDir>/../packages/app-runtime/src/index.ts",
    "^@nodetool-ai/document-cores-wasm$":
      "<rootDir>/src/__mocks__/documentCoresWasm.ts",
    "^@nodetool-ai/document-services/optimistic$":
      "<rootDir>/../packages/document-services/src/optimistic/index.ts",
    "^@nodetool-ai/document-services/backend$":
      "<rootDir>/../packages/document-services/src/backend/index.ts",
    "^@nodetool-ai/document-services/(.*)\\.js$":
      "<rootDir>/../packages/document-services/src/$1",
    "^@nodetool-ai/document-services/(.*)$":
      "<rootDir>/../packages/document-services/src/$1",
    "^@nodetool-ai/game-runtime$":
      "<rootDir>/../packages/game-runtime/src/index.ts",
    "^@nodetool-ai/config$": "<rootDir>/src/__mocks__/nodetoolConfig.ts",
    "^@nodetool-ai/game-renderer$":
      "<rootDir>/../packages/game-renderer/src/index.ts",
    "^@nodetool-ai/game-renderer/browser$":
      "<rootDir>/../packages/game-renderer/src/browser.ts",
    "^@nodetool-ai/game-renderer/audio$":
      "<rootDir>/../packages/game-renderer/src/audio.ts",
    "^@nodetool-ai/presets$": "<rootDir>/../packages/presets/src/index.ts",
    "^@nodetool-ai/presets/preset-catalog\\.json$": "<rootDir>/../packages/presets/preset-catalog.json",
    "^@nodetool-ai/protocol$": "<rootDir>/../packages/protocol/src/index.ts",
    // Subpath imports carry the ESM `.js` extension (`api-schemas/code-gen.js`);
    // strip it before the generic subpath mapping resolves to source.
    "^@nodetool-ai/protocol/(.*)\\.js$": "<rootDir>/../packages/protocol/src/$1",
    "^@nodetool-ai/protocol/(.*)$": "<rootDir>/../packages/protocol/src/$1",
    "^@nodetool-ai/runtime/zod-schema$":
      "<rootDir>/../packages/runtime/src/zod-schema.ts",
    "^@nodetool-ai/timeline$": "<rootDir>/../packages/timeline/src/index.ts",
    // glTF read/write, from source for the same reason: an ESM-only dist that
    // Jest would not transform. The 3D bake reads a model's animation lengths
    // with it before it asks Blender for anything.
    "^@nodetool-ai/model3d$": "<rootDir>/../packages/model3d/src/index.ts",
    // The shared edit ops, from source: the agent bridge runs them.
    "^@nodetool-ai/timeline/ops$":
      "<rootDir>/../packages/timeline/src/ops/index.ts",
    "^@nodetool-ai/timeline/render$":
      "<rootDir>/../packages/timeline/src/render/index.ts",
    // The GPU-free half of `/render`. The agent bridge parses mask paths with
    // it, and pulling `/render` for that would drag TypeGPU into the suite.
    "^@nodetool-ai/timeline/testing$":
      "<rootDir>/../packages/timeline/src/testing/index.ts",
    "^@nodetool-ai/timeline/scene$":
      "<rootDir>/../packages/timeline/src/scene.ts",
    "^@nodetool-ai/timeline/transcript$":
      "<rootDir>/../packages/timeline/src/transcriptOps.ts",
    // node-sdk ships ESM-only dist; the cost-estimate subpath is a pure module
    // (protocol + pricing-bundle types only), so map it to src rather than
    // pull the heavy barrel (pack-loader, registry) into jsdom.
    "^@nodetool-ai/node-sdk/code-analysis$":
      "<rootDir>/../packages/node-sdk/src/code-analysis.ts",
    "^@nodetool-ai/node-sdk/code-body$":
      "<rootDir>/../packages/node-sdk/src/code-body.ts",
    "^@nodetool-ai/node-sdk/js-script-materialize$":
      "<rootDir>/../packages/node-sdk/src/js-script-materialize.ts",
    "^@nodetool-ai/node-sdk/cost-estimate$":
      "<rootDir>/../packages/node-sdk/src/cost-estimate.ts",
    "^@nodetool-ai/node-sdk/pricing-params$":
      "<rootDir>/../packages/node-sdk/src/pricing-params.ts",
    // image-editor ships ESM-only dist; map to src so Jest transforms it
    // (used by useInpaintHere → SelectionActionBar). Mirrors protocol/gpu.
    "^@nodetool-ai/image-editor$":
      "<rootDir>/../packages/image-editor/src/index.ts",
    // Subpaths carry the ESM `.js` extension (`painting.js`); strip it before
    // the generic subpath mapping resolves to source. Mirrors protocol.
    "^@nodetool-ai/image-editor/(.*)\\.js$":
      "<rootDir>/../packages/image-editor/src/$1",
    "^@nodetool-ai/image-editor/(.*)$":
      "<rootDir>/../packages/image-editor/src/$1",
    // Shared model-price lookup (also used by the server-side run estimate);
    // ESM-only dist, so map it and the catalog subpaths it imports to source.
    "^@nodetool-ai/model-pricing$":
      "<rootDir>/../packages/model-pricing/src/index.ts",
    "^@nodetool-ai/model-pricing/genspend-catalog$":
      "<rootDir>/../packages/model-pricing/src/genspend-catalog.ts",
    "^@nodetool-ai/fal-nodes/unit-pricing-catalog$":
      "<rootDir>/../packages/model-pricing/src/generated/fal-unit-pricing.json",
    "^@nodetool-ai/kie-nodes/unit-pricing-catalog$":
      "<rootDir>/../packages/model-pricing/src/generated/kie-unit-pricing.json",
    // FAL pricing bundles generated by `packages/fal-codegen`; mirrors the
    // Vite alias in `vite.config.ts`.
    "^@nodetool/fal-node-type-pricing$":
      "<rootDir>/../packages/fal-nodes/src/generated/fal-node-type-pricing.json",
    "^@nodetool/fal-unit-pricing-catalog$":
      "<rootDir>/../packages/model-pricing/src/generated/fal-unit-pricing.json",
    "^@nodetool/kie-node-type-pricing$":
      "<rootDir>/../packages/kie-nodes/src/generated/kie-node-type-pricing.json",
    "^@nodetool/kie-unit-pricing-catalog$":
      "<rootDir>/../packages/model-pricing/src/generated/kie-unit-pricing.json",
    // Strip .js extensions from TypeScript ESM imports (packages use .js in source imports per ESM convention)
    "^(\\.{1,2}/.+)\\.js$": "$1",
    "^canvas$": "<rootDir>/src/__mocks__/canvas.ts",
    "^canvas/.*$": "<rootDir>/src/__mocks__/canvas.ts",
    "\\.(css|less|scss|sass)$": "<rootDir>/src/__mocks__/styleMock.ts",
    "\\.(jpg|jpeg|png|gif|webp|svg)$": "<rootDir>/src/__mocks__/fileMock.ts",
    "\\.svg\\?react$": "<rootDir>/src/__mocks__/svgReactMock.ts",
    "^.*components/themes/ThemeNodetool$":
      "<rootDir>/src/__mocks__/themeMock.ts",
    BASE_URL$: "<rootDir>/src/__mocks__/baseUrlMock.ts",
    "BASE_URL\\.js$": "<rootDir>/src/__mocks__/baseUrlMock.ts",
    "^.*stores/BASE_URL$": "<rootDir>/src/__mocks__/baseUrlMock.ts",
    "^.*stores/BASE_URL.js$": "<rootDir>/src/__mocks__/baseUrlMock.ts",
    "^.*/trpc/client$": "<rootDir>/src/__mocks__/trpcClientMock.ts",
    "^.*/trpc/client.js$": "<rootDir>/src/__mocks__/trpcClientMock.ts",
    "^\\./supabaseClient$": "<rootDir>/src/__mocks__/supabaseClientMock.ts",
    "^\\.\\./supabaseClient$": "<rootDir>/src/__mocks__/supabaseClientMock.ts",
    "^\\./env$": "<rootDir>/src/__mocks__/envMock.ts",
    "^\\.\\./env$": "<rootDir>/src/__mocks__/envMock.ts",
    "^.*lib/env$": "<rootDir>/src/__mocks__/envMock.ts",
    "^.*lib/supabaseClient$": "<rootDir>/src/__mocks__/supabaseClientMock.ts",
    // Reads `import.meta.env`, which the CommonJS transform cannot load.
    // Mapping it lets `supabaseClient.ts` itself be imported and tested.
    "^\\./supabaseBuildTimeEnv$":
      "<rootDir>/src/__mocks__/supabaseBuildTimeEnv.ts",
    "^\\.\\./supabaseBuildTimeEnv$":
      "<rootDir>/src/__mocks__/supabaseBuildTimeEnv.ts",
    "^.*lib/supabaseBuildTimeEnv$":
      "<rootDir>/src/__mocks__/supabaseBuildTimeEnv.ts",
    // Spawns a Vite module worker from a static `import.meta.url`, which the
    // CommonJS transform cannot parse; the mock answers a render request the
    // way the worker does so midiRender's worker path runs under Jest.
    "^\\./midiRenderWorkerClient$":
      "<rootDir>/src/__mocks__/midiRenderWorkerClient.ts",
    "^\\.\\./midiRenderWorkerClient$":
      "<rootDir>/src/__mocks__/midiRenderWorkerClient.ts",
    "^@google/model-viewer$": "<rootDir>/src/__mocks__/modelViewerMock.ts",
    "^react-markdown$": "<rootDir>/src/__mocks__/reactMarkdownMock.tsx",
    "^remark-gfm$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^rehype-raw$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^remark-math$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^rehype-katex$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^@xyflow/react$": "<rootDir>/src/__mocks__/xyflowReact.tsx",
    "^.*contexts/WorkflowManagerContext$": "<rootDir>/src/__mocks__/WorkflowManagerContext.tsx",
    "^.*selection/magicWandAsync$": "<rootDir>/src/__mocks__/magicWandAsync.ts",
    "^.*selection/magicWandAsync\\.js$": "<rootDir>/src/__mocks__/magicWandAsync.ts",
    "^.*utils/histogram/histogramAsync$": "<rootDir>/src/__mocks__/histogramAsync.ts",
    "^.*utils/histogram/histogramAsync\\.js$": "<rootDir>/src/__mocks__/histogramAsync.ts",
    "^react-pdf$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^react-pdf/.*$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^.*components/asset_viewer/PDFViewer$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^wavesurfer\\.js$": "<rootDir>/src/__mocks__/wavesurfer.ts",
    "^monaco-editor$": "<rootDir>/src/__mocks__/emptyModule.ts",
    "^\\./monacoWorkers$": "<rootDir>/src/__mocks__/monacoWorkers.ts",
    "^@monaco-editor/react$": "<rootDir>/src/__mocks__/emptyModule.ts"
  },
  setupFiles: ["<rootDir>/jest.setup.js"],
  setupFilesAfterEnv: ["<rootDir>/src/setupTests.ts"],
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: "tsconfig.test.json"
      }
    ]
  },
  transformIgnorePatterns: [
    "node_modules/(?!(react-markdown|remark-gfm|rehype-raw|@nodetool)/)"
  ],
  testRegex: "(/__tests__/.*|(\\.|/)(test|spec))\\.(jsx?|tsx?)$",
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
  collectCoverageFrom: [
    "src/**/*.{js,jsx,ts,tsx}",
    "!src/**/*.d.ts",
    "!src/index.tsx"
  ],
  coveragePathIgnorePatterns: ["/node_modules/", "/coverage/", "/dist/"],
  testPathIgnorePatterns: [
    "/node_modules/",
    "/dist/",
    "tests/e2e/",
    "tests/e2e-runner/",
    "tests/benchmarks/",
    "tests/debug-harness/",
    "tests/smoke/",
    "tests/journeys/",
    "tests/latency/",
    "tests/public-app/",
    // Node test runner owns these offline Playwright checks.
    "tests/agentic-qa/",
    // Shared helpers living inside __tests__ dirs — not suites themselves.
    "/__tests__/testRuntime\\.tsx$"
  ]
};
